/**
 * 点歌听 · 软件内播放歌词
 *
 * 音乐服务按「平台歌曲 id」返回官方增强型 LRC：
 *   [00:28.95]故事的小黄花[00:32.38]            （逐行，末尾标签为该句唱完时间）
 *   [00:00.00]晴[00:00.04]天 [00:00.09]DJ ...   （逐字/逐词时间戳）
 * 这里统一解析为 LyricLine[]（行级歌词按字/词均分估算逐字节奏），并作为桥接：
 * 订阅软件内播放器快照 → 拉取歌词 → 推给点歌厅面板（subscribeLyric）
 * 与画布（displayDanmaku.pushLyricTrack / pushLyricSync）。
 */
import { serverFetch } from "@/lib/server-api";
import { isSingPlatform } from "@/lib/sing/types";
import type {
  LyricLine,
  LyricSyncData,
  LyricTrackData,
  LyricWord,
} from "@/lib/display/types";
import {
  inAppPlayerSnapshot,
  subscribeInAppPlayer,
  type InAppPlayerSnapshot,
} from "./inapp-player";

// ==================== 解析 ====================

export interface ParsedLyric {
  lines: LyricLine[];
  /** 是否来自逐字/逐词时间戳（false = 行级歌词，按字/词估算逐字节奏） */
  wordLevel: boolean;
  /** 时间轴是否与歌曲时长相符（false = 疑似歌词与当前歌曲不匹配） */
  aligned: boolean;
}

const TIME_TAG_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

/** 歌词开头的署名行（作词 / 作曲 / 编曲 / 吉他 / 混音 等制作信息行），不参与显示 */
const CREDIT_RE =
  /^(作词|作曲|编曲|词曲|词|曲|制作人|监制|出品人?|出品|发行|混音|母带|和声|录音|人声编辑|企划|音乐统筹|统筹|吉他|贝斯|鼓|弦乐|键盘|PGM|OP|SP)[^:：\n]{0,10}[:：]/i;

/** 平台对缺失歌词返回的占位文本（如网易云「暂无歌词」），视为无歌词 */
const PLACEHOLDER_RE = /^(暂无歌词|无歌词|该歌曲暂无歌词|歌词加载失败)[。.!！]*$/;

function isNoiseText(text: string): boolean {
  return CREDIT_RE.test(text) || PLACEHOLDER_RE.test(text);
}

interface RawSeg {
  start: number;
  text: string;
}

interface RawRow {
  startMs: number;
  /** 行尾空文本时间标签（该句唱完时间，常见于逐行增强 LRC） */
  endHint?: number;
  text: string;
  /** 逐字行：带时间戳的字/词（保留原文本，含词间空格） */
  words?: Array<{ text: string; startMs: number }>;
  wordLevel: boolean;
}

function parseTags(line: string): Array<{ pos: number; end: number; ms: number }> {
  const tags: Array<{ pos: number; end: number; ms: number }> = [];
  TIME_TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TIME_TAG_RE.exec(line))) {
    const min = Number(m[1]);
    const sec = Number(m[2]);
    const frac = m[3] ? Number(m[3].padEnd(3, "0")) : 0;
    tags.push({ pos: m.index, end: m.index + m[0].length, ms: min * 60_000 + sec * 1000 + frac });
  }
  return tags;
}

