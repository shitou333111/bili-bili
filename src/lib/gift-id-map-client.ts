/**
 * 客户端加载内置礼物映射表（public/gift-id-map.json）。
 * 加载一次后同步可查；优先本地静态资源，失败时回退到服务器。
 */

import { hasBuiltInGiftMap, setBuiltInGiftMap, type BuiltInGiftMapData } from "./gift-id-map";
import { serverFetch } from "./server-api";

let promise: Promise<void> | null = null;

export function loadBuiltInGiftMapClient(): Promise<void> {
  if (hasBuiltInGiftMap()) return Promise.resolve();
  if (promise) return promise;
  promise = (async () => {
    let data: BuiltInGiftMapData | null = null;
    try {
      const res = await fetch("/gift-id-map.json", { cache: "force-cache" });
      if (res.ok) data = (await res.json()) as BuiltInGiftMapData;
    } catch {
      // 忽略，尝试服务器回退
    }
    if (!data) {
      try {
        data = await serverFetch<BuiltInGiftMapData>("/gift-id-map.json", undefined, 15000);
      } catch {
        data = null;
      }
    }
    if (data) setBuiltInGiftMap(data);
    else promise = null;
  })();
  return promise;
}
