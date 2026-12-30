import { NextResponse } from "next/server";
import { fetchMusicLyric } from "@/lib/sing/music-service";
import { isSingPlatform, type SongRef } from "@/lib/sing/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/sing/lyric
 * body: { platform, id, playId?, name, artists, album?, duration? }
 *
 * 按平台歌曲 id 获取官方歌词（增强型 LRC：逐字或逐行时间戳），
 * 供点歌厅面板歌词与画布逐字歌词共用。
 */
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 400, message: "请求体不是合法 JSON", data: null }, { status: 400 });
  }
  const platform = body?.platform;
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (!isSingPlatform(platform) || !id) {
    return NextResponse.json(
      { code: 0, message: "bad_request", data: { ok: false, error: "bad_request" } },
      { status: 400 },
    );
  }
  const song: SongRef = {
    platform,
    id,
    playId: typeof body?.playId === "string" && body.playId ? body.playId : undefined,
    name: typeof body?.name === "string" ? body.name : "",
    artists: Array.isArray(body?.artists) ? body.artists.map(String) : [],
    album: typeof body?.album === "string" && body.album ? body.album : undefined,
    duration: Number(body?.duration) > 0 ? Number(body.duration) : undefined,
  };
  const r = await fetchMusicLyric(song);
  return NextResponse.json({
    code: 0,
    message: r.ok ? "ok" : r.error || "lyric_failed",
    data: { ok: r.ok, lyric: r.lyric, error: r.error },
  });
}