/** 把一句文本切成逐字/逐词单元：英文/数字连成一个词（含尾随空格），中文每字一个单元 */
function splitUnits(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  const isWordChar = (c: string) => /[A-Za-z0-9'’_-]/.test(c);
  const isSpace = (c: string) => /\s/.test(c);
  for (const ch of Array.from(text)) {
    if (isWordChar(ch)) {
      cur += ch;
    } else if (isSpace(ch)) {
      if (cur) {
        cur += ch;
        out.push(cur);
        cur = "";
      } else if (out.length) {
        out[out.length - 1] += ch;
      } else {
        cur += ch;
      }
    } else {
      if (cur) {
        out.push(cur);
        cur = "";
      }
      out.push(ch);
    }
  }
  if (cur) out.push(cur);
  return out.length ? out : [text];
}

/** 行级歌词的逐字估算：按单元（中文字/英文词）权重均分 [startMs, endMs] */
function splitLineWords(text: string, startMs: number, endMs: number): LyricWord[] {
  const units = splitUnits(text);
  const total = Math.max(200, endMs - startMs);
  const weights = units.map((u) => Math.max(1, Array.from(u.replace(/\s+/g, "")).length));
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = startMs;
  return units.map((u, i) => {
    const dur = (total * weights[i]) / sum;
    const wStart = Math.round(acc);
    const wEnd = i === units.length - 1 ? Math.round(endMs) : Math.round(acc + dur);
    acc += dur;
    return { text: u, startMs: wStart, endMs: Math.max(wStart + 20, wEnd) };
  });
}

/** 解析增强型 LRC（行级 / 逐字混合兼容）；durationSec 用于判断时间轴是否与歌曲匹配 */
export function parseLyric(raw: string, durationSec?: number): ParsedLyric {
  const rows: RawRow[] = [];
  for (const line of String(raw || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const tags = parseTags(line);
    if (tags.length === 0) continue; // 无时间标签的元数据行（[ti:] [ar:] 等）
    const segs: RawSeg[] = [];
    for (let i = 0; i < tags.length; i++) {
      const textStart = tags[i].end;
      const textEnd = i + 1 < tags.length ? tags[i + 1].pos : line.length;
      segs.push({ start: tags[i].ms, text: line.slice(textStart, textEnd) });
    }
    const tail = segs[segs.length - 1];
    const endHint =
      segs.length > 1 && tail && tail.text.trim() === "" ? tail.start : undefined;
    const nonEmpty = segs
      .map((s, i) => ({ ...s, i }))
      .filter((s) => s.text.trim().length > 0);
    if (nonEmpty.length === 0) continue;

    if (nonEmpty.length >= 2) {
      // 逐字/逐词行：每段是一个字/词；纯空白段并入前一个词（保留词间空格）
      const words: Array<{ text: string; startMs: number }> = [];
      for (const seg of segs) {
        if (!seg.text.trim()) {
          if (words.length > 0) words[words.length - 1].text += seg.text;
          continue;
        }
        words.push({ text: seg.text, startMs: Math.max(0, seg.start) });
      }
      if (words.length === 0) continue;
      const text = words.map((w) => w.text).join("").trim();
      if (!text || isNoiseText(text)) continue;
      rows.push({ startMs: words[0].startMs, endHint, text, words, wordLevel: true });
      continue;
    }

    // 单段非空：要么是普通逐行，要么是标准 LRC 多时间戳复用（[t1][t2]同一句）
    const seg = nonEmpty[0];
    const text = seg.text.trim();
    if (!text || isNoiseText(text)) continue;
    for (let i = 0; i < seg.i; i++) {
      rows.push({ startMs: Math.max(0, segs[i].start), text, wordLevel: false });
    }
    rows.push({ startMs: Math.max(0, seg.start), endHint, text, wordLevel: false });
  }

  rows.sort((a, b) => a.startMs - b.startMs);
  // 同一时间戳的重复行（增强 LRC 的翻译/音译行等）保留首条
  const uniq: RawRow[] = [];
  for (const r of rows) {
    const prev = uniq[uniq.length - 1];
    if (prev && r.startMs - prev.startMs < 30) continue;
    uniq.push(r);
  }

  const lines: LyricLine[] = [];
  for (let i = 0; i < uniq.length; i++) {
    const r = uniq[i];
    const nextStart = i + 1 < uniq.length ? uniq[i + 1].startMs : Infinity;
    let endMs: number;
    let words: LyricWord[];
    if (r.words && r.words.length > 0) {
      const lastWordStart = r.words[r.words.length - 1].startMs;
      const minEnd = Math.max(r.startMs + 300, lastWordStart + 200);
      const hint = r.endHint !== undefined && r.endHint > minEnd ? r.endHint : undefined;
      endMs = Number.isFinite(nextStart)
        ? Math.min(nextStart, Math.max(minEnd, hint ?? nextStart))
        : Math.max(minEnd + 900, hint ?? 0);
      if (endMs < minEnd) endMs = minEnd;
      words = r.words.map((w, j) => {
        const nextW = r.words![j + 1];
        const wEnd = nextW
          ? Math.max(w.startMs + 40, nextW.startMs)
          : Math.max(w.startMs + 200, endMs);
        return { text: w.text, startMs: w.startMs, endMs: wEnd };
      });
    } else {
      // 逐行：估算一句时长，且不超过下一句开始时间
      const est = Math.min(6000, Math.max(1600, r.text.length * 360));
      const hint =
        r.endHint !== undefined && r.endHint > r.startMs + 400 ? r.endHint : undefined;
      if (Number.isFinite(nextStart)) {
        endMs = Math.min(nextStart, Math.max(r.startMs + 800, hint ?? nextStart));
      } else {
        endMs = hint ?? r.startMs + est;
      }
      if (endMs < r.startMs + 300) endMs = r.startMs + 300;
      words = splitLineWords(r.text, r.startMs, endMs);
    }
    lines.push({ startMs: r.startMs, endMs, text: r.text, words });
  }

  const wordRowCount = uniq.filter((r) => r.wordLevel).length;
  const wordLevel = uniq.length > 0 && wordRowCount > 0 && wordRowCount * 2 >= uniq.length;
  const dur = Number(durationSec);
  const aligned =
    !Number.isFinite(dur) || dur <= 0 || lines.length === 0
      ? true
      : lines[0].startMs <= dur * 1000 + 5000;
  return { lines, wordLevel, aligned };
}

/** 按播放进度（毫秒）二分查找当前行下标；早于第一句返回 -1 */
export function findLyricLineIndex(lines: LyricLine[], tMs: number): number {
  if (!lines.length || tMs < lines[0].startMs) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid].startMs <= tMs) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// ==================== 状态与桥接 ====================

export type LyricLoadState = "idle" | "loading" | "ok" | "none" | "error";

export interface LyricSnapshot {
  state: LyricLoadState;
  /** 当前曲目 key（平台:id）；无曲目为空 */
  key: string;
  songName?: string;
  parsed: ParsedLyric | null;
  error?: string;
}

let snapshot: LyricSnapshot = { state: "idle", key: "", parsed: null };
const listeners = new Set<(s: LyricSnapshot) => void>();
const parsedCache = new Map<string, ParsedLyric>();
let currentTrackKey = "";
let requestSeq = 0;
let started = false;

function emit(next: LyricSnapshot): void {
  snapshot = next;
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch {
      /* 单个订阅者异常不影响其他订阅者 */
    }
  }
}

