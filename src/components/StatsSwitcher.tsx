"use client";

/**
 * 页面顶部的统计切换：胶囊按钮「城堡榜」「合成榜」同页切换，右侧是黑白榜外链。
 * 选中 / 未选中样式参考 /hbb：用填充色变化区分（黑底白字 vs 白底灰字）。
 * 合成活动一侧的图标使用“第一个勾选活动的最大礼物”图标。
 */
const CASTLE_ICON = "https://s1.hdslb.com/bfs/live/4ee13c275e13b0a7404bd8af035775db3c721b86.png";
const HBB_URL = "https://bili-bili.icu/hbb";

export default function StatsSwitcher({
  active,
  onChange,
  synthIcon,
}: {
  active: "castle" | "synth";
  onChange: (view: "castle" | "synth") => void;
  /** 第一个勾选活动的最大礼物图标（未配置活动时显示占位圆） */
  synthIcon?: string;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-center justify-center gap-2 sm:mb-6 sm:gap-4 lg:gap-7">
      <Pill
        active={active === "castle"}
        onClick={() => onChange("castle")}
        label="城堡榜"
        icon={
          <img src={CASTLE_ICON} alt="" draggable={false} className="h-6 w-6 shrink-0" />
        }
      />
      <Pill
        active={active === "synth"}
        onClick={() => onChange("synth")}
        label="合成榜"
        icon={
          synthIcon ? (
            <img src={synthIcon} alt="" draggable={false} className="h-6 w-6 shrink-0" />
          ) : (
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#efe8ff] text-[11px] font-semibold text-[#6d3fd0]">
              合
            </span>
          )
        }
      />
      <a
        href={HBB_URL}
        target="_blank"
        rel="noreferrer"
        className="ml-1 inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#e8d8a8] bg-white/70 px-4 text-[14px] font-medium text-[#8a5a00] transition hover:border-[#d8b96a] hover:bg-white sm:ml-2 sm:h-10 sm:px-5 sm:text-[15px]"
      >
        黑白榜
        <svg
          viewBox="0 0 24 24"
          className="h-4 w-4"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M7 17 17 7" />
          <path d="M9 7h8v8" />
        </svg>
      </a>
    </div>
  );
}

function Pill({
  active,
  onClick,
  label,
  icon,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  icon: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-4 text-[14px] font-semibold transition active:scale-[0.97] sm:h-10 sm:px-5 sm:text-[15px] ${
        active
          ? "border-black bg-black text-white shadow-sm"
          : "border-black/10 bg-white/70 text-black/55 hover:bg-white hover:text-black/75"
      }`}
    >
      <span className={active ? "shrink-0" : "shrink-0 opacity-60"}>{icon}</span>
      <span>{label}</span>
    </button>
  );
}
