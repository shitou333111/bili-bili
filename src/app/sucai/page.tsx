"use client";

/**
 * /sucai 活动素材下载公开页
 *
 * 把「主播」页「其他」tab 顶部的「活动素材下载」模块公开到网络：
 * 数据来自公开接口 /api/config 的 anchor_activity_materials（admin 页维护），
 * 无需登录即可预览与下载。版式参考 /sing：居中渐变标题 + 径向渐变背景 + 底部主页按钮。
 */
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import SiteHomeButton from "@/components/SiteHomeButton";
import { saveToOutputFolder, usesOutputFolder } from "@/lib/output-folder";

type MaterialItem = { name: string; url: string };

/** 薄荷青主题：与 /sing 的黄绿、低饱和红区分开，但版式一致 */
const THEME = {
  "--s-text": "#17322f",
  "--s-muted": "#6b8783",
  "--s-border": "#cfe9e4",
  "--s-accent": "#1fa392",
  "--s-accent-strong": "#17877c",
  "--s-accent-soft": "#e2f6f2",
  "--s-card": "#ffffff",
  "--s-danger": "#c2543f",
} as CSSProperties;

const PAGE_BG =
  "radial-gradient(1100px 600px at 10% -10%, rgba(126,224,214,0.34), transparent 60%), radial-gradient(900px 600px at 100% 0%, rgba(120,200,230,0.26), transparent 55%), #eef7f7";

const TITLE_GRADIENT = "from-[#7fe3d4] via-[#2fb8a6] to-[#17877c]";

