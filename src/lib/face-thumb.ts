/**
 * B 站头像缩略图。
 *
 * hdslb 图片服务支持在 URL 后追加 `@<w>w_<h>h.webp` 的处理后缀。
 * 实测同一条头像：原图 9.2KB，`@64w_64h.webp` 只有 0.87KB，
 * 榜单记录很多时能显著减少下载量（尤其是首屏几十个头像）。
 *
 * - 只处理 hdslb.com 图床，其它地址原样返回；
 * - 已带 `@...` 后缀的先去掉再拼，避免叠加；
 * - 保留原查询串。
 */
export function faceThumb(url: string | undefined, size = 48): string | undefined {
  if (!url) return undefined;
  const trimmed = url.replace(/`/g, "").trim();
  if (!trimmed) return undefined;
  if (!/^https?:\/\/[^/]*\.hdslb\.com\//i.test(trimmed)) return trimmed;

  const [base, query] = trimmed.split("?");
  const withoutSuffix = base.split("@")[0];
  const px = Math.max(16, Math.round(size));
  return `${withoutSuffix}@${px}w_${px}h.webp${query ? `?${query}` : ""}`;
}
