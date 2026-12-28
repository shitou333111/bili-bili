//! 客户端会话状态 / 偏好的本地持久化（原子写 + 凭证单调合并）。
//!
//! 背景（详见 `src/lib/auth/client-session-store.ts` 注释）：
//! 过去会话存在 `tauri-plugin-store`（整份内存快照 `save()` 覆写磁盘，进程退出还会
//! 无条件自动 `save()`）。一旦同一 identifier 下有多个进程（双开新旧 exe、dev 与正式包
//! 混跑），旧进程的内存快照会把 B 站刚轮换出的新 Cookie 覆盖回已作废旧 Cookie →
//! 下次 `cookie/info` 直接 -101，全部账号被迫重新扫码。
//!
//! 单实例锁 + 开发/生产不同 identifier 已从根上避免多进程共存；这里再做两层加固：
//! 1. **按 updatedAt 单调合并**：写盘前重新读盘，同一 sid 若磁盘凭证更新（updatedAt 更大），
//!    保留磁盘凭证字段，只接受本次写入的其他字段（uname/face/删号/切号等仍以本次为准）；
//! 2. **原子写 + 回读校验**：同目录临时文件写完后 rename 覆盖（杀软短暂占用时重试），
//!    写完重新解析校验一致，不一致直接报错而不是假报成功。
//!
//! `bili-live-state.json` 顶层结构保持不变（`{ state, ...其他键 }`），兼容旧版本
//! `plugin-store` 写出的文件（旧顶层键在写入 state 时原样保留）。
//! 偏好键（`rawRecordAutoStart` / `rawRecordThreshold`）改存 `bili-live-prefs.json`，
//! 读不到时回退旧 `bili-live-state.json` 顶层同名字段（旧数据自动迁移，无需额外步骤）。

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;

const STATE_FILE: &str = "bili-live-state.json";
const PREFS_FILE: &str = "bili-live-prefs.json";

/// 凭证字段：合并时仅这些字段参与「磁盘更新则保留磁盘」。
const CREDENTIAL_FIELDS: [&str; 4] = ["biliSessdata", "biliRefreshToken", "biliCookies", "updatedAt"];

/// 会话状态文件的进程内串行锁（多个 WebView / 并发命令同时读写时排队）
static STATE_IO_LOCK: Mutex<()> = Mutex::new(());
/// 偏好文件的进程内串行锁
static PREFS_IO_LOCK: Mutex<()> = Mutex::new(());

fn app_data_file(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("获取应用数据目录失败: {}", e))?;
    Ok(dir.join(name))
}

/// 读取 JSON 文件；文件不存在返回 Ok(None)。
/// 兼容 UTF-8 BOM（旧文件可能带）；内容损坏返回 Err（绝不静默当成空状态）。
fn read_json_file(path: &Path) -> Result<Option<Value>, String> {
    match std::fs::read_to_string(path) {
        Ok(raw) => {
            let trimmed = raw.trim_start_matches('\u{feff}');
            if trimmed.trim().is_empty() {
                return Ok(None);
            }
            serde_json::from_str(trimmed)
                .map(Some)
                .map_err(|e| format!("解析 {} 失败: {}", path.display(), e))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取 {} 失败: {}", path.display(), e)),
    }
}

/// 原子写 JSON：同目录临时文件 → rename 覆盖（Windows 上杀软/索引器短暂占用时短重试）。
fn atomic_write_json(path: &Path, value: &Value) -> Result<(), String> {
    let dir = path
        .parent()
        .ok_or_else(|| format!("无效文件路径: {}", path.display()))?;
    std::fs::create_dir_all(dir).map_err(|e| format!("创建目录 {} 失败: {}", dir.display(), e))?;

    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("state.json");
    let tmp = dir.join(format!(".{}.{}.tmp", file_name, std::process::id()));
    let bytes = serde_json::to_vec(value).map_err(|e| format!("序列化 JSON 失败: {}", e))?;
    std::fs::write(&tmp, &bytes).map_err(|e| format!("写入临时文件失败: {}", e))?;

    let mut last_err = String::new();
    for _ in 0..6 {
        match std::fs::rename(&tmp, path) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = e.to_string();
                std::thread::sleep(std::time::Duration::from_millis(40));
            }
        }
    }
    let _ = std::fs::remove_file(&tmp);
    Err(format!("替换 {} 失败: {}", path.display(), last_err))
}

