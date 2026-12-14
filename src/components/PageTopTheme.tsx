/**
 * 页面顶部主题色（沉浸式通知栏）
 *
 * 手机「通知栏/状态栏」的着色有两个来源：
 *  1. 浏览器读取 `<meta name="theme-color">`（Chrome / Safari / 已安装 PWA）——由各页面的
 *     layout 声明 `viewport.themeColor` 提供；
 *  2. 部分浏览器直接采样根元素背景（全局 `html` 背景是 #f5f5f5，于是顶部压一条灰条）。
 *     这里把根背景覆盖成该页顶部主色，采样型浏览器也会得到与横幅一致的颜色。
 *
 * /moniqi 是裸 HTML（自带页面着色），不经过这套机制。
 * 只在这些独立功能页使用；主应用页（/）保持全局底色不变。
 */
export default function PageTopTheme({ color }: { color: string }) {
  return <style>{`html{background:${color}}`}</style>;
}
