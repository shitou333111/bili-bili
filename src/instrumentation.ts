/**
 * Next 服务启动钩子：拉起 24/7 飘屏监听。
 * 仅在 Node 运行时、非构建期、非 Tauri 静态导出时启用；
 * 可用 BAO_LISTENER=0 关闭，BAO_ROOMS=123,456 指定承载房间。
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.TAURI_BUILD === "1") return;
  try {
    const { ensureBaoService } = await import("./lib/bao/service");
    await ensureBaoService();
  } catch (err) {
    console.error("[bao] 启动飘屏监听失败", err);
  }
  try {
    // 服务端会话保活：定期检查/刷新 B站 凭证，避免长期无请求时错过续期窗口
    const { startSessionKeepAlive } = await import("./lib/bilibili/cookie-refresh");
    startSessionKeepAlive();
  } catch (err) {
    console.error("[keepalive] 启动会话保活失败", err);
  }
}