/// 合并会话状态：以本次写入（incoming）的结构为准（支持删会话 / 切号 / 改资料），
/// 但同一 sid 若磁盘上的 `updatedAt` 更新，则保留磁盘的凭证字段（防止旧快照回滚新 Cookie）。
fn merge_state(disk: Option<&Value>, incoming: Value) -> Value {
    let mut incoming = incoming;
    let disk_sessions = disk
        .and_then(|s| s.get("sessions"))
        .and_then(|v| v.as_array());
    let Some(disk_sessions) = disk_sessions else {
        return incoming;
    };
    let Some(incoming_sessions) = incoming.get_mut("sessions").and_then(|v| v.as_array_mut()) else {
        return incoming;
    };

    for inc in incoming_sessions.iter_mut() {
        let Some(sid) = inc.get("sid").and_then(|v| v.as_str()).map(str::to_string) else {
            continue;
        };
        let Some(dsk) = disk_sessions
            .iter()
            .find(|d| d.get("sid").and_then(|v| v.as_str()) == Some(sid.as_str()))
        else {
            continue;
        };
        // updatedAt 统一为 toISOString() 的 UTC 格式，可直接按字典序比较时间先后
        let (Some(inc_at), Some(dsk_at)) = (
            inc.get("updatedAt").and_then(|v| v.as_str()),
            dsk.get("updatedAt").and_then(|v| v.as_str()),
        ) else {
            continue;
        };
        if dsk_at > inc_at {
            if let Some(obj) = inc.as_object_mut() {
                for field in CREDENTIAL_FIELDS {
                    match dsk.get(field) {
                        Some(v) => {
                            obj.insert(field.to_string(), v.clone());
                        }
                        None => {
                            obj.remove(field);
                        }
                    }
                }
            }
        }
    }
    incoming
}

/// 读取客户端会话状态（`bili-live-state.json` 的 `state` 字段）。
#[tauri::command]
pub fn client_state_get(app: tauri::AppHandle) -> Result<Value, String> {
    let path = app_data_file(&app, STATE_FILE)?;
    let _guard = STATE_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let root = read_json_file(&path)?;
    Ok(root
        .as_ref()
        .and_then(|v| v.get("state"))
        .cloned()
        .unwrap_or_else(|| json!({ "currentSid": null, "sessions": [] })))
}

/// 写入客户端会话状态：读盘 → 凭证单调合并 → 原子写 → 回读校验。
/// 返回实际落盘的状态（合并后的结果），前端据此校验自己写入的凭证是否被保留。
#[tauri::command]
pub fn client_state_set(app: tauri::AppHandle, state: Value) -> Result<Value, String> {
    let path = app_data_file(&app, STATE_FILE)?;
    let _guard = STATE_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut root = match read_json_file(&path)? {
        Some(v) if v.is_object() => v,
        _ => json!({}),
    };
    let merged = merge_state(root.get("state"), state);
    if let Some(obj) = root.as_object_mut() {
        obj.insert("state".to_string(), merged.clone());
    }
    atomic_write_json(&path, &root)?;

    // 回读校验：确认刚落盘的 state 与预期一致（写盘失败 / 被并发覆盖立即暴露）
    let back = read_json_file(&path)?
        .and_then(|v| v.get("state").cloned())
        .unwrap_or(Value::Null);
    if back != merged {
        return Err("会话状态写入后回读校验不一致（可能被其他进程覆盖）".to_string());
    }
    Ok(merged)
}

/// 读取客户端偏好键（`bili-live-prefs.json`；读不到时回退旧 state 文件顶层同名字段）。
#[tauri::command]
pub fn client_prefs_get(app: tauri::AppHandle, key: String) -> Result<Option<Value>, String> {
    let prefs_path = app_data_file(&app, PREFS_FILE)?;
    let state_path = app_data_file(&app, STATE_FILE)?;
    let _guard = PREFS_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Ok(Some(prefs)) = read_json_file(&prefs_path) {
        if let Some(v) = prefs.get(&key) {
            return Ok(Some(v.clone()));
        }
    }
    // 兼容旧数据：rawRecord* 过去与 state 同存于 bili-live-state.json 顶层
    if let Ok(Some(root)) = read_json_file(&state_path) {
        if let Some(v) = root.get(&key) {
            return Ok(Some(v.clone()));
        }
    }
    Ok(None)
}

/// 写入客户端偏好键（原子写 `bili-live-prefs.json`）。
#[tauri::command]
pub fn client_prefs_set(app: tauri::AppHandle, key: String, value: Value) -> Result<(), String> {
    let prefs_path = app_data_file(&app, PREFS_FILE)?;
    let _guard = PREFS_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut root = match read_json_file(&prefs_path)? {
        Some(v) if v.is_object() => v,
        _ => json!({}),
    };
    let Some(obj) = root.as_object_mut() else {
        return Err("偏好文件不是 JSON 对象".to_string());
    };
    obj.insert(key, value);
    atomic_write_json(&prefs_path, &root)
}