/** 订阅歌词状态（立即回放当前快照；返回取消订阅函数） */
export function subscribeLyric(fn: (s: LyricSnapshot) => void): () => void {
  listeners.add(fn);
  fn(snapshot);
  return () => {
    listeners.delete(fn);
  };
}

/** 取当前歌词状态（首帧渲染用） */
export function lyricSnapshot(): LyricSnapshot {
  return snapshot;
}

/** 清空解析缓存（测试/调试用） */
export function clearLyricCache(): void {
  parsedCache.clear();
}

type DanmakuModule = typeof import("@/lib/display/danmaku");
let danmakuMod: DanmakuModule | null = null;

/** 动态取画布广播器（避免 danmaku ↔ song-request 的静态循环依赖） */
async function getDisplayDanmaku(): Promise<DanmakuModule["displayDanmaku"] | null> {
  try {
    if (!danmakuMod) danmakuMod = await import("@/lib/display/danmaku");
    return danmakuMod.displayDanmaku;
  } catch {
    return null;
  }
}

async function pushTrackToCanvas(track: LyricTrackData | null): Promise<void> {
  const dm = await getDisplayDanmaku();
  if (!dm) return;
  try {
    await dm.pushLyricTrack(track);
  } catch {
    /* 广播失败不影响面板显示 */
  }
}

async function pushSyncToCanvas(sync: LyricSyncData): Promise<void> {
  const dm = await getDisplayDanmaku();
  if (!dm) return;
  try {
    await dm.pushLyricSync(sync);
  } catch {
    /* 同上 */
  }
}

function buildTrackData(key: string, name: string, parsed: ParsedLyric): LyricTrackData {
  return { key, name, wordLevel: parsed.wordLevel, lines: parsed.lines };
}

