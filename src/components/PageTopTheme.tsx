/**
 * 页面顶部主题色（沉浸式通知栏）
 *
 * 不同系统的取色来源：
 *  - iOS 15–18 / Android Chrome：读 `<meta name="theme-color">`（各页面 layout 的
 *    `viewport.themeColor`）；
 *  - iOS 26+：忽略 theme-color，改为采样页面 CSS——优先取「靠近顶部边缘、纯色背景、
 *    无 backdrop-filter 的 fixed/sticky 元素」，否则取 **`<body>` 的 background-color**；
 *    `<html>` 不参与（body 未设时才回退 html）。
 *
 * 之前失败的真正原因：这里只写了 `html{background}`，而全局
 * `body{background:var(--background)}` 仍是 #f5f5f5，且 body 不透明、盖住 html，
 * 所以 iOS 26 取到的永远是灰色。/moniqi 之所以是“分明的黄色”，是因为它顶部有一条
 * `position:sticky;top:0`、全宽、高约 39px、纯黄 #f5d54a、无 backdrop-filter 的
 * `.topbar`，恰好满足 iOS 26 的优先采样条件——与“暖白底色相近”毫无关系。
 *
 * 因此必须 `html,body` 同时染色；且 color 要取页面最顶端的真实像素色（各 layout 已按
 * 390px 宽实测），否则即使状态栏染上主题色，也会和顶部渐变出现一条接缝。
 * 只在这些独立功能页使用；主应用页（/）保持全局底色不变。
 */
export default function PageTopTheme({ color }: { color: string }) {
  return <style>{`html,body{background:${color}}`}</style>;
}
