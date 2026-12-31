/**
 * 下载 JSON 数据文件（跨平台）
 *
 * 背景：凭证已本地化后，登录会话只存本机、不再上传服务器，
 * 因此服务器 /api/export/json 无法再根据 sid 找到会话（会返回 403）。
 *
 * 正确做法：
 *   - Web：通过 fetch 从真实服务器（serverApiUrl）拉取 JSON；
 *   - Tauri：直接从本地 uid_<mid>/pay-records.json 读取并本地生成 JSON，
 *     避免依赖服务器会话；
 *   - 保存：见 saveBlobFile()——移动端写系统存储，桌面客户端（Windows）统一写
 *     「B瓜保存资源」目录并定位文件，桌面 Web 走系统保存框/下载。
 */

import { showToast } from "@/lib/toast";
import { serverApiUrl } from "@/lib/server-api";
import { getPlatform } from "@/lib/platform";
import { saveFilePublicFromBuffer } from "tauri-plugin-pldownloader-api";

/** 判断是否为 Tauri 移动端 */
function isTauriMobile(): boolean {
  try {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return false;
    return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
  } catch {
    return false;
  }
}

/** 从本地文件读取并构建导出 JSON 内容（Tauri 专用，不依赖服务器会话） */
async function buildLocalExport(): Promise<{ blob: Blob; filename: string } | null> {
  try {
    const platform = await getPlatform();
    const state = await platform.getSessionState();
    const sid = state.currentSid;
    const session = state.sessions.find((s) => s.sid === sid);
    if (!session) {
      showToast("未找到本地会话，请先登录", "error");
      return null;
    }

    const recordsPath = `${await platform.getDataDir()}/uid_${session.mid}/pay-records.json`;
    if (!(await platform.exists(recordsPath))) {
      showToast("本地暂无消费记录数据");
      return null;
    }

    const raw = await platform.readFile(recordsPath);
    const parsed = JSON.parse(raw);
    const records = Array.isArray(parsed) ? parsed : (parsed.records ?? []);

    const totalCoins = records.reduce((sum: number, r: any) => {
      const coins = Number((r.pay_coin || r.coin).replace(/,/g, "")) || 0;
      return sum + coins;
    }, 0);

    const month = new Date().toISOString().slice(0, 7).replace("-", "");
    const exportData = {
      exportedAt: new Date().toISOString(),
      account: { uname: session.uname, mid: session.mid, source: session.source },
      totalRecords: records.length,
      totalCoins,
      records,
    };

    const jsonStr = JSON.stringify(exportData, null, 2);
    return { blob: new Blob([jsonStr], { type: "application/json" }), filename: `bili-revenue-${month}.json` };
  } catch (err) {
    console.error("[downloadJson] 本地导出失败:", err);
    showToast("本地导出失败", "error");
    return null;
  }
}

/** 当前是否为 Tauri 桌面端（有原生能力且不是移动 UA） */
function isTauriDesktop(): boolean {
  try {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return false;
    return !/iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
  } catch {
    return false;
  }
}

/** 是否移动端浏览器（Web/PWA，非 Tauri） */
function isMobileWeb(): boolean {
  if (typeof window === "undefined" || "__TAURI_INTERNALS__" in window) return false;
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
}

/** File System Access API 的最小类型（lib.dom 里没有 showSaveFilePicker） */
type SaveFileHandle = {
  name: string;
  createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }>;
};
type SaveFilePickerWindow = Window & {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{ description?: string; accept: Record<string, string[]> }>;
  }) => Promise<SaveFileHandle>;
};

/**
 * 把 Blob 保存成本地文件（跨平台，只有真正写盘成功才提示成功）：
 *   - 移动端 Tauri：pldownloader 写入系统存储（Android→Downloads/相册，iOS→"文件"App/相册）；
 *   - 桌面 Tauri：Windows 统一写入 exe 同级「B瓜保存资源」目录（不存在自动创建，
 *     WebView2 不支持 <a download>，之前只弹提示不落盘）并用文件管理器定位；
 *     其它桌面系统退回应用数据目录 backups/；
 *   - 桌面 Web：优先系统保存框（可确认写入），不支持时退回 <a download>；
 *   - 移动端 Web/PWA：优先系统分享面板（iOS 独立窗口会忽略 download 属性，把文件当页面打开）；
 *   - 其余：<a download>，并延迟回收 Blob URL（立即回收会取消下载）。
 */
