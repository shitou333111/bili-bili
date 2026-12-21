import { existsSync, readFileSync } from "fs";
import path from "path";
import { hasBuiltInGiftMap, setBuiltInGiftMap, type BuiltInGiftMapData } from "./gift-id-map";

let loaded = false;

/** 服务端加载内置礼物映射表（public/gift-id-map.json），进程内只读一次 */
export function ensureBuiltInGiftMapServer(): boolean {
  if (loaded || hasBuiltInGiftMap()) {
    loaded = true;
    return true;
  }
  loaded = true;
  try {
    const file = path.join(process.cwd(), "public", "gift-id-map.json");
    if (!existsSync(file)) return false;
    const data = JSON.parse(readFileSync(file, "utf-8")) as BuiltInGiftMapData;
    setBuiltInGiftMap(data);
    return true;
  } catch (err) {
    console.warn("[GiftIdMap] 加载内置礼物映射失败:", err instanceof Error ? err.message : err);
    return false;
  }
}