interface LyricSongInput {
  platform: string;
  id: string;
  playId?: string;
  name: string;
  artists: string[];
  album?: string;
  duration?: number;
}

function isServiceError(err: string): boolean {
  return /unavailable|timeout|network|lyric_failed/i.test(err);
}

async function loadLyric(key: string, seq: number, song: LyricSongInput): Promise<void> {
  try {
    const res = await serverFetch<{
      code: number;
      data?: { ok: boolean; lyric?: string; error?: string };
    }>(
      "/api/sing/lyric",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: song.platform,
          id: song.id,
          playId: song.playId,
          name: song.name,
          artists: song.artists,
          album: song.album,
          duration: song.duration,
        }),
      },
      25_000,
    );
    if (seq !== requestSeq || key !== currentTrackKey) return; // 已切歌，丢弃陈旧响应
    const data = res?.data;
    if (!res || res.code !== 0 || !data?.ok || !data.lyric) {
      const err = String(data?.error || "");
      const state: LyricLoadState = isServiceError(err) ? "error" : "none";
      emit({ state, key, songName: song.name, parsed: null, error: err || "lyric_not_found" });
      await pushTrackToCanvas(null);
      return;
    }
    const parsed = parseLyric(data.lyric, song.duration);
    if (parsed.lines.length === 0) {
      emit({ state: "none", key, songName: song.name, parsed: null, error: "lyric_empty" });
      await pushTrackToCanvas(null);
      return;
    }
    parsedCache.set(key, parsed);
    emit({ state: "ok", key, songName: song.name, parsed });
    await pushTrackToCanvas(buildTrackData(key, song.name, parsed));
    // 立即补推一次进度，画布拿到当前句开始跳动（不必等下一次快照）
    const ps = inAppPlayerSnapshot();
    if (ps.hasTrack && ps.song && `${ps.song.platform}:${ps.song.id}` === key) {
      await pushSyncToCanvas({
        key,
        position: ps.position,
        playing: ps.playing && !ps.paused,
        at: Date.now(),
      });
    }
  } catch {
    if (seq !== requestSeq || key !== currentTrackKey) return;
    emit({ state: "error", key, songName: song.name, parsed: null, error: "network" });
    await pushTrackToCanvas(null);
  }
}

async function handlePlayerSnapshot(s: InAppPlayerSnapshot): Promise<void> {
  const song = s.song;
  if (!s.hasTrack || !song || !song.id || !isSingPlatform(song.platform)) {
    if (currentTrackKey) {
      currentTrackKey = "";
      requestSeq++;
      emit({ state: "idle", key: "", parsed: null });
      await pushTrackToCanvas(null);
    }
    return;
  }
  const key = `${song.platform}:${song.id}`;
  if (key !== currentTrackKey) {
    currentTrackKey = key;
    const seq = ++requestSeq;
    const cached = parsedCache.get(key);
    if (cached) {
      emit({ state: "ok", key, songName: song.name, parsed: cached });
      await pushTrackToCanvas(buildTrackData(key, song.name, cached));
    } else {
      emit({ state: "loading", key, songName: song.name, parsed: null });
      await pushTrackToCanvas(null);
      void loadLyric(key, seq, {
        platform: song.platform,
        id: song.id,
        playId: song.playId,
        name: song.name,
        artists: song.artists,
        album: song.album,
        duration: song.duration,
      });
    }
  }
  // 推进画布歌词同步（仅在歌词就绪时；画布按 at 外推当前时间）
  if (snapshot.state === "ok" && snapshot.key === key) {
    await pushSyncToCanvas({
      key,
      position: s.position,
      playing: s.playing && !s.paused,
      at: Date.now(),
    });
  }
}

/** 初始化歌词桥接（幂等）：订阅软件内播放器快照，切曲自动拉歌词并广播到画布 */
export function initLyricBridge(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  subscribeInAppPlayer((s) => {
    void handlePlayerSnapshot(s);
  });
}

// 模块在浏览器环境加载即初始化，保证主窗口一直有桥接（即使未打开点歌面板）
if (typeof window !== "undefined") {
  initLyricBridge();
}