export async function saveBlobFile(
  blob: Blob,
  filename: string,
  mimeType = "application/json",
): Promise<boolean> {
  if (isTauriMobile()) {
    try {
      const data = await blob.arrayBuffer();
      const res = await saveFilePublicFromBuffer({
        data,
        fileName: filename,
        mimeType,
      });
      if (res && (res.uri || res.path)) {
        const loc = res.path || res.uri || "";
        showToast(`JSON 已保存到 ${loc}`);
        return true;
      }
    } catch (err) {
      console.error("[downloadJson] 插件保存失败:", err);
      showToast("JSON 保存失败，请检查网络与存储权限", "error");
      return false;
    }
    showToast("JSON 保存失败，请重试", "error");
    return false;
  }

  // 桌面客户端：Windows 统一落到「B瓜保存资源」目录（不存在会自动创建），
  // 并直接在文件管理器里定位到文件；其它桌面系统退回应用数据目录 backups/
  if (isTauriDesktop()) {
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let target: string;
      const { usesOutputFolder, saveToOutputFolder } = await import("@/lib/output-folder");
      if (await usesOutputFolder()) {
        target = await saveToOutputFolder(bytes, filename);
      } else {
        const { appDataDir, join } = await import("@tauri-apps/api/path");
        const { writeFile, mkdir } = await import("@tauri-apps/plugin-fs");
        const dir = await join(await appDataDir(), "backups");
        await mkdir(dir, { recursive: true });
        target = await join(dir, filename);
        await writeFile(target, bytes);
      }
      showToast(`已保存到 ${target}`);
      try {
        const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
        await revealItemInDir(target);
      } catch {
        // 定位失败不影响保存结果
      }
      return true;
    } catch (err) {
      console.error("[downloadJson] 桌面保存失败:", err);
      showToast("保存失败，请检查磁盘空间与权限", "error");
      return false;
    }
  }

  // 桌面 Web：优先系统保存框，能确认文件真的写入了磁盘
  const picker = (window as SaveFilePickerWindow).showSaveFilePicker;
  if (typeof picker === "function") {
    try {
      const ext = `.${filename.split(".").pop() || "json"}`;
      const handle = await picker.call(window, {
        suggestedName: filename,
        types: [{ description: "数据文件", accept: { [mimeType]: [ext] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      showToast(`已保存：${handle.name}`);
      return true;
    } catch (err) {
      // 用户取消：不提示、也不再自动下载
      if ((err as DOMException)?.name === "AbortError") return false;
      console.warn("[downloadJson] 保存框不可用，改用下载:", err);
    }
  }

  // 移动端 Web/PWA：系统分享面板（可"存储到文件"）
  if (
    isMobileWeb() &&
    typeof navigator.canShare === "function" &&
    typeof navigator.share === "function"
  ) {
    try {
      const file = new File([blob], filename, { type: mimeType });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file] });
        showToast("已选择保存位置");
        return true;
      }
    } catch (err) {
      if ((err as DOMException)?.name === "AbortError") return false;
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // 立即回收 Blob URL 会让部分浏览器/WebView 读不到内容而取消下载
  setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);
  showToast(`已开始下载：${filename}`);
  return true;
}

/** 下载当前账号的 JSON 数据 */
export async function downloadJsonFile() {
  let blob: Blob;
  let filename = "bili-revenue.json";

  const platform = await getPlatform().catch(() => null);

  if (platform?.isNative) {
    // Tauri：本地导出（不依赖服务器会话）
    const local = await buildLocalExport();
    if (!local) return;
    blob = local.blob;
    filename = local.filename;
  } else {
    // Web：从服务器拉取
    let url = "/api/export/json";
    if (typeof window !== "undefined") {
      const sid = localStorage.getItem("bili_live_sid");
      const params: string[] = [];
      if (sid) params.push(`_sid=${encodeURIComponent(sid)}`);
      if (params.length > 0) url += `?${params.join("&")}`;
    }
    const full = serverApiUrl(url);

    try {
      const res = await fetch(full, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      blob = await res.blob();
      const cd = res.headers.get("Content-Disposition");
      const m = cd && cd.match(/filename="?([^";]+)"?/i);
      if (m && m[1]) filename = m[1];
    } catch (err) {
      console.error("[downloadJson] 下载失败:", err);
      showToast("JSON 下载失败，请检查网络连接", "error");
      return;
    }
  }

  // 保存到本地：移动端走系统存储，桌面/Web 走浏览器下载
  await saveBlobFile(blob, filename, "application/json");
}
