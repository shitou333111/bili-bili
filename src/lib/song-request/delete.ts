/**
 * 点歌听 · 删除一条点歌记录
 *
 * 删除不只是抹掉记录：如果这首歌正在播放或还在排队，也要同步从播放队列移除，
 * 保证「软件内播放 / 各本机音乐软件」下删除效果一致：
 * - 正在播放：立即切到下一首排队歌曲（队列为空时让播放器跳过当前曲）；
 * - 排队中：从队列移除（网易云已插播的残留项由队列轮询发现后跳过）；
 * - 已播放/失败/未匹配等历史记录：只删除记录本身。
 */
import { removeLocalQueueEntryByRecord } from "./queue";
import { removeInAppEntryByRecord } from "./inapp-player";
import { removeSongRequestLog, type SongRequestLogEntry } from "./log";

export async function deleteSongRequest(mid: number, entry: SongRequestLogEntry): Promise<void> {
  try {
    await removeSongRequestLog(mid, entry.ts);
  } catch (e: any) {
    console.warn("[点歌听]删除点歌记录失败", e?.message || e);
  }
  try {
    removeInAppEntryByRecord(entry.ts);
  } catch (e: any) {
    console.warn("[点歌听]从软件内播放队列删除失败", e?.message || e);
  }
  try {
    await removeLocalQueueEntryByRecord(entry.ts);
  } catch (e: any) {
    console.warn("[点歌听]从本机播放队列删除失败", e?.message || e);
  }
}
