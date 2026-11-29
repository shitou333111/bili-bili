/**
 * Tauri 构建脚本
 *
 * 设置 TAURI_BUILD=1 触发 next.config.ts 中的 Tauri 专用配置：
 *   - output: "export"（静态导出）
 *   - pageExtensions: ["tsx", "jsx", "js"]（排除 .ts 即 API routes）
 *
 * 重要：Tauri 客户端需要 NEXT_PUBLIC_SERVER_URL 指向后端服务器。
 * 可通过以下方式设置：
 *   1. 环境变量：cross-env NEXT_PUBLIC_SERVER_URL=http://... npm run build:tauri
 *   2. 创建 .env.local 文件：NEXT_PUBLIC_SERVER_URL=http://...
 */
import { execSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

// /bao 是纯服务端页面（force-dynamic + 构建期读磁盘配置），只给浏览器公开访问；
// Tauri 静态导出（output: "export"）没有服务器，也没有它的入口（API routes 未打包），
// 但 next build 仍会把 app 下所有页面都尝试预渲染 → force-dynamic 与 export 冲突直接中断打包。
// 因此打包期间把整个路由目录临时挪出 app，构建结束后立刻挪回来。
const BAO_ROUTE_DIR = path.join(root, "src", "app", "bao");
const BAO_STASH_DIR = path.join(root, ".tauri-excluded", "bao");

/** 构建期间把 /bao 挪走；返回是否执行了挪动（用于 finally 恢复） */
function stashBaoRoute() {
  if (!existsSync(BAO_ROUTE_DIR)) {
    // 上次构建被中断（Ctrl+C / 断电）可能留下未恢复的目录，这里自愈
    if (existsSync(BAO_STASH_DIR)) {
      renameSync(BAO_STASH_DIR, BAO_ROUTE_DIR);
      console.log("[build-tauri] 已恢复上次中断遗留的 src/app/bao");
    }
    return false;
  }
  mkdirSync(path.dirname(BAO_STASH_DIR), { recursive: true });
  renameSync(BAO_ROUTE_DIR, BAO_STASH_DIR);
  console.log("[build-tauri] 已临时移出 src/app/bao（客户端不含该页面，构建后自动恢复）");
  return true;
}

/** 把 /bao 挪回 app（幂等） */
function restoreBaoRoute() {
  if (existsSync(BAO_STASH_DIR) && !existsSync(BAO_ROUTE_DIR)) {
    renameSync(BAO_STASH_DIR, BAO_ROUTE_DIR);
    console.log("[build-tauri] 已恢复 src/app/bao");
  }
}

/** 从 .env.local 或 .env 中读取环境变量 */
function readEnvFile(key) {
  const envFiles = [path.join(root, ".env.local"), path.join(root, ".env")];
  for (const envFile of envFiles) {
    if (existsSync(envFile)) {
      const content = readFileSync(envFile, "utf-8");
      const match = content.match(new RegExp(`^${key}=(.+)$`, "m"));
      if (match) return match[1].trim();
    }
  }
  return null;
}

/** 获取服务器地址 */
function getServerUrl() {
  if (process.env.NEXT_PUBLIC_SERVER_URL) return process.env.NEXT_PUBLIC_SERVER_URL;
  const fromFile = readEnvFile("NEXT_PUBLIC_SERVER_URL");
  if (fromFile) return fromFile;

  console.warn(
    "[build-tauri] ⚠️  未设置 NEXT_PUBLIC_SERVER_URL，将使用默认值 http://192.168.1.2:3000\n" +
    "   请确保后端服务器正在运行（npm run dev 或 npm start），否则客户端所有 API 请求将失败。\n" +
    "   设置方式：创建 .env.local 文件，写入 NEXT_PUBLIC_SERVER_URL=http://your-server.com",
  );
  return "http://192.168.1.2:3000";
}

const serverUrl = getServerUrl();
console.log(`[build-tauri] 服务器地址: ${serverUrl}`);

// 内置热更新 sequence：CI 由 workflow 注入（= github.run_number，与热更新包同 sequence）。
// 原生包内置该值为"已含最新内容"的水位线：热更新检查时若服务器 sequence ≤ 此值则视为
// 已内建、不提示（修复"刚装原生包仍误报热更新"）。本地开发未注入 → 0（不抑制）。
const buildSeq = Number(process.env.NEXT_PUBLIC_BUILD_SEQ) || 0;
console.log(`[build-tauri] 内置热更新 sequence: ${buildSeq}${buildSeq > 0 ? "" : " （未注入，不抑制热更新误报）"}`);

// 构建日期：CI 环境由 workflow 传入；本地开发取当前日期（东八区）
const buildDate = process.env.NEXT_PUBLIC_BUILD_DATE
  || (() => {
    const now = new Date();
    // 东八区 (Asia/Shanghai) 日期：避免 CI 服务器 UTC 时区导致日期偏移一天
    const shanghai = new Date(now.getTime() + 8 * 3600 * 1000);
    return shanghai.toISOString().slice(0, 10);
  })();
console.log(`[build-tauri] 构建日期: ${buildDate}`);

// 确保 FoamTree 补丁已应用（CI 环境 npm ci 可能不执行 postinstall）
console.log("[build-tauri] 应用 FoamTree 补丁...");
execSync("node scripts/patch-foamtree.mjs", { stdio: "inherit", cwd: root });

// 粒子入场提示依赖 react-particle-effect-button 的本地补丁（重用入口/StrictMode/卸载清理等），
// 必须在 next build 打包前端前应用，否则产物会用未打补丁的库导致粒子动画失效/崩溃。
// 该补丁同样已并入 postinstall（npm ci 会自动执行），这里幂等重复保证 CI 一定能打上。
console.log("[build-tauri] 应用 react-particle-effect-button 补丁...");
execSync("node scripts/patch-particle-effect-button.mjs", { stdio: "inherit", cwd: root });

// 弹幕监听依赖 bilibili-live-ws 的本地补丁（固定 30s 心跳 + op=5 批量消息数组展开），
// 未打补丁时：服务器不回心跳 → 60s 后断开 → open/auth/close 死循环（新主播号收不到消息）；
// 高人气房间批量推送（op=5 JSON 数组）会被整包丢弃（含 SEND_GIFT 礼物）。与 postinstall
// 保持幂等，保证 CI 构建产物一定包含。
console.log("[build-tauri] 应用 bilibili-live-ws 补丁...");
execSync("node scripts/patch-bilibili-ws.mjs", { stdio: "inherit", cwd: root });

// next dev 与 next build 共用 .next 目录：dev 进程异常退出会留下被截断的
// .next/dev/types/*.ts（例如 validator.ts 只剩文件头），而 tsconfig 的 include
// 显式包含了 ".next/dev/types/**/*.ts"，于是构建期类型检查把它当源码读入，
// 报 "Cannot find name 'AppRoutes'" 并直接中断构建。
// 这里在构建前清掉 dev 生成物，幂等且不影响 build 自己的缓存。
const devTypesDir = path.join(root, ".next", "dev");
if (existsSync(devTypesDir)) {
  try {
    rmSync(devTypesDir, { recursive: true, force: true });
    console.log("[build-tauri] 已清理 .next/dev（dev 残留的生成类型）");
  } catch (err) {
    console.warn(`[build-tauri] 清理 .next/dev 失败（可忽略）: ${err?.message || err}`);
  }
}

console.log("[build-tauri] 开始构建前端（output: export, 排除 API routes）...");

const baoStashed = stashBaoRoute();

try {
  execSync(
    `cross-env TAURI_BUILD=1 NEXT_PUBLIC_SERVER_URL=${serverUrl} NEXT_PUBLIC_BUILD_DATE=${buildDate} NEXT_PUBLIC_IS_TAURI_PROD=1 NEXT_PUBLIC_BUILD_SEQ=${buildSeq} next build`,
    {
      stdio: "inherit",
      cwd: root,
      shell: process.platform === "win32" ? "cmd.exe" : "/bin/bash",
      env: {
        ...process.env,
        TAURI_BUILD: "1",
        NEXT_PUBLIC_SERVER_URL: serverUrl,
        NEXT_PUBLIC_BUILD_DATE: buildDate,
        NEXT_PUBLIC_IS_TAURI_PROD: "1",
        NEXT_PUBLIC_BUILD_SEQ: String(buildSeq),
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  );
} finally {
  // 无论成功失败都把 /bao 放回去，避免源码目录长期处于被挪走的状态
  if (baoStashed) restoreBaoRoute();
}

console.log("[build-tauri] 前端构建完成");