/** 兼容 // 与 http:// 协议头 */
function fixImageUrl(url: string): string {
  if (!url) return "";
  return url.replace(/^\/\//, "https://").replace(/^http:/, "https:");
}

/** 素材链接 → 预览地址（服务器相对路径同源，远程链接补全协议） */
function materialSrcUrl(url: string): string {
  if (!url) return "";
  if (url.startsWith("/")) return url;
  return fixImageUrl(url);
}

/** 从链接推断扩展名（无扩展名按 gif） */
function materialExt(url: string): string {
  return (url.match(/\.(gif|png|jpe?g|webp|avif|bmp)(?:$|[?&#])/i)?.[1] || "gif").toLowerCase();
}

export default function SucaiPage() {
  const [materials, setMaterials] = useState<MaterialItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [downloading, setDownloading] = useState<number | null>(null);
  const [hint, setHint] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  /** 素材下载次数（url → 次数，与软件内下载模块共享服务器累计） */
  const [clicks, setClicks] = useState<Record<string, number>>({});

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/config", { cache: "no-store" });
        const json = await res.json();
        const raw = json?.data?.anchor_activity_materials;
        const list: MaterialItem[] = Array.isArray(raw)
          ? raw
              .map((m: Record<string, unknown>) => ({
                name: String(m?.name ?? ""),
                url: String(m?.url ?? "").trim(),
              }))
              .filter((m) => m.url)
          : [];
        if (!cancelled) setMaterials(list);
      } catch {
        if (!cancelled) setLoadError("素材加载失败，请稍后刷新重试");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    // 下载次数单独拉取：失败静默（按钮退化为显示 0），不阻塞素材列表
    fetch("/api/materials/click", { cache: "no-store" })
      .then((r) => r.json())
      .then((json) => {
        if (!cancelled && json?.code === 0 && json.data && typeof json.data === "object") {
          setClicks(json.data as Record<string, number>);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  /** 上报一次下载：本地乐观 +1，服务器返回累计值后校正（与软件内模块共享同一份计数） */
  const reportDownload = useCallback((url: string) => {
    if (!url) return;
    setClicks((c) => ({ ...c, [url]: (c[url] ?? 0) + 1 }));
    fetch("/api/materials/click", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    })
      .then((r) => r.json())
      .then((json) => {
        const n = json?.data?.count;
        if (typeof n === "number") setClicks((c) => ({ ...c, [url]: n }));
      })
      .catch(() => {});
  }, []);

  const downloadMaterial = useCallback(
    async (index: number, mat: MaterialItem) => {
      if (downloading !== null) return;
      setDownloading(index);
      setHint(null);
      try {
        // 本地上传的素材是服务器相对路径，直取即可；远程链接走图片代理规避跨域/Referer 限制
        const fetchUrl = mat.url.startsWith("/")
          ? mat.url
          : `/api/proxy/image?url=${encodeURIComponent(mat.url)}`;
        const res = await fetch(fetchUrl);
        if (!res.ok) throw new Error(`素材获取失败(${res.status})`);
        const blob = await res.blob();
        const ext = materialExt(mat.url);
        const safeName = (mat.name || "素材").replace(/[\\/:*?"<>|]/g, "_") || "素材";
        const fileName = `${safeName}.${ext}`;
        // 桌面客户端（Windows Tauri）：统一落盘到「B瓜保存资源」目录（WebView2 不支持 <a download>）
        if (await usesOutputFolder()) {
          const dst = await saveToOutputFolder(new Uint8Array(await blob.arrayBuffer()), fileName);
          reportDownload(mat.url);
          setHint({ kind: "ok", text: `已保存到 ${dst}` });
          return;
        }
        const objectUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = objectUrl;
        a.download = fileName;
        a.style.display = "none";
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
        reportDownload(mat.url);
        setHint({ kind: "ok", text: `已开始下载「${mat.name || "素材"}」` });
      } catch {
        setHint({ kind: "err", text: "下载失败，请稍后重试" });
      } finally {
        setDownloading(null);
      }
    },
    [downloading, reportDownload],
  );

  return (
    <main
      className="relative min-h-screen text-[var(--s-text)]"
      style={{ ...THEME, background: PAGE_BG, minHeight: "100dvh" }}
    >
      <div className="mx-auto w-full max-w-3xl px-3 pb-16 pt-8 sm:px-6 sm:pt-10">
        {/* 标题（参考 /sing：居中 + 渐变字） */}
        <div className="relative text-center">
          <h1
            className={`bg-gradient-to-br bg-clip-text text-[26px] font-semibold tracking-tight text-transparent sm:text-[32px] ${TITLE_GRADIENT}`}
          >
            当前活动素材
          </h1>
          <p className="mt-2 text-[13px] text-[var(--s-muted)]">
            B站直播最新活动消息分享/素材下载，包括盲盒/合成动图等，方便主播用来拉票。主播可以收藏这个网址，每个活动都会更新素材。
          </p>
        </div>

        <section className="mt-6 rounded-xl border border-[var(--s-border)] bg-[var(--s-card)] p-4 shadow-sm sm:p-5">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-base font-bold tracking-tight">活动素材下载</h2>
            {!loading && materials.length > 0 && (
              <span className="text-xs text-[var(--s-muted)]">{materials.length} 个素材</span>
            )}
          </div>

          {loading ? (
            <div className="mt-4 rounded-lg border border-dashed border-[var(--s-border)] p-8 text-center text-sm text-[var(--s-muted)]">
              正在加载素材…
            </div>
          ) : loadError ? (
            <div className="mt-4 rounded-lg border border-dashed border-[var(--s-border)] p-8 text-center text-sm text-[var(--s-danger)]">
              {loadError}
            </div>
          ) : materials.length === 0 ? (
            <div className="mt-4 rounded-lg border border-dashed border-[var(--s-border)] p-8 text-center text-sm text-[var(--s-muted)]">
              暂无活动素材
            </div>
          ) : (
            <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {materials.map((mat, i) => (
                <div
                  key={`${mat.url}-${i}`}
                  className="flex flex-col items-center gap-2 rounded-lg border border-[var(--s-border)] bg-white p-2"
                >
                  <div className="flex aspect-square w-full items-center justify-center overflow-hidden rounded bg-[var(--s-accent-soft)]">
                    <img
                      src={materialSrcUrl(mat.url)}
                      alt={mat.name}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      className="max-h-full max-w-full object-contain"
                    />
                  </div>
                  <div
                    className="w-full truncate text-center text-xs text-[var(--s-muted)]"
                    title={mat.name}
                  >
                    {mat.name || "未命名"}
                  </div>
                  <button
                    type="button"
                    onClick={() => void downloadMaterial(i, mat)}
                    disabled={downloading !== null}
                    className="w-full rounded-lg bg-[var(--s-accent)] py-1.5 text-xs font-medium text-white transition hover:bg-[var(--s-accent-strong)] disabled:opacity-50"
                  >
                    {downloading === i ? "下载中…" : `下载（${clicks[mat.url] ?? 0}）`}
                  </button>
                </div>
              ))}
            </div>
          )}

          {hint && (
            <p
              className={`mt-3 text-center text-[11px] ${
                hint.kind === "err" ? "text-[var(--s-danger)]" : "text-[var(--s-accent-strong)]"
              }`}
            >
              {hint.text}
            </p>
          )}
        </section>

        {/* 模拟器合集入口：固定网址，收录历次活动的模拟器 */}
        <section className="mt-4 rounded-xl border border-[var(--s-border)] bg-[var(--s-card)] p-4 shadow-sm sm:p-5">
          <h2 className="text-base font-bold tracking-tight">最新活动模拟器</h2>
          <p className="mt-1 text-[12px] leading-relaxed text-[var(--s-muted)]">
            这里收录了历次活动的模拟器（工坊 / 盲盒），点开即可直接游玩。网址固定，会及时更新作者的最新模拟器，并保留所有历史模拟器。
          </p>
          <a
            href="/moniqi"
            className="mt-3 inline-flex items-center gap-1 rounded-full bg-[var(--s-accent)] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[var(--s-accent-strong)]"
          >
            去玩模拟器
            <span aria-hidden="true">→</span>
          </a>
        </section>

        <SiteHomeButton />
      </div>
    </main>
  );
}
