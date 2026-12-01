"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import BulbIcon from "@/components/BulbIcon";

/**
 * 「数据不准？」提醒按钮（黄色灯泡）：点击弹出居中说明面板。
 * 用于 bao 页的收集状态行右侧。
 */
export default function AccuracyTipButton() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="查看数据说明"
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#f0e2a0] bg-white/70 px-2.5 py-1 font-medium text-[#a67c00] transition hover:bg-amber-50"
      >
        <BulbIcon className="h-3.5 w-3.5" />
        数据不准？
      </button>
      {open &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-5"
            onClick={() => setOpen(false)}
          >
            <div
              className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-2 flex items-center justify-center gap-2">
                <BulbIcon className="h-5 w-5" />
                <h3 className="text-base font-semibold">数据说明</h3>
              </div>
              <p className="text-sm leading-relaxed text-black/65">
                此网站还在测试阶段，本期城堡/合成的记录暂时用作调试，已知数据不全，正在改进，下一期活动会更准确。
                <br />
                可以使用【黑白榜】查看自己的数据，那里是准确的，即使是过去的数据，并且有盈亏排名。
                <br />
                抱歉把你的本期数据少算漏算。
              </p>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="mt-4 w-full rounded-lg bg-[#1f1c17] py-2 text-sm font-medium text-white transition hover:opacity-90"
              >
                知道了
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
