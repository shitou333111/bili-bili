import { NextResponse } from "next/server";
import { IGNITE_RATE, MAX_LEVEL, MONI_EXPECT, MONI_LEVELS } from "@/lib/moni/config";
import { readSimulatorClicks } from "@/lib/simulator-clicks";

export const dynamic = "force-dynamic";

/** 官方页面副本（scripts/moni/fetch-official.mjs 生成），iframe 同源加载后可注入拦截脚本 */
const OFFICIAL = "/moni/official/index.html";
/** 页面总点击计数 key（与 /api/moni/clicks 共用） */
const CLICK_KEY = "moni";

function safeJson(v: unknown): string {
  return JSON.stringify(v).replace(/</g, "\\u003c");
}

function render(initialClicks: number): string {
  const cfg = safeJson({
    rate: IGNITE_RATE,
    maxLevel: MAX_LEVEL,
    levels: MONI_LEVELS,
    expect: MONI_EXPECT,
    // 与 public/moni/mock.js 的 DEFAULT_ANCHOR.uid 保持一致；
    // 官方页面用 URL 的 uid 参数初始化 currentSelectAnchorId，缺省会导致首屏 toast「未获取到收礼主播」
    defaultAnchorUid: "3546967191849918",
  });

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<link rel="icon" href="/orig_icon.png">
<title>糖果奇灯 · 模拟器</title>
<style>
:root{--bg:#120f19;--panel:#1c1826;--line:#2e2840;--gold:#ffc84a;--text:#f1ecff;--dim:#9c94b8;--ok:#63d68a}
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{height:100dvh;display:flex;flex-direction:column;overflow:hidden;background:var(--bg);color:var(--text);font:14px/1.6 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;-webkit-font-smoothing:antialiased}
[hidden]{display:none!important}
::-webkit-scrollbar{width:9px;height:9px}
::-webkit-scrollbar-thumb{background:#3a3352;border-radius:6px}
::-webkit-scrollbar-track{background:#17131f}
/* ---------- 顶部横幅（沿用 /moniqi 的横幅：黄色提醒条；窄屏时提示内容收起到灯泡按钮） ---------- */
.topbar{flex:0 0 auto;position:sticky;top:0;z-index:50;padding:5px 10px;background:#f5d54a;border-bottom:1px solid rgba(150,116,26,.35)}
.bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
/* 灯泡：窄屏时提示内容的入口（首次打开以模态轻提示展示，10 秒后收纳进来） */
.bulb{display:none;flex:0 0 auto;width:30px;height:30px;padding:0;border:0;border-radius:50%;align-items:center;justify-content:center;cursor:pointer;background:rgba(255,193,7,.22);color:#8a6d1b;-webkit-tap-highlight-color:transparent;transition:transform .2s ease}
.bulb svg{width:17px;height:17px}
.bulb:active{transform:scale(.9)}
.bulb.blink{animation:bulbBlink .85s ease 2}
@keyframes bulbBlink{0%,100%{background:rgba(255,193,7,.22);transform:scale(1)}50%{background:#ffc107;box-shadow:0 0 0 6px rgba(255,193,7,.3);transform:scale(1.14)}}
/* 窄屏提示模态框：居中轻提示，收起时沿弧线缩向灯泡 */
.credit-modal{display:none;position:fixed;left:50%;top:50%;z-index:80;width:min(86vw,340px);padding:18px 18px;border-radius:16px;background:#fffdf5;border:1px solid rgba(176,141,44,.28);color:#4a3d18;font-size:16px;line-height:1.85;text-align:center;--fx:0px;--fy:0px;box-shadow:0 18px 46px -16px rgba(0,0,0,.45);transform:translate(-50%,-50%) scale(1);opacity:1;transition:transform .35s ease,opacity .3s ease}
.credit-modal.gone{opacity:0;pointer-events:none;transform:translate(-50%,-50%) scale(.2)}
.credit-modal .cline{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:2px}
.credit-modal.flying{animation:creditFly .5s cubic-bezier(.4,0,.2,1) forwards}
@keyframes creditFly{0%{transform:translate(-50%,-50%) scale(1);opacity:1}100%{transform:translate(calc(-50% + var(--fx)),calc(-50% + var(--fy))) scale(.06);opacity:0}}
.credit-backdrop{display:none;position:fixed;inset:0;z-index:79;background:rgba(0,0,0,.5);transition:opacity .5s ease}
@media(max-width:640px){.credit-modal{display:block}.credit-backdrop{display:block}}
.credit-backdrop.gone{display:none}
.credit{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:2px;flex:1 1 200px;min-width:0;margin:0;font-size:13.5px;line-height:1.75;color:rgba(0,0,0,.62);text-align:center}
@media(max-width:1000px){.credit{display:block;text-align:justify;text-justify:inter-ideograph}}
.mlink{color:#c2185b;font-weight:700;text-decoration:underline;text-underline-offset:2px}
.mlink:active{opacity:.7}
.btn{border:0;border-radius:999px;padding:6px 12px;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;text-decoration:none;-webkit-tap-highlight-color:transparent}
.btn.site{display:inline-flex;align-items:center;gap:4px;background:rgba(255,255,255,.85);color:#4a3d18;flex:0 0 auto}
.btn.site svg{width:17px;height:17px}
.btn.ghost{background:rgba(255,255,255,.85);color:#4a3d18}
.btn.ghost:active{background:rgba(255,255,255,.65)}
.actions{display:flex;align-items:center;gap:6px;flex:0 0 auto}
/* 横幅最右侧：页面总点击次数（小眼睛 + 次数） */
.total{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;font-size:13px;font-weight:600;color:rgba(0,0,0,.55);white-space:nowrap}
.total svg{width:16px;height:16px;opacity:.75}
.total .num{font-variant-numeric:tabular-nums}
.seg{display:inline-flex;gap:2px;padding:2px;border-radius:999px;background:rgba(255,255,255,.62);flex:0 0 auto}
.seg button{display:inline-flex;align-items:center;justify-content:center;border:0;background:transparent;border-radius:999px;padding:7px 13px 5px;font-size:13px;font-weight:600;line-height:1;color:rgba(0,0,0,.55);cursor:pointer;-webkit-tap-highlight-color:transparent;transition:background .18s,color .18s}
.seg button[aria-selected="true"]{background:#fff;color:#111;box-shadow:0 1px 4px rgba(0,0,0,.12)}
/* 窄屏：网站主页只留图标；灯泡 + 居中选项卡 + 右侧操作 */
@media(max-width:640px){
  .topbar{padding:4px 8px}
  .bar{display:grid;grid-template-columns:auto auto minmax(0,1fr) auto;align-items:center;gap:6px}
  .btn.site{grid-column:1;padding:5px 8px;font-size:11.5px}
  .btn.site span{display:none}
  .bulb{display:flex;grid-column:2}
  .credit{display:none}
  #tabs{grid-column:3;justify-self:center}
  .actions{grid-column:4;justify-self:end;gap:5px}
  .seg button{padding:7px 8px 4px;font-size:12px}
  .btn{padding:5px 8px;font-size:11.5px}
  .total{font-size:11.5px;gap:3px}
  .total svg{width:14px;height:14px}
}
main{flex:1;min-height:0;overflow:hidden;position:relative}
.view{height:100%}
.stage{height:100%;display:flex;justify-content:center;background:#0b0b0d;overflow-y:auto}
.stage iframe{width:min(100%,520px);height:100%;border:0;background:#0b0b0d;display:block;min-height:100%}
.advice{height:100%;display:flex;gap:12px;padding:10px;box-sizing:border-box}
.adviceStage{flex:1;min-width:0;display:flex;justify-content:center;background:#0b0b0d;border-radius:12px;overflow:hidden;border:1px solid rgba(255,255,255,.06)}
.adviceStage iframe{width:min(100%,520px);height:100%;border:0;display:block}
.adviceSide{width:370px;flex:0 0 auto;overflow-y:auto;display:flex;flex-direction:column;gap:10px;padding-right:2px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:12px 14px}
.card h3{margin:0 0 8px;font-size:13px;color:var(--gold);font-weight:700;letter-spacing:.3px}
.desc{margin:0 0 10px;font-size:12px;color:var(--dim);line-height:1.65}
.kv{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:5px 0;font-size:13px}
.kv span{color:var(--dim)}
.kv b{font-variant-numeric:tabular-nums}
.pos{color:var(--ok)}.neg{color:#ff7d7d}
.verdict{margin-top:8px;padding:9px 11px;border-radius:10px;font-size:12.5px;line-height:1.65;background:rgba(255,200,74,.1);border:1px solid rgba(255,200,74,.25);color:#ffe3a3}
.verdict.warn{background:rgba(255,120,120,.1);border-color:rgba(255,120,120,.3);color:#ffc0c0}
.verdict.good{background:rgba(99,214,138,.1);border-color:rgba(99,214,138,.3);color:#b8f0cb}
.verdict .postip{margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,.14);font-size:12px;opacity:.92}
.hint{font-size:12.5px;color:var(--dim);line-height:1.7;margin:0}
.wait{margin:10px 0 0;padding:10px 12px;border-radius:10px;font-size:13px;font-weight:600;letter-spacing:.5px;color:#ffd66b;text-align:center;background:rgba(255,200,74,.1);border:1px dashed rgba(255,200,74,.45);animation:waitBlink 1.2s ease-in-out infinite}
@keyframes waitBlink{0%,100%{opacity:1}50%{opacity:.35}}
.theory p{margin:0 0 8px;font-size:12.5px;color:#c9c2de;line-height:1.7}
.theory p:last-child{margin-bottom:0}
.theory em{font-style:normal;font-weight:700;color:#ffd66b;background:rgba(255,200,74,.14);border-radius:4px;padding:0 2px}
.lvbtns{display:inline-flex;gap:4px}
.lvbtns button{border:1px solid var(--line);background:transparent;color:var(--dim);border-radius:7px;min-width:24px;height:22px;padding:0 6px;font-size:12px;line-height:22px;cursor:pointer}
.lvbtns button.on{background:var(--gold);border-color:var(--gold);color:#2b1d00;font-weight:700}
@media(max-width:900px){
  .advice{flex-direction:column;gap:8px}
  .adviceStage{height:56%;flex:0 0 auto;border-radius:10px}
  .adviceSide{width:100%;flex:1;min-height:0}
}
</style></head><body>
<header class="topbar" id="topbar"><div class="bar">
<a class="btn site" href="https://bili-bili.icu" target="_blank" rel="noreferrer">
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/><path d="M9.5 20v-5.5h5V20"/></svg><span>网站主页</span></a>
<button type="button" class="bulb" id="bulb" aria-label="说明提示">
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/></svg></button>
<p class="credit" id="credit"><a class="mlink" href="/moniqi" target="_blank" rel="noopener noreferrer">moniqi</a><span> 页面收录了另一位合作者的全部模拟器，全面又稳定。偶尔遇到有意思的活动，B瓜会在这里模拟，特点是：真，和官方一模一样；快，活动前一天就会放出。但不全面，也不长期保留</span></p>
<div class="seg" id="tabs">
<button type="button" data-tab="play" aria-selected="true">糖果奇灯</button>
<button type="button" data-tab="advice" aria-selected="false">游戏攻略</button>
</div>
<div class="actions">
<button type="button" class="btn ghost" id="anchorBtn">更改直播间</button>
<span class="total" id="totalClicks" title="页面总点击次数">
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>
<span class="num" id="clickNum" data-n="${initialClicks}">${initialClicks}</span></span>
</div>
</div></header>
<main>
<section class="view" id="viewPlay">
  <div class="stage"><iframe id="playFrame" title="糖果奇灯"></iframe></div>
</section>
<section class="view" id="viewAdvice" hidden>
  <div class="advice">
    <div class="adviceStage"><iframe id="advFrame" title="游戏攻略"></iframe></div>
    <aside class="adviceSide">
      <div class="card" id="advResult"></div>
      <div class="card theory" id="advTheory"></div>
    </aside>
  </div>
</section>
</main>
<div class="credit-backdrop gone" id="creditBackdrop"></div>
<div class="credit-modal gone" id="creditModal">
<div class="cline"><a class="mlink" href="/moniqi" target="_blank" rel="noopener noreferrer">moniqi</a><span> 页面收录了另一位合作者的全部模拟器，全面又稳定。</span></div>
<div class="cline"><span>偶尔遇到有意思的活动，B瓜会在这里模拟，特点是：像，和官方一模一样；快，活动前一天就会放出。但不全面，也不长期保留</span></div>
</div>
<script type="application/json" id="moniCfg">${cfg}</script>
<script>
(function(){
  var CFG = JSON.parse(document.getElementById('moniCfg').textContent);
  var LEVELS = CFG.levels, EXPECT = CFG.expect, RATE = CFG.rate, MAX = CFG.maxLevel;
  var $ = function(id){ return document.getElementById(id); };
  function fmt(n, d){ return Number(n).toFixed(d); }
  function comma(n){ return String(Math.round(Number(n)||0)); }
  function levelOf(lv){ return LEVELS[Math.min(Math.max(lv,1),MAX)-1]; }

  var adviceState = null;
  var advLoaded = false;

  /* 理论精确解：给定未亮格集合，在每条相邻边以 RATE 概率连通的随机图下，
     期望连通分量数 = 期望还需点击次数。用轮廓线连通性状态压缩 DP 直接求出精确值，
     无随机性、无模拟误差，同一布局永远得到相同结果；结果按布局缓存。 */
  var compCache = Object.create(null);
  function exactExpect(pairs){
    if (!pairs.length) return 0;
    var minR = Infinity, minC = Infinity, maxR = -Infinity, maxC = -Infinity, i;
    for (i = 0; i < pairs.length; i++) {
      if (pairs[i][0] < minR) minR = pairs[i][0];
      if (pairs[i][0] > maxR) maxR = pairs[i][0];
      if (pairs[i][1] < minC) minC = pairs[i][1];
      if (pairs[i][1] > maxC) maxC = pairs[i][1];
    }
    var rows = maxR - minR + 1, cols = maxC - minC + 1;
    var inSet = {};
    for (i = 0; i < pairs.length; i++) inSet[(pairs[i][0] - minR) + ':' + (pairs[i][1] - minC)] = 1;
    var cacheKey = Object.keys(inSet).sort().join(',');
    if (compCache[cacheKey] !== undefined) return compCache[cacheKey];
    function canon(labels){
      var map = {}, next = 0, out = [];
      for (var q = 0; q < labels.length; q++) {
        var l = labels[q];
        if (!l) { out.push(0); continue; }
        if (!map[l]) map[l] = ++next;
        out.push(map[l]);
      }
      return out.join(',');
    }
    /* 处理完 (r,c) 后仍可能连向未处理格子的轮廓顶点：本行 0..c 与上一行 c..cols-1 */
    function cutAfter(r, c){
      var out = [], j;
      for (j = 0; j <= c; j++) out.push([r, j]);
      if (r > 0) for (j = c; j < cols; j++) out.push([r - 1, j]);
      return out;
    }
    var cut = [], states = { '': { p: 1, e: 0 } }, j;
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var newCut = cutAfter(r, c);
        var oldKeys = [], oldIdx = {}, newKeys = [], newIdx = {};
        for (j = 0; j < cut.length; j++) { oldKeys.push(cut[j][0] + ':' + cut[j][1]); oldIdx[oldKeys[j]] = j; }
        for (j = 0; j < newCut.length; j++) { newKeys.push(newCut[j][0] + ':' + newCut[j][1]); newIdx[newKeys[j]] = j; }
        var vKey = r + ':' + c;
        var inGraph = !!inSet[vKey];
        var nb = [];
        var nbs = [[r, c - 1], [r - 1, c - 1], [r - 1, c], [r - 1, c + 1]];
        for (j = 0; j < nbs.length; j++) {
          var nk = nbs[j][0] + ':' + nbs[j][1];
          if (oldIdx[nk] !== undefined && inSet[nk]) nb.push(oldIdx[nk]);
        }
        var nextStates = {};
        var stateKeys = Object.keys(states);
        for (var si = 0; si < stateKeys.length; si++) {
          var sk = stateKeys[si], st = states[sk];
          var base = sk ? sk.split(',').map(Number) : [];
          var maskCount = inGraph ? (1 << nb.length) : 1;
          for (var mask = 0; mask < maskCount; mask++) {
            var prob = 1, labels = base.slice(), newLabel = 0, b;
            if (inGraph) {
              newLabel = 1;
              for (b = 0; b < labels.length; b++) if (labels[b] >= newLabel) newLabel = labels[b] + 1;
              for (b = 0; b < nb.length; b++) {
                var present = (mask >> b) & 1;
                prob *= present ? RATE : (1 - RATE);
                if (present) {
                  var nl = labels[nb[b]];
                  if (nl && nl !== newLabel) {
                    var from = newLabel, to = nl;
                    for (var li = 0; li < labels.length; li++) if (labels[li] === from) labels[li] = to;
                    newLabel = to;
                  }
                }
              }
            }
            labels.push(newLabel); /* 新格子位于扩展数组末尾 */
            var extKeys = oldKeys.concat([vKey]);
            var keepArr = new Array(newCut.length), kept = {};
            for (j = 0; j < newKeys.length; j++) {
              var ei = extKeys.indexOf(newKeys[j]);
              var l = ei >= 0 ? labels[ei] : 0;
              keepArr[j] = l;
              if (l) kept[l] = 1;
            }
            /* 离开轮廓且其连通分量已无其他轮廓顶点的，记为一个已闭合分量 */
            var forgot = {}, closed = 0;
            for (j = 0; j < extKeys.length; j++) {
              if (newIdx[extKeys[j]] === undefined) {
                var fl = labels[j];
                if (fl && !kept[fl] && !forgot[fl]) { forgot[fl] = 1; closed++; }
              }
            }
            var nk2 = canon(keepArr);
            var ns = nextStates[nk2];
            if (!ns) ns = nextStates[nk2] = { p: 0, e: 0 };
            ns.p += st.p * prob;
            ns.e += st.e * prob + st.p * prob * closed;
          }
        }
        states = nextStates;
        cut = newCut;
      }
    }
    var total = 0;
    var finalKeys = Object.keys(states);
    for (var fi = 0; fi < finalKeys.length; fi++) {
      var fst = states[finalKeys[fi]];
      var flabels = finalKeys[fi] ? finalKeys[fi].split(',').map(Number) : [];
      var seenF = {}, closedF = 0;
      for (j = 0; j < flabels.length; j++) if (flabels[j] && !seenF[flabels[j]]) { seenF[flabels[j]] = 1; closedF++; }
      total += fst.e + fst.p * closedF;
    }
    compCache[cacheKey] = total;
    return total;
  }

  function unlitPairs(lv, lit){
    var L = levelOf(lv), m = {}, out = [];
    for (var i = 0; i < lit.length; i++) m[lit[i][0] + ':' + lit[i][1]] = 1;
    for (var r = 1; r <= L.rows; r++) {
      for (var c = 1; c <= L.cols; c++) if (!m[r + ':' + c]) out.push([r, c]);
    }
    return out;
  }

  /* 最优点击位置：未亮邻居最多的格子（能点亮/验证最大连通块） */
  function bestClickCell(unlit){
    var set = {}, i;
    for (i = 0; i < unlit.length; i++) set[unlit[i][0] + ':' + unlit[i][1]] = 1;
    var best = null, bestDeg = -1;
    for (i = 0; i < unlit.length; i++) {
      var r = unlit[i][0], c = unlit[i][1], deg = 0;
      for (var dr = -1; dr <= 1; dr++) {
        for (var dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          if (set[(r + dr) + ':' + (c + dc)]) deg++;
        }
      }
      if (deg > bestDeg) { bestDeg = deg; best = [r, c]; }
    }
    return best ? { row: best[0], col: best[1], deg: bestDeg } : null;
  }

  function levelButtons(lv){
    var html = '<span class="lvbtns">';
    for (var i = 1; i <= MAX; i++) html += '<button type="button" data-lv="' + i + '"' + (i === lv ? ' class="on"' : '') + '>' + i + '</button>';
    return html + '</span>';
  }

  function waitHintText(){
    var narrow = window.matchMedia && window.matchMedia('(max-width:900px)').matches;
    return '等待点击' + (narrow ? '上方' : '左侧') + '的格子...';
  }

  /* 通知建议 iframe 给目标格子加呼吸边框 */
  function postAdviceTarget(best){
    var adv = $('advFrame');
    if (!adv || !adv.getAttribute('src')) return;
    postToFrame(adv, { type: 'advice-target', row: best ? best.row : 0, col: best ? best.col : 0 });
  }

  /* 局面盈亏计算：
     继续 vs 结算只看「预计还需花费」与「本关奖励提升」的差（继续下去的盈亏），
     与已投入的沉没成本无关；期望点击次数由理论精确解给出。 */
  function renderAdvice(){
    var head = '<h3>局面盈亏计算</h3>' +
      '<p class="desc">根据你真实合成游戏中的布局，一个一个点亮灯的位置，点成你真实游戏的布局，就会给出下一步的建议。建议不考虑沉没成本，只关注之后的盈亏。</p>';
    if (!adviceState) {
      $('advResult').innerHTML = head +
        '<div class="kv"><span>当前关卡</span><b>' + levelButtons(1) + '</b></div>' +
        '<p class="hint">在左侧灯盘上点出真实页面当前的亮灯布局：点击点亮，再次点击熄灭，周围的灯不受影响。</p>';
      postAdviceTarget(null);
      return;
    }
    var lv = Math.min(Math.max(Number(adviceState.level) || 1, 1), MAX);
    var L = levelOf(lv);
    var lit = adviceState.lit || [];
    if (!lit.length) {
      $('advResult').innerHTML = head +
        '<div class="kv"><span>第 ' + lv + ' 关 · ' + L.name + '</span><b>' + levelButtons(lv) + '</b></div>' +
        '<p class="wait">' + waitHintText() + '</p>';
      postAdviceTarget(null);
      return;
    }
    var unlit = unlitPairs(lv, lit);
    var remEst = exactExpect(unlit);
    var price = L.price, value = L.reward.value;
    var remainCost = Math.round(remEst * price);
    var prevValue = lv >= 2 ? levelOf(lv - 1).reward.value : 0;
    var rewardGain = value - prevValue;
    var pnl = rewardGain - remainCost;
    var best = bestClickCell(unlit);
    var pnlCls = pnl > 0 ? 'pos' : (pnl < 0 ? 'neg' : '');
    var pnlTxt = (pnl > 0 ? '+' : (pnl < 0 ? '-' : '')) + comma(Math.abs(pnl)) + ' 电池';
    var posTip = best ? '最优点击位置之一：第 ' + best.row + ' 行第 ' + best.col + ' 列。' : '';
    var verdict, cls, posLine = '';
    if (lv >= 2) {
      if (pnl >= 0) {
        cls = 'good';
        verdict = '建议继续：继续下去的期望盈亏为 ' + pnlTxt + '。';
        posLine = posTip;
      } else {
        cls = 'warn';
        verdict = '建议结算：继续下去的期望盈亏为 ' + pnlTxt + '。';
        posLine = posTip ? '若仍要继续，' + posTip : '';
      }
    } else {
      if (pnl >= 0) {
        cls = 'good';
        verdict = '建议继续：继续下去的期望盈亏为 ' + pnlTxt + '（第 1 关无法提前结算）。';
        posLine = posTip;
      } else {
        cls = 'warn';
        verdict = '第 1 关无法提前结算：继续下去的期望盈亏为 ' + pnlTxt + '。';
        posLine = posTip ? '若继续，' + posTip : '';
      }
    }
    $('advResult').innerHTML = head +
      '<div class="kv"><span>第 ' + lv + ' 关 · ' + L.name + '</span><b>' + levelButtons(lv) + '</b></div>' +
      '<div class="kv"><span>本关奖励提升</span><b>' + comma(rewardGain) + ' 电池</b></div>' +
      '<div class="kv"><span>预计还需花费</span><b>' + comma(remainCost) + ' 电池</b></div>' +
      '<div class="kv"><span>继续下去的盈亏</span><b class="' + pnlCls + '">' + pnlTxt + '</b></div>' +
      '<div class="verdict ' + cls + '">' + verdict + (posLine ? '<div class="postip">' + posLine + '</div>' : '') + '</div>';
    postAdviceTarget(best);
  }

  function renderTheory(){
    $('advTheory').innerHTML = '<h3>游戏的几点结论和提醒</h3>' +
      '<p>1 经过计算，每一关的平均成本和礼物价值都是<em>持平的</em>，其实点燃率和每一次点灯的花费，有零有整的数值，就是根据持平的前提来计算设定的，所以没有必要考虑哪一关最赚/亏，全凭运气，实际上B站的每一期活动都是这样。</p>' +
      '<p>2 每一关的每一次点灯，<em>位置对盈亏没有影响</em>。也就是，平均来说，先点中心的，还是先点角落的，没有区别。前提是你确定要把这一关玩完，也就是全部点亮。那就完全看心情，乱点就可以了。这个结论比较反直觉，大家可以讨论和验证。</p>' +
      '<p>3 如果你会考虑局势优劣，<em>中途决定是否及时止损退出</em>，那么先点哪里就有区别了。先点未亮邻居最多的，直白点就是先点中心，它虽然不会让你在这一关更赚，但是可以用来评估是否提前退出这一关。</p>' +
      '<p>4 仅供娱乐，have fun...</p>';
  }

  /* 父页面与 iframe 通信 */
  function postToFrame(frame, msg){
    try { if (frame && frame.contentWindow) frame.contentWindow.postMessage(Object.assign({ __moniParent: 1 }, msg), '*'); } catch (e) {}
  }
  window.addEventListener('message', function(ev){
    var d = ev.data || {};
    if (!d.__moni) return;
    if (d.type === 'anchor' && d.uid) {
      // 一个 iframe 改了主播：同步给另一个 iframe（各自 applyAnchor，避免来回广播）
      var anchor = { uid: d.uid, name: d.name, face: d.face };
      ['playFrame', 'advFrame'].forEach(function(id){
        var f = $(id);
        if (!f || !f.contentWindow || f.contentWindow === ev.source) return;
        postToFrame(f, { type: 'set-anchor', anchor: anchor });
      });
      return;
    }
    var adv = $('advFrame');
    if (d.type === 'ready' && adv && ev.source === adv.contentWindow) {
      postToFrame(adv, { type: 'advice-sync' });
      return;
    }
    if (d.type === 'state' && adv && ev.source === adv.contentWindow) {
      adviceState = d;
      renderAdvice();
    }
  });

  $('anchorBtn').addEventListener('click', function(){
    var frame = document.body.getAttribute('data-tab') === 'advice' ? $('advFrame') : $('playFrame');
    postToFrame(frame, { type: 'open-anchor' });
  });

  // 建议模式面板里点关卡按钮 → 通知建议 iframe 切换关卡并清空输入盘
  $('advResult').addEventListener('click', function(ev){
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-lv]') : null;
    if (!b) return;
    postToFrame($('advFrame'), { type: 'set-level', level: Number(b.getAttribute('data-lv')) });
  });

  /* 官方页面把 URL 的 uid 参数作为 currentSelectAnchorId 的初始值；
     不传的话首屏会在锚点状态就绪前请求一次，弹出「未获取到收礼主播」。 */
  function getAnchorUid(){
    try {
      var a = JSON.parse(localStorage.getItem('moni-anchor') || 'null');
      if (a && a.uid) return String(a.uid);
    } catch (e) {}
    return CFG.defaultAnchorUid;
  }
  function frameSrc(mode){
    return '/moni/official/index.html?app_name=bls_winter_2026&show_refresh=1&room_id=1844040969&uid=' +
      encodeURIComponent(getAnchorUid()) + '&moni_mode=' + mode + '#/play';
  }
  $('playFrame').src = frameSrc('play');

  function ensureAdviceFrame(){
    if (advLoaded) return;
    var f = $('advFrame');
    if (f && !f.getAttribute('src')) {
      f.src = frameSrc('advice');
      advLoaded = true;
    }
  }

  function setTab(tab){
    var play = tab !== 'advice';
    $('viewPlay').hidden = !play;
    $('viewAdvice').hidden = play;
    if (!play) ensureAdviceFrame();
    var btns = $('tabs').querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-selected', btns[i].getAttribute('data-tab') === tab ? 'true' : 'false');
    }
    document.body.setAttribute('data-tab', tab);
  }
  var tabBtns = $('tabs').querySelectorAll('button');
  for (var i = 0; i < tabBtns.length; i++) {
    (function(b){ b.addEventListener('click', function(){ setTab(b.getAttribute('data-tab')); }); })(tabBtns[i]);
  }

  // 让 iframe 高度跟随官方面板内容，避免底部余额/按钮被裁切
  function syncFrameHeight(){
    try {
      var f = $('playFrame');
      var d = f && f.contentDocument;
      if (!d || !d.body) return;
      var h = Math.min(Math.max(d.body.scrollHeight, 600), 1400);
      if (f.__moniH !== h) { f.__moniH = h; f.style.height = h + 'px'; }
    } catch (e) {}
  }
  setInterval(syncFrameHeight, 1500);

  /* 页面总点击次数：打开页面记 1 次，返回后更新横幅最右侧数字 */
  try {
    fetch('/api/moni/clicks', { method: 'POST', keepalive: true })
      .then(function(r){ return r.json(); })
      .then(function(j){
        var n = $('clickNum');
        if (j && j.code === 0 && j.data && n && typeof j.data.count === 'number') {
          n.setAttribute('data-n', String(j.data.count));
          n.textContent = String(j.data.count);
        }
      })
      .catch(function(){});
  } catch (e) {}

  /* 窄屏提示：首次打开居中显示 10 秒，随后沿弧线收进横幅左侧灯泡；点灯泡可再次弹出 */
  var bulb = $('bulb'), creditModal = $('creditModal'), creditBackdrop = $('creditBackdrop'), creditTimer = null, creditHideTimer = null;
  function hideCredit(){
    if (!creditModal) return;
    if (creditTimer) { clearTimeout(creditTimer); creditTimer = null; }
    var m = creditModal.getBoundingClientRect();
    if (bulb && m.width) {
      var b = bulb.getBoundingClientRect();
      creditModal.style.setProperty('--fx', (b.left + b.width / 2 - (m.left + m.width / 2)) + 'px');
      creditModal.style.setProperty('--fy', (b.top + b.height / 2 - (m.top + m.height / 2)) + 'px');
    }
    creditModal.classList.add('flying');
    if (creditBackdrop) { creditBackdrop.style.opacity = '0'; creditBackdrop.style.pointerEvents = 'none'; }
    if (creditHideTimer) clearTimeout(creditHideTimer);
    creditHideTimer = setTimeout(function(){
      creditModal.classList.add('gone');
      creditModal.classList.remove('flying');
      creditModal.style.removeProperty('--fx');
      creditModal.style.removeProperty('--fy');
      if (creditBackdrop) { creditBackdrop.classList.add('gone'); creditBackdrop.style.opacity = ''; creditBackdrop.style.pointerEvents = ''; }
    }, 560);
    if (bulb) { setTimeout(function(){ bulb.classList.remove('blink'); void bulb.offsetWidth; bulb.classList.add('blink'); }, 440); }
  }
  function showCredit(){
    if (!creditModal) return;
    if (creditHideTimer) { clearTimeout(creditHideTimer); creditHideTimer = null; }
    creditModal.classList.remove('gone');
    creditModal.classList.remove('flying');
    creditModal.style.removeProperty('--fx');
    creditModal.style.removeProperty('--fy');
    if (creditBackdrop) { creditBackdrop.classList.remove('gone'); creditBackdrop.style.opacity = ''; creditBackdrop.style.pointerEvents = ''; }
    if (creditTimer) clearTimeout(creditTimer);
    creditTimer = setTimeout(hideCredit, 10000);
  }
  if (bulb) bulb.addEventListener('click', function(){ showCredit(); });
  if (creditBackdrop) creditBackdrop.addEventListener('click', function(){ hideCredit(); });
  var creditSeen = false;
  try { creditSeen = localStorage.getItem('moni-credit-seen') === '1'; } catch (e) {}
  if (!creditSeen && window.matchMedia && window.matchMedia('(max-width:640px)').matches) {
    try { localStorage.setItem('moni-credit-seen', '1'); } catch (e) {}
    setTimeout(showCredit, 300);
  }

  window.addEventListener('resize', function(){
    var w = document.querySelector('#advResult .wait');
    if (w) w.textContent = waitHintText();
  });

  renderAdvice();
  renderTheory();
})();
</script>
</body></html>`;
}

export async function GET() {
  const clicks = await readSimulatorClicks();
  return new NextResponse(render(clicks[CLICK_KEY] ?? 0), {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}
