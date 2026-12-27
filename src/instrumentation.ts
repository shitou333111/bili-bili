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
    const { ensureMedicalGuard } = await import("./lib/bao/medical-guard");
    await ensureMedicalGuard();
  } catch (err) {
    console.error("[medical-guard] 启动医药费守护提醒失败", err);
  }
  // 自愈看门狗：启动阶段任何瞬时失败（磁盘、热更新时的模块状态等）都不能让监听永久停摆。
  // ensureStarted 成功后是空操作；失败则每 60 秒重试一次。
  const watchdog = setInterval(() => {
    void import("./lib/bao/service")
      .then(({ ensureBaoService }) => ensureBaoService())
      .catch((err) => console.error("[bao] 监听自愈重试失败", err));
    void import("./lib/bao/medical-guard")
      .then(({ ensureMedicalGuard }) => ensureMedicalGuard())
      .catch((err) => console.error("[medical-guard] 自愈重试失败", err));
  }, 60_000) as unknown as { unref?: () => void };
  watchdog.unref?.();
  try {
    // 服务端会话保活：定期检查/刷新 B站 凭证，避免长期无请求时错过续期窗口
    const { startSessionKeepAlive } = await import("./lib/bilibili/cookie-refresh");
    startSessionKeepAlive();
  } catch (err) {
    console.error("[keepalive] 启动会话保活失败", err);
  }
  try {
    // 弹幕共享库：每天北京时间 05:00 校验库内主播登录态，并对有效主播增量同步近 30 天弹幕
    const { startDanmuDailyTask } = await import("./lib/danmu/daily");
    startDanmuDailyTask();
  } catch (err) {
    console.error("[danmu-daily] 启动每日任务失败", err);
  }
}
