/**
 * S4「糖果奇灯」(lantern / actId 111204 / ruleId 4344) 本地模拟器拦截层
 *
 * 用法：在活动页 console 粘贴执行（页面进入玩法后注入亦可）。
 * 作用：
 *   1. 红线 guard：任何非 GET 到 api.live.bilibili.com 的请求本地拒绝，不出网；
 *   2. 时间对齐：把 timeDiff 拨到玩法开放期内（12/21 12:00~12/31 24:00），
 *      并把 playState.currentPlay 切到第 4 期（lantern），组件随之挂载；
 *   3. fetch 拦截：LanternGameInfo / LightLantern / SettleLantern / LanternRecords、
 *      myWallet、GetTodayCostTotal、nav 全部本地合成响应；
 *   4. 电池钱包：默认 100 万，按当前关 price_gold 逐次点灯扣费；余额不足提示「刷新页面重新开始」（刷新重置全部状态）。
 *
 * 契约来源（组件源码 + 规则文档，非猜测）：
 *   - 接口模块 95638：LanternGameInfo(GET) / LightLantern(POST) / SettleLantern(POST) /
 *     LanternRecords(GET)，status: 0=正常 1=预期失败 2=下单失败 3=余额不足(码 1300012)；
 *   - 常量模块 46338：网格 bL=[[3,3],[4,3],[4,4],[5,4],[5,5]]（[列, 行]）、
 *     消费限额 5e4、引燃概率 0.32、消费确认键 CONSUME_CONFIRM_BLS_WINTER_2026_S4、
 *     提醒键 CONSUMPTION_WARNING_日期_actId_uid；
 *   - 关卡价格/奖励取自 LanternGameInfo 真实 GET（act 尚未开放也返回完整配置）。
 *
 * 规则（GetDocContent id=4344）：
 *   1~5 关，每关点亮全部灯盏过关；付费后点任意一盏熄灭的灯，选中必亮；
 *   选中灯周围 8 盏各有 32% 概率被引燃，被引燃的继续按同样概率链式引燃；
 *   至少通过第 1 关才能主动退出结算，通过第 5 关自动结算。
 */
(function () {
  // ===== 最早期：把 s1.hdslb.com 的静态资源改写到同源 /moni/bfs/ =====
  // 官方页面在 iframe 中直接请求第三方 CDN 会被拦截（尤其 remoteEntry.js），
  // 因此这里在应用脚本运行前接管 script/link/img 的地址赋值，统一走同源反代。
  // 本地资源文件名不带 CDN 的 @0e_80q.avif 处理后缀，这里统一去掉
  function moniRewriteCdn(u) {
    if (typeof u !== 'string' || !u) return u;
    var rules = [
      ['https://s1.hdslb.com/bfs/', '/moni/bfs/'],
      ['//s1.hdslb.com/bfs/', '/moni/bfs/'],
      ['https://i0.hdslb.com/', '/moni/i0/'],
      ['//i0.hdslb.com/', '/moni/i0/'],
      ['https://i1.hdslb.com/', '/moni/i1/'],
      ['//i1.hdslb.com/', '/moni/i1/']
    ];
    for (var k = 0; k < rules.length; k++) {
      var from = rules[k][0], to = rules[k][1];
      var idx = u.indexOf(from);
      if (idx < 0) continue;
      if (idx === 0) return to + u.slice(from.length);
      if (u.charAt(idx - 1) === ':') return to + u.slice(idx + from.length);
    }
    return u;
  }
  try {
    var sd = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
    if (sd && sd.set) {
      Object.defineProperty(HTMLScriptElement.prototype, 'src', {
        configurable: true,
        enumerable: sd.enumerable,
        get: function () { return sd.get.call(this); },
        set: function (v) { sd.set.call(this, moniRewriteCdn(v)); }
      });
    }
  } catch (e) {}
  try {
    var hd = Object.getOwnPropertyDescriptor(HTMLLinkElement.prototype, 'href');
    if (hd && hd.set) {
      Object.defineProperty(HTMLLinkElement.prototype, 'href', {
        configurable: true,
        enumerable: hd.enumerable,
        get: function () { return hd.get.call(this); },
        set: function (v) { hd.set.call(this, moniRewriteCdn(v)); }
      });
    }
  } catch (e) {}
  try {
    var id = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    if (id && id.set) {
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        configurable: true,
        enumerable: id.enumerable,
        get: function () { return id.get.call(this); },
        set: function (v) { id.set.call(this, moniRewriteCdn(v)); }
      });
    }
  } catch (e) {}
  // srcset 里的地址是相对路径，副本域名下会 404；统一禁用 srcset，只用已改写的 src
  try {
    var ss = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'srcset');
    if (ss && ss.set) {
      Object.defineProperty(HTMLImageElement.prototype, 'srcset', {
        configurable: true,
        enumerable: ss.enumerable,
        get: function () { return ss.get.call(this); },
        set: function () { ss.set.call(this, ''); }
      });
    }
  } catch (e) {}
  // 内联 style 的 background-image（Vue 动态绑定）同样改写为本地/同源地址。
  // 注意：Chrome 中 style.backgroundImage 等 camelCase 属性是每个 style 对象上的自有属性，
  // CSSStyleDeclaration.prototype 上没有它们，改原型拦不到 `el.style.backgroundImage = ...`。
  // 这里劫持 HTMLElement.prototype.style 的 getter：首次拿到 style 对象时为其定义带改写的访问器，
  // 保证赋值当场改写（官方切换结算按钮状态直接赋 CDN 地址，改晚了会先请求 CDN，期间按钮空白）。
  try {
    var styleObjPatched = new WeakSet();
    var cssUrlProps = ['backgroundImage', 'background', 'borderImage', 'borderImageSource', 'maskImage', 'listStyleImage'];
    function patchStyleObj(st) {
      if (!st || styleObjPatched.has(st)) return st;
      styleObjPatched.add(st);
      cssUrlProps.forEach(function (prop) {
        try {
          var kebab = prop.replace(/[A-Z]/g, function (m) { return '-' + m.toLowerCase(); });
          Object.defineProperty(st, prop, {
            configurable: true,
            enumerable: true,
            get: function () { return st.getPropertyValue(kebab); },
            set: function (v) {
              if (v === null || v === undefined) v = '';
              st.setProperty(kebab, rewriteCssText(String(v)), '');
            }
          });
        } catch (e) {}
      });
      return st;
    }
    var styleDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'style');
    if (styleDesc && styleDesc.get) {
      Object.defineProperty(HTMLElement.prototype, 'style', {
        configurable: true,
        enumerable: styleDesc.enumerable,
        get: function () { return patchStyleObj(styleDesc.get.call(this)); },
        set: styleDesc.set
      });
    }
  } catch (e) {}
  try {
    var setProp = CSSStyleDeclaration.prototype.setProperty;
    CSSStyleDeclaration.prototype.setProperty = function (name, value, priority) {
      var n = String(name);
      if (/^background(-image)?$/i.test(n) || /^border-image(-source)?$/i.test(n)) value = rewriteCssText(value);
      return setProp.call(this, name, value, priority);
    };
  } catch (e) {}
  try {
    var origSetAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
      var n = String(name).toLowerCase();
      if (this && /^(SCRIPT|LINK|IMG)$/.test(this.tagName)) {
        if (n === 'src') value = moniRewriteCdn(value);
        if (n === 'srcset') return undefined; // 禁用 srcset，避免相对路径 404
      }
      return origSetAttribute.call(this, name, value);
    };
  } catch (e) {}
  window.__MONI_REWRITE_CDN__ = moniRewriteCdn;
  // Chrome 中 style.backgroundImage 等 camelCase 属性是 style 对象上的自有属性，
  // 不在 CSSStyleDeclaration.prototype 上，前面的属性劫持拦不住 Vue 的 el.style.xxx = ...
  // 官方切换结算按钮状态时直接赋 backgroundImage=CDN 地址，未及时改写到同源时会先发
  // CDN 请求（失败/超时期间按钮空白），再等定时器兜底改写，表现为「先完全隐藏再出现」。
  // 用 MutationObserver 在微任务阶段（渲染前）同步改写 style 属性，避免发出 CDN 请求。
  try {
    var moStyle = new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var t = muts[i].target;
        if (!t || t.nodeType !== 1 || !t.getAttribute) continue;
        var s = t.getAttribute('style');
        if (!s || s.indexOf('hdslb.com') < 0) continue;
        var ns = rewriteCssText(s);
        if (ns !== s) t.setAttribute('style', ns);
      }
    });
    moStyle.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['style'] });
  } catch (e) {}

  // 结算按钮两张状态图（btn_sett / btn_sett_disabled，来自 chunk 3599 模块 19576/83685）：
  // 官方在切换 canSettle 时直接换 backgroundImage，若此时图还没加载就会出现
  // 「先完全隐藏再显示」的空档；启动时预加载并保留引用+解码，否则 Image 对象被回收后
  // 切换时仍会重新走一次磁盘缓存加载（约 30~50ms），表现为按钮先消失再出现。
  try {
    window.__MONI_PRELOAD_IMGS__ = [
      '//i1.hdslb.com/bfs/live-activity/nuwa/bls_winter_2026/static/img/btn_sett.9701bbe3.png',
      '//i1.hdslb.com/bfs/live-activity/nuwa/bls_winter_2026/static/img/btn_sett_disabled.931b92a9.png'
    ].map(function (u) {
      var im = new Image();
      im.src = moniRewriteCdn(u);
      if (im.decode) im.decode().catch(function () {});
      return im;
    });
  } catch (e) {}
  // 采集页面错误，便于排查加载问题（不改变页面行为）
  window.__MONI_ERRORS__ = [];
  try {
    window.addEventListener('error', function (e) {
      try { window.__MONI_ERRORS__.push('err:' + String((e && (e.message || (e.error && e.error.message))) || '')); } catch (x) {}
    }, true);
    window.addEventListener('unhandledrejection', function (e) {
      try { window.__MONI_ERRORS__.push('rej:' + String((e && e.reason && (e.reason.message || e.reason)) || '')); } catch (x) {}
    });
  } catch (e) {}

  try {
    if (window.__S4_MOCK__ && window.__S4_MOCK__.installed) {
      return JSON.stringify({ already: true });
    }
    var UID = 987654321;
    var ACT_ID = 111204;              // PACK_PLAY_S4
    var LEVEL_COUNT = 5;
    var IGNITE_RATE = 0.32;           // 规则：每次引燃 32%
    var log = [];
    // 电池钱包：组件余额显示 = kK(gold) = trunc(gold * 0.01)
    // ===== /moni 集成：运行模式（play=模拟游戏 / advice=游戏建议）与父页面通信 =====
    var MONI_MODE = (function () {
      try { return new URLSearchParams(location.search).get('moni_mode') || 'play'; } catch (e) { return 'play'; }
    })();
    var clickCount = 0;
    function moniPost(type, payload) {
      try {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage(Object.assign({ __moni: 1, type: type, mode: MONI_MODE }, payload || {}), '*');
        }
      } catch (e) {}
    }

    var gold = 100000000;             // 100 万电池

    // 网格 [列, 行]，与常量模块 bL 一致
    var GRID = { 1: [3, 3], 2: [4, 3], 3: [4, 4], 4: [5, 4], 5: [5, 5] };
    // 关卡配置：price_gold / reward 取自 LanternGameInfo 真实响应
    var IMG = 'https://i0.hdslb.com/bfs/live/3c9b939e031942eae8296ee45d6ab976d4c688d9.png';
    var LEVELS = [
      { level: 1, name: '糖果林地', desc: '', price_gold: 10600, reward: { name: '糖霜铃铛', image: 'https://i0.hdslb.com/bfs/live/3c9b939e031942eae8296ee45d6ab976d4c688d9.png', reward_price_gold: 35000 } },
      { level: 2, name: '礼盒集市', desc: '', price_gold: 16700, reward: { name: '姜饼小人', image: 'https://i0.hdslb.com/bfs/live/714fb7cf03c8a25f1bc3341afba93d7d248949f4.png', reward_price_gold: 100000 } },
      { level: 3, name: '姜饼村落', desc: '', price_gold: 44800, reward: { name: '蜜饯纸鸢', image: 'https://i0.hdslb.com/bfs/live/7e2c1cf28134afcd14aacc2b386386a10e9b905b.png', reward_price_gold: 300000 } },
      { level: 4, name: '木马乐园', desc: '', price_gold: 139000, reward: { name: '琥珀怀表', image: 'https://i0.hdslb.com/bfs/live/4575e263854e50135bf14ee83cd59168916c02a1.png', reward_price_gold: 1000000 } },
      { level: 5, name: '水晶雪国', desc: '', price_gold: 354400, reward: { name: '甜梦成真', image: 'https://i0.hdslb.com/bfs/live/ef497888569c21e4bf5f56432a5939530ac69e18.png', reward_price_gold: 3000000 } }
    ];
    var START_TIME = 1797825600;      // 2026-12-21 12:00 (CST)
    var END_TIME = 1798732799;        // 2026-12-31 23:59:59 (CST)
    var FAKE_NOW = 1798171200;        // 2026-12-25 12:00 (CST)：玩法开放期内

    // 规则说明文档（GetDocContent id=4344）：直接嵌入官方接口真实返回的 HTML，原样展示，
    // 仅把其中的图片域名改写到同源代理（/moni/i0/）；不要本地改写文案。
    var REAL_DOCS_HTML = {"4275":"<div style=\"font-size:12px;color:#ffffff;line-height:1.7;word-break:break-word;text-align:left;padding:12px 12px;box-sizing:border-box\"><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">抽奖开放时间：11月30日12:00~12月31日24:00；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">抽奖概率：</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/c004d5d2a5084bfef7300fa32ca3fc9b271fcfe2.png\" alt=\"表格1\" style=\"width:248px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">奖励说明：<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">奖励包含闪耀值、星光、奖励金、实物奖励等；<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">星光和奖励金将在14个工作日内到账；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">主播福利发放的闪耀值奖励，将实时添加至正在统计的闪耀值榜单</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">主播获得实物奖励后，请在14天内前往【我的】-【直播中心】-【获奖记录】中填写收货信息；收货地址仅限于中国大陆地区，收货信息填写后将不支持修改；用户未及时填写收货信息或信息不正确导致的奖品无法发放，视为用户放弃奖励；<u style=\"text-decoration:underline\">若因不可抗力无法采购到指定实物奖励，将采购类型价值相近的实物奖励进行替换</u>；实体奖励将在活动结束后90个工作日内发放；</li></ul></li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">抽奖奖励存在库存限制<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">库存每日0点重置；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">每种类型的奖励存在平台库存和主播个人库存的限制；<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">若获奖时触发任一库存限制，则主播只能获得保底奖励“闪耀值×20”；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">具体库存信息见活动页-主播抽奖-奖励库存页</li></ul></li></ul></li></ul></li></ul></div>","4294":"<div style=\"font-size: 12px; color: #ffffff; line-height: 1.7; word-break: break-word; text-align: left;\">\n<ul style=\"margin: .5em 0; padding-left: 1.6em; list-style-type: disc; list-style-position: outside;\">\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: disc;\">玩法时间：11月30日12:00~12月31日24:00</li>\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: disc;\">玩法\n<ul style=\"margin: .5em 0; padding-left: 1.6em; list-style-type: circle; list-style-position: outside;\">\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: circle;\">活动期间，每周一中午12点，更新神秘商店货架</li>\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: circle;\">神秘商店每期提供4个礼物使用权</li>\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: circle;\">神秘商店的礼物，在送出时可获得额外的闪耀值以及PK分</li>\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: circle;\">每个礼物使用权，每位用户可购买5次，单次有效期7日，多次购买有效期追加</li>\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: circle;\">购买礼物使用权的消费，主播不获得分成和收益，平台内其他榜单和数值不加分，包括但不限于亲密度、高能榜、原力值、活动榜单等</li>\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: circle;\">用户送出神秘商店的礼物时，主播正常获得礼物分成以及平台内的其他榜单加分</li>\n</ul>\n</li>\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: disc;\">商品明细详见活动页</li>\n</ul>\n<p style=\"margin: .5em 0;\">&nbsp;</p>\n</div>","4295":"<div style=\"font-size: 12px; color: #ffffff; line-height: 1.7; word-break: break-word; text-align: left;\">\n<ul style=\"margin: .5em 0; padding-left: 1.6em; list-style-type: disc; list-style-position: outside;\">\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: disc;\">玩法开放时间：11月30日12:00~12月31日24:00；</li>\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: disc;\">用户参与用户玩法或赠送盲盒即可解锁对应成就：</li>\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: disc;\">成就解锁时，可获得对应用户装扮及成就点奖励：\n<ul style=\"margin: .5em 0; padding-left: 1.6em; list-style-type: circle; list-style-position: outside;\">\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: circle;\">仅部分成就存在用户装扮奖励；</li>\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: circle;\">用户装扮需要在活动页-点击已解锁成就-明细弹窗中主动领取；</li>\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: circle;\">若对应玩法下线时，用户仍未主动领取，平台将自动发放未被领取的装扮奖励；</li>\n</ul>\n</li>\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: disc;\">部分成就可以反复解锁：\n<ul style=\"margin: .5em 0; padding-left: 1.6em; list-style-type: circle; list-style-position: outside;\">\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: circle;\">每次解锁均可以获得成就点；</li>\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: circle;\">仅第一次解锁时可获得用户装扮奖励；</li>\n</ul>\n</li>\n<li style=\"margin: .25em 0; list-style-position: outside; list-style-type: disc;\">成就明细详见活动页</li>\n</ul>\n</div>","4296":"<div style=\"font-size:12px;color:#ffffff;line-height:1.7;word-break:break-word;text-align:left\"><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">玩法开放时间：11月30日12:00~12月31日24:00；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">战力值<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">用户赠送有价值礼物即可获得战力值，1电池=1战力值</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">纳入统计的礼物包括：礼物栏礼物、金瓜子包裹、醒目留言、开通/续费大航海，盲盒按爆出折算</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">战力值数据在活动期间持续累计；</li></ul></li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">战力值奖励：用户战力值达到门槛，即可获得对应的装扮</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/d20d5747908c769234653660098596639b6e3871.png\" alt=\"表格1\" style=\"width:392px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">战力值排名奖励：全站用户战力值榜单，Top5可获得奖励</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/f6376ec502173d36bcd3a2f55330da80aaefa52b.png\" alt=\"表格2\" style=\"width:564px;max-width:100%;height:auto;display:block;\" /></p><p style=\"margin:.5em 0\">&nbsp;</p></div>","4329":"<div style=\"font-size:12px;color:#ffffff;line-height:1.7;word-break:break-word;text-align:left;padding:10px 10px;box-sizing:border-box\"><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动起止时间：2026年12月21日12:00~12月27日24:00</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">预热阶段(12月18日12:00~12月21日12:00)：公会主播点击直播间BLS活动挂件即可进入报名流程，并选择加入相应的心仪势力</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">晋级赛阶段(12月21日12:00~12月23日24:00):①主播首次开播/收礼自动报名活动；②公会主播默认报名公会赛道，非公会主播默认报名分区赛道</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动中心不支持手动报名</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">聊天室主持、团播团员以「个人」身份参与活动</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">聊天室房主、团播团长不参与本赛程</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">仅晋级赛结算前主播可主动退出，Day4 起不可退出</li></ul></div>","4330":"<div style=\"font-size:12px;color:#ffffff;line-height:1.7;word-break:break-word;text-align:left;padding:10px 10px;box-sizing:border-box\"><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动期间，用户赠礼可帮助主播获取闪耀值；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">1电池=1闪耀值，盲盒按实际爆出折算；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">纳入基础闪耀值统计的赠礼类型包括：礼物栏礼物、金瓜子包裹、醒目留言、开通/续费大航海；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">部分礼物有额外加分，详见下方表格，<u style=\"text-decoration:underline\">用户单日在单直播间投喂的前20个盛典门票可享受额外加分（主播每日获赠的盛典门票超过500个时，不享受额外加分）</u>；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">主播未开播/上麦/团播上场，赛程榜单不加闪耀值；</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/18c97d6f04bb476a11737397d47611dfc5984c28.png\" alt=\"表格1\" style=\"width:374px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">其它加分场景：<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">主播通过福利抽奖获得的闪耀值奖励，将实时添加至正在统计的闪耀值榜单（若获取闪耀值奖励时无闪耀值榜单或主播已被淘汰，则奖励失效）。</li></ul></li></ul></div>","4331":"<div style=\"font-size:12px;color:#ffffff;line-height:1.7;word-break:break-word;text-align:left;padding:10px 10px;box-sizing:border-box\"><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">赛段时间：12月21日12:00 ~ 12月23日24:00；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">各势力独立进行闪耀值榜单排名，截至 12月23日24:00 ：各势力 Top8 主播成为该势力「代表」，获得 Day4 组队资格</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">每个独立势力内的主播将根据闪耀值进行排名，截止23日24点根据主播所在势力的总闪耀值档位决定晋级名额与奖励</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/f5567a53f31b14302ca8b411c494c7260437a85a.png\" alt=\"表格1\" style=\"width:509px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">盲盒爆率升级：根据势力总闪耀值决定获得盲盒3倍爆率的名额</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">势力（赛道）划分：<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">公会势力：根据报名时所在的公会划分</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">公会势力划分依据：年终赛开始前30日(以11月30日为界)，营收大于200万的公会作为独立赛道；其余公会将根据营收情况，由多家公会对应1条赛道</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">分区势力：根据10月31日~11月29日（BLS年终赛开赛前30日）开播 / 上麦/上团所在分区划分</li></ul></li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/850bfeb9129e5ac847e18f30d2b19d60c60adbcc.png\" alt=\"表格2\" style=\"width:347px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">退赛：晋级赛结算前可退赛，晋级赛结算后不可退赛</li></ul></div>","4332":"<div style=\"font-size:12px;color:#ffffff;line-height:1.7;word-break:break-word;text-align:left;padding:10px 10px;box-sizing:border-box\"><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">赛段时间：12月24日00:00 ~ 12月24日24:00，其中 00:00-23:30 自由选队、23:30 -23:35系统自动匹配、23:35-24:00组队公示</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">组队范围：仅限同一势力内的 Top8 代表，禁止跨势力组队；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">每条势力分为 A 队 / B 队两支队伍，每队 4 人，23:30前代表可自由选择进队，截至 23:30 若候选区仍有人未选队，系统随机分配入队;</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">晋级的主播需登录自己的账号在自己直播间选择队伍，晋级的聊天主持与团员需用自己账号在活动页悬浮球选中自己才可以选择入队，客态无法选择入队；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">队伍锁定后，任何人不可退出或换队；后续赛段，每支队伍作为一个整体参与闪耀值的比拼与积分结算。</li></ul></div>","4333":"<div style=\"font-size:12px;color:#ffffff;line-height:1.7;word-break:break-word;text-align:left;padding:10px 10px;box-sizing:border-box\"><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">赛段时间：12月25日00:00 ~ 12月26日24:00；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">赛段安排：共 3 段：第 1 段 12月25日全天、第 2 段 12月26日00:00-20:00、第 3 段 12月26日20:00-24:00；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">统计口径：所有队伍按照队伍闪耀值榜同榜排名，不同排名对应不同积分，势力积分=队伍A+B积分之和，队伍排名与积分的对应关系见下表，65名及以后的队伍不得分；</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/9b90964991eba80ccc1cbb7551f340fb64587a6f.png\" alt=\"表格1\" style=\"width:319px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">换算链路：队伍名次 → 名次积分→ 势力积分 = A 队积分 + B 队积分；积分为每段独立清零重算，不跨段累计；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">公示节点：12月26日00:05 公示 64 强；12月26日20:05 公示 32 强；12月27日00:05 公示 16 强（32 队进入决赛）；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">奖励：每轮晋级发奖，奖励为奖励金、赛程盲盒爆率升级</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/f230e2bbe38bfa597cb99c45850314f3295c4778.png\" alt=\"表格2\" style=\"width:426px;max-width:100%;height:auto;display:block;\" /></p></div>","4334":"<div style=\"font-size:12px;color:#ffffff;line-height:1.7;word-break:break-word;text-align:left;padding:10px 10px;box-sizing:border-box\"><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">赛段时间：12月27日19:00:00 ~ 12月27日24:00；00:00-19:00 为空放期，不做统计、不对战，收礼不计入瑞士轮积分；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">赛制：32 队瑞士轮，每队 4 轮 1v1；瑞士轮获胜可为所属势力增加积分，并且获胜队伍成员每人将会获得500奖励金；最终势力积分榜排行TOP10的势力获奖</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">对阵安排：①只在胜场数相同的队伍间配对（第 1 轮全部 0 胜，随机匹配）；②同一势力的 A / B 队优先不相遇；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">胜负判定：轮次时间窗内，队内 4 人闪耀值加总高者胜；平局则先达到该加总值的队伍获胜；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">最终排名：势力积分在该势力两个队伍积分合并后榜单降序排名，Top10 势力获奖</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/5fe5546eb937717458e2a503774da5734d9cccc7.png\" alt=\"表格1\" style=\"width:257px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">年度直播之夜线下粉毯资格：Top5公会代表（主播+公会运营）共计10位成员可获得年度直播之夜线下粉毯资格；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">年度直播之夜线下领奖资格：Top3公会代表可获得年度直播之夜线下领奖资格，包机酒：<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">差旅（含机票、酒店）按照哔哩哔哩勤俭节约相关规定执行：机票为经济舱，酒店按相应节约标准安排，且仅限主播本人；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">领奖主播的妆造由项目组统一承担，服装由主播自行准备；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">参与节目表演主播的服装、妆造均由项目组承担；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">节目演出安排说明：项目组将结合主播自身特点统筹协调安排，参与主播须服从统一调配管理。</li></ul></li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">直播间定制礼物：Top5势力的队员，可得≤3000元定制礼物使用权90天（要求势力突围赛期间个人营收≥100万元）；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">全站热推卡：12月28日0点5分起的30秒内，全站直播用户将看到Top1势力主播的热推卡；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">百万曝光助推场次<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">奖励：每次助推固定 100 万天马曝光，在主播开播时按其自然流量倍增下发，单场内生效、不跨场结转；可提报窗口为 2026 年 12 月 28日至 2027 年 2 月 28 日；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">冠军势力24场，3场/主播；亚军势力16场，2场/主播；Top3-Top5势力8场，1场/主播；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">每日上限：全平台每日至多审批 5 场，先到先得，额度用尽即停止受理；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">提报限制（须全部满足）：提报前 7 个自然日内累计开播 ≥ 20 小时 且 天马 CTR ≥ 5% 且 天马总曝光 ≥ 1 万 PV；无违规处罚记录；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">提报操作：须至少提前 2 个工作日提报。同一主播同一自然日至多提报 1 场。提报通过后不可取消、不可改期；未按提报时间开播视为放弃，场次不退还，助推机会不可转让、不可折现、不可合并使用；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">时效与复核：所有场次须在 2027 年 2 月 28 日前用完，逾期作废。资格数据取「提报前第 8 天至第 2 天」共 7 天，提报当日与前一天不计入，防止临时刷时长。若提报时达标但开播当日已不达标，平台有权取消该场助推。</li></ul></li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/49c6cab682882d1e0425867f525fedda2c0ebc4e.png\" alt=\"表格2\" style=\"width:778px;max-width:100%;height:auto;display:block;\" /></p><p style=\"margin:.5em 0\">*奖金包获得势力为公会势力时，奖金包由公会自主分配给获奖主播；奖金包获得势力为分区势力时，冠 / 亚 / 季 / 八强主播按照 40%/25%/10%/5% 瓜分奖金包</p></div>","4335":"<p><img src=\"https://i0.hdslb.com/bfs/live/5dfc960825fec716c49a3db26ba4a942c1d7c742.png\" alt=\"\" width=\"100%\" height=\"auto\" /></p>","4341":"<div style=\"font-size:12px;color:#ffffff;line-height:1.7;word-break:break-word;text-align:left;padding:10px 10px;box-sizing:border-box\"><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">任务开放时间：11月30日12:00:00~12月31日23:59:59；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">任务类型<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">【类型一】盲盒收集任务<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">心动盲盒任务<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">任务周期：周一 12:00:00~周三 23:59:59</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">任务奖励：闪耀值累积达15000/25000，当前周五解锁心动盲盒5.5倍/6倍爆率</li></ul></li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">赛程盲盒任务<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">任务周期一：周一 12:00:00~周三 23:59:59</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">任务奖励一：累计收集荣耀盲盒20个，当前周三~周四解锁赛程盲盒3倍爆率</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">任务周期二：周四 00:00:00~周日 23:59:59</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">任务奖励二：周四起累计收集荣耀盲盒60个，当前周日解锁赛程盲盒4倍爆率</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">主播任务爆率与赛程爆率奖励同时生效时，爆率取高生效</li></ul></li></ul></li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">【类型二】每日任务<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">主播完成每日任务即可获取抽奖机会；活动期间内，抽奖次数持续累计；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">任务每日0点重置（其中11月30日从12点开始统计任务进度）；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">日任务类型：<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\"><strong style=\"font-weight:600\">每日有效pk次数达1次、8次</strong>：完成1场、8场有效PK（本房获赠礼物的电池价值≥10电池，限邀请PK、随机PK、多人PK），分别可获得1次、10次抽奖机会</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\"><strong style=\"font-weight:600\">收集活动礼物满200电池</strong>：每获赠价值200电池的活动礼物，可获得1次抽奖机会，每日可完成500次；活动礼物包括各赛程盲盒及爆出道具、BLS包裹玩法道具、BLS神秘商店包裹道具、盛典门票</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\"><strong style=\"font-weight:600\">每日首次访问活动页</strong>：主播在自己的直播间中访问活动页-主播福利，可获得1次抽奖机会；每日限1次。</li></ul></li></ul></li></ul></li></ul></div>","4342":"<div style=\"font-size:12px;color:#ffffff;line-height:1.7;word-break:break-word;text-align:left;padding:10px 10px;box-sizing:border-box\"><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">BLS势力突围赛正式活动时间:2026年12月21日12:00:00至2026年12月27日23:59:59</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动期间主播未开播状态下收礼只报名不加分；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">直播间挂件上展示的赛道等信息受网络及每日流量高峰期等因素影响致未能实时更新，请勿担心，此类场景仅为消息更新延迟，不影响正常参赛；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">主播在未报名状态下，用户首次助力（付费送礼）即触发报名且计入榜单闪耀值；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">消费异常账号和组织账号不可获得本次活动奖励；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动期间，批量新增非真实的粉丝团或大航海人数，将被列入哔哩哔哩直播活动的主播黑名单，不可获得活动奖励；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">每个赛段结束后的5分钟为结算期，期间榜单积分可能出现变动，请以结算后的榜单积分为准；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">聊天室只能以主持为单位参与活动，聊天室房主不可参与活动；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">团播只能以团员为单位参与活动，团播团长不可参与活动；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">主播奖励金以贝壳形式下发，贝壳、虚拟装扮、必火、星光等将在活动结束后14个工作日内发放；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">用户获得实物奖励后，请在14天内前往【我的】-【我的直播】-【获奖记录】中填写收货信息；收货地址仅限于中国大陆地区，收货信息填写后将不支持修改；用户未及时填写收货信息或信息不正确导致的奖品无法发放，视为用户放弃奖励；<u style=\"text-decoration:underline\">若因不可抗力无法采购到指定实物奖励，将采购类型价值相近的实物奖励进行替换</u>；实体奖励将在活动结束后90个工作日内发放；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">平台内其他榜单与数值加分按照盲盒实际开出的礼物价值进行积分计算，包括但不限于以下模块：高能榜、热门榜、大乱斗的PK乱斗值、粉丝团亲密度、大航海原力值等；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">差旅说明：</li></ul><p style=\"margin:.5em 0\">1）差旅（含机票、酒店）按照哔哩哔哩勤俭节约相关规定执行：机票为经济舱，酒店按相应节约标准安排，且仅限主播本人。</p><p style=\"margin:.5em 0\">2）领奖主播的妆造由项目组统一承担，服装由主播自行准备。</p><p style=\"margin:.5em 0\">3）参与节目表演主播的服装、妆造均由项目组承担。</p><p style=\"margin:.5em 0\">4）节目演出安排说明：项目组将结合主播自身特点统筹协调安排，参与主播须服从统一调配管理。</p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">哔哩哔哩依法运营本活动，并有权根据法律法规、国家政策、行业规范、哔哩哔哩经营策略和/或合作方（如有）的变化调整，单方变更、中止、终止本活动，哔哩哔哩无须为此承担任何责任；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">因不可抗力（指不能预见、不能避免且不能克服的客观情况，包括国家法律、法规、政策及国家机关的命令及其他政府行为或者其它的诸如台风、洪水、地震、海啸、战争、罢工、疫情等）及不可归责于哔哩哔哩的原因，导致您无法参与本活动或参与失败的，哔哩哔哩无须为此承担任何责任；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动期间，因您自身原因（包括但不限于操作不当、错过活动时间等）导致无法参与本活动或参与失败的，哔哩哔哩无须为此承担任何责任；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">您不得以不正当手段或舞弊行为参与本活动，包括但不限于：开设多个哔哩哔哩账号重复参与本活动，或通过机器人软件、蜘蛛软件、爬虫软件、刷屏软件等任何程序或技术手段（包括但不限于刷粉、盗用他人账号等）参与本活动；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">若主播存在挂播等违规行为，将被取消活动奖励；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动期间不可随意更换身份分区，若擅自变更平台将取消活动期间所获得的名次以及奖励；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">您不得在活动期间违反法律法规、哔哩哔哩平台规则和/或本活动规则，或在本活动前曾因违反哔哩哔哩平台规则导致账号封禁；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">通过互动玩法获得的包裹礼物仅限于在平台内消费，不得以任何形式兑换成法定货币、现金及其他任何具有交换价值的物品或服务；禁止主播、用户及其第三方主体进行任何形式的包裹礼物的交易，否则平台将严格按照相关规则对主播、用户采取相关管理措施。</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">如我们发现或接举报后发现您存在以上任意一种情况，一经查实，平台有权回收已发放/兑换的奖励并将依据违规的严重程度视情况采取处罚措施（包括不限于取消参与资格、取消本次活动奖励，或永久取消获奖资格、冻结/封禁账号、冻结/封禁直播间等）；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">请您通过哔哩哔哩官方手机客户端及哔哩哔哩官方指定途径参与本活动。哔哩哔哩无须对非经哔哩哔哩指定途径参与本活动的用户，或非经哔哩哔哩官方名义发布的信息承担任何义务或责任；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">本活动奖品由哔哩哔哩提供，与苹果公司无关。</li></ul></div>","4343":"<div style=\"font-size:14px;color:#ffffff;line-height:1.7;word-break:break-word;text-align:left;padding:24px 40px;box-sizing:border-box\"><h2 style=\"font-size:1.3em;font-weight:600;margin:.8em 0 .4em;line-height:1.4\">参与方式</h2><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动起止时间：2026年12月21日12:00~12月27日24:00</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">预热阶段(12月18日12:00~12月21日12:00)：公会主播点击直播间BLS活动挂件即可进入报名流程，并选择加入相应的心仪势力</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">晋级赛阶段(12月21日12:00~12月23日24:00):①主播首次开播/收礼自动报名活动；②公会主播默认报名公会赛道，非公会主播默认报名分区赛道</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动中心不支持手动报名</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">聊天室主持、团播团员以「个人」身份参与活动</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">聊天室房主、团播团长不参与本赛程</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">仅晋级赛结算前主播可主动退出，Day4 起不可退出</li></ul><h2 style=\"font-size:1.3em;font-weight:600;margin:.8em 0 .4em;line-height:1.4\">助力规则</h2><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动期间，用户赠礼可帮助主播获取闪耀值；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">1电池=1闪耀值，盲盒按实际爆出折算；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">纳入基础闪耀值统计的赠礼类型包括：礼物栏礼物、金瓜子包裹、醒目留言、开通/续费大航海；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">部分礼物有额外加分，详见下方表格，<u style=\"text-decoration:underline\">用户单日在单直播间投喂的前20个盛典门票可享受额外加分（主播每日获赠的盛典门票超过500个时，不享受额外加分）</u>；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">主播未开播/上麦/团播上场，赛程榜单不加闪耀值；</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/1423cfea4d45234386fdf5e758d7ee0ddd35184a.png\" alt=\"表格1\" style=\"width:500px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">其它加分场景：<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">主播通过福利抽奖获得的闪耀值奖励，将实时添加至正在统计的闪耀值榜单（若获取闪耀值奖励时无闪耀值榜单或主播已被淘汰，则奖励失效）。</li></ul></li></ul><h2 style=\"font-size:1.3em;font-weight:600;margin:.8em 0 .4em;line-height:1.4\">赛制-晋级赛</h2><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">赛段时间：12月21日12:00 ~ 12月23日24:00；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">各势力独立进行闪耀值榜单排名，截至 12月23日24:00 ：各势力 Top8 主播成为该势力「代表」，获得 Day4 组队资格</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">每个独立势力内的主播将根据闪耀值进行排名，截止23日24点根据主播所在势力的总闪耀值档位决定晋级名额与奖励</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/50f6ea774e6b77b67dfd5fcda0437d3a02434614.png\" alt=\"表格2\" style=\"width:579px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">盲盒爆率升级：根据势力总闪耀值决定获得盲盒3倍爆率的名额</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">势力（赛道）划分：<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">公会势力：根据报名时所在的公会划分</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">公会势力划分依据：年终赛开始前30日(以11月30日为界)，营收大于200万的公会作为独立赛道；其余公会将根据营收情况，由多家公会对应1条赛道</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">分区势力：根据10月31日~11月29日（BLS年终赛开赛前30日）开播 / 上麦/上团所在分区划分</li></ul></li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/f690b9ce540d0210a148be103f5743e83cbee334.png\" alt=\"表格3\" style=\"width:369px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">退赛：晋级赛结算前可退赛，晋级赛结算后不可退赛</li></ul><h2 style=\"font-size:1.3em;font-weight:600;margin:.8em 0 .4em;line-height:1.4\">赛制-组队日</h2><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">赛段时间：12月24日00:00 ~ 12月24日24:00，其中 00:00-23:30 自由选队、23:30 -23:35系统自动匹配、23:35-24:00组队公示</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">组队范围：仅限同一势力内的 Top8 代表，禁止跨势力组队；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">每条势力分为 A 队 / B 队两支队伍，每队 4 人，23:30前代表可自由选择进队，截至 23:30 若候选区仍有人未选队，系统随机分配入队;</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">晋级的主播需登录自己的账号在自己直播间选择队伍，晋级的聊天主持与团员需用自己账号在活动页悬浮球选中自己才可以选择入队，客态无法选择入队；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">队伍锁定后，任何人不可退出或换队；后续赛段，每支队伍作为一个整体参与闪耀值的比拼与积分结算。</li></ul><h2 style=\"font-size:1.3em;font-weight:600;margin:.8em 0 .4em;line-height:1.4\">赛制-积分赛</h2><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">赛段时间：12月25日00:00 ~ 12月26日24:00；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">赛段安排：共 3 段：第 1 段 12月25日全天、第 2 段 12月26日00:00-20:00、第 3 段 12月26日20:00-24:00；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">统计口径：所有队伍按照队伍闪耀值榜同榜排名，不同排名对应不同积分，势力积分=队伍A+B积分之和，队伍排名与积分的对应关系见下表，65名及以后的队伍不得分；</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/bda76d1a5ffacb7534978027b33045ad1d3d9ab6.png\" alt=\"表格4\" style=\"width:426px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">换算链路：队伍名次 → 名次积分→ 势力积分 = A 队积分 + B 队积分；积分为每段独立清零重算，不跨段累计；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">公示节点：12月26日00:05 公示 64 强；12月26日20:05 公示 32 强；12月27日00:05 公示 16 强（32 队进入决赛）；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">奖励：每轮晋级发奖，奖励为奖励金、赛程盲盒爆率升级</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/2a728b5097ba276c52a96a65bed1ca97b5d1a9f8.png\" alt=\"表格5\" style=\"width:579px;max-width:100%;height:auto;display:block;\" /></p><h2 style=\"font-size:1.3em;font-weight:600;margin:.8em 0 .4em;line-height:1.4\">赛制-决赛</h2><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">赛段时间：12月27日19:00:00 ~ 12月27日24:00；00:00-19:00 为空放期，不做统计、不对战，收礼不计入瑞士轮积分；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">赛制：32 队瑞士轮，每队 4 轮 1v1；瑞士轮获胜可为所属势力增加积分，并且获胜队伍成员每人将会获得500奖励金；最终势力积分榜排行TOP10的势力获奖</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">对阵安排：①只在胜场数相同的队伍间配对（第 1 轮全部 0 胜，随机匹配）；②同一势力的 A / B 队优先不相遇；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">胜负判定：轮次时间窗内，队内 4 人闪耀值加总高者胜；平局则先达到该加总值的队伍获胜；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">最终排名：势力积分在该势力两个队伍积分合并后榜单降序排名，Top10 势力获奖</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/afa1e88aa932fcefed1768b33a1185aaf1fb6d6d.png\" alt=\"表格6\" style=\"width:505px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">年度直播之夜线下粉毯资格：Top5公会代表（主播+公会运营）共计10位成员可获得年度直播之夜线下粉毯资格；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">年度直播之夜线下领奖资格：Top3公会代表可获得年度直播之夜线下领奖资格，包机酒：<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">差旅（含机票、酒店）按照哔哩哔哩勤俭节约相关规定执行：机票为经济舱，酒店按相应节约标准安排，且仅限主播本人；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">领奖主播的妆造由项目组统一承担，服装由主播自行准备；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">参与节目表演主播的服装、妆造均由项目组承担；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">节目演出安排说明：项目组将结合主播自身特点统筹协调安排，参与主播须服从统一调配管理。</li></ul></li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">直播间定制礼物：Top5势力的队员，可得≤3000元定制礼物使用权90天（要求势力突围赛期间个人营收≥100万元）；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">全站热推卡：12月28日0点5分起的30秒内，全站直播用户将看到Top1势力主播的热推卡；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">百万曝光助推场次<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">奖励：每次助推固定 100 万天马曝光，在主播开播时按其自然流量倍增下发，单场内生效、不跨场结转；可提报窗口为 2026 年 12 月 28日至 2027 年 2 月 28 日；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">冠军势力24场，3场/主播；亚军势力16场，2场/主播；Top3-Top5势力8场，1场/主播；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">每日上限：全平台每日至多审批 5 场，先到先得，额度用尽即停止受理；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">提报限制（须全部满足）：提报前 7 个自然日内累计开播 ≥ 20 小时 且 天马 CTR ≥ 5% 且 天马总曝光 ≥ 1 万 PV；无违规处罚记录；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">提报操作：须至少提前 2 个工作日提报。同一主播同一自然日至多提报 1 场。提报通过后不可取消、不可改期；未按提报时间开播视为放弃，场次不退还，助推机会不可转让、不可折现、不可合并使用；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">时效与复核：所有场次须在 2027 年 2 月 28 日前用完，逾期作废。资格数据取「提报前第 8 天至第 2 天」共 7 天，提报当日与前一天不计入，防止临时刷时长。若提报时达标但开播当日已不达标，平台有权取消该场助推。</li></ul></li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/4811d1e803b287b4dc459bd6cc9ae2226b905c0e.png\" alt=\"表格7\" style=\"width:876px;max-width:100%;height:auto;display:block;\" /></p><p style=\"margin:.5em 0\">*奖金包获得势力为公会势力时，奖金包由公会自主分配给获奖主播；奖金包获得势力为分区势力时，冠 / 亚 / 季 / 八强主播按照 40%/25%/10%/5% 瓜分奖金包</p><h2 style=\"font-size:1.3em;font-weight:600;margin:.8em 0 .4em;line-height:1.4\">主播任务</h2><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">任务开放时间：11月30日12:00:00~12月31日23:59:59；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">任务类型<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">【类型一】盲盒收集任务<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">心动盲盒任务<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">任务周期：周一 12:00:00~周三 23:59:59</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">任务奖励：闪耀值累积达15000/25000，当前周五解锁心动盲盒5.5倍/6倍爆率</li></ul></li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">赛程盲盒任务<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">任务周期一：周一 12:00:00~周三 23:59:59</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">任务奖励一：累计收集荣耀盲盒20个，当前周三~周四解锁赛程盲盒3倍爆率</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">任务周期二：周四 00:00:00~周日 23:59:59</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">任务奖励二：周四起累计收集荣耀盲盒60个，当前周日解锁赛程盲盒4倍爆率</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">主播任务爆率与赛程爆率奖励同时生效时，爆率取高生效</li></ul></li></ul></li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">【类型二】每日任务<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">主播完成每日任务即可获取抽奖机会；活动期间内，抽奖次数持续累计；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">任务每日0点重置（其中11月30日从12点开始统计任务进度）；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">日任务类型：<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\"><strong style=\"font-weight:600\">每日有效pk次数达1次、8次</strong>：完成1场、8场有效PK（本房获赠礼物的电池价值≥10电池，限邀请PK、随机PK、多人PK），分别可获得1次、10次抽奖机会</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\"><strong style=\"font-weight:600\">收集活动礼物满200电池</strong>：每获赠价值200电池的活动礼物，可获得1次抽奖机会，每日可完成500次；活动礼物包括各赛程盲盒及爆出道具、BLS包裹玩法道具、BLS神秘商店包裹道具、盛典门票</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\"><strong style=\"font-weight:600\">每日首次访问活动页</strong>：主播在自己的直播间中访问活动页-主播福利，可获得1次抽奖机会；每日限1次。</li></ul></li></ul></li></ul></li></ul><h2 style=\"font-size:1.3em;font-weight:600;margin:.8em 0 .4em;line-height:1.4\">主播抽奖</h2><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">抽奖开放时间：11月30日12:00:00~12月31日23:59:59；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">抽奖概率：</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/4210c99cbd9a3c131eebcee75beb20587f50f39d.png\" alt=\"表格8\" style=\"width:288px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">奖励说明：<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">奖励包含闪耀值、星光、奖励金、实物奖励等；<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">星光和奖励金将在14个工作日内到账；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">主播福利发放的闪耀值奖励，将实时添加至正在统计的闪耀值榜单</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">主播获得实物奖励后，请在14天内前往【我的】-【直播中心】-【获奖记录】中填写收货信息；收货地址仅限于中国大陆地区，收货信息填写后将不支持修改；用户未及时填写收货信息或信息不正确导致的奖品无法发放，视为用户放弃奖励；<u style=\"text-decoration:underline\">若因不可抗力无法采购到指定实物奖励，将采购类型价值相近的实物奖励进行替换</u>；实体奖励将在活动结束后90个工作日内发放；</li></ul></li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">抽奖奖励存在库存限制<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">库存每日0点重置；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">每种类型的奖励存在平台库存和主播个人库存的限制；<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:square;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">若获奖时触发任一库存限制，则主播只能获得保底奖励“闪耀值×20”；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:square\">具体库存信息见活动页-主播抽奖-奖励库存页</li></ul></li></ul></li></ul></li></ul><h1 style=\"font-size:1.5em;font-weight:600;margin:.8em 0 .4em;line-height:1.4\">骑士团-神秘商店</h1><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">玩法时间：11月30日12:00~12月31日24:00</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">玩法<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">活动期间，每周一中午12点，更新神秘商店货架</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">神秘商店每期提供4个礼物使用权</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">神秘商店的礼物，在送出时可获得额外的闪耀值以及PK分</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">每个礼物使用权，每位用户可购买5次，单次有效期7日，多次购买有效期追加</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">购买礼物使用权的消费，主播不获得分成和收益，平台内其他榜单和数值不加分，包括但不限于亲密度、高能榜、原力值、活动榜单等</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">用户送出神秘商店的礼物时，主播正常获得礼物分成以及平台内的其他榜单加分</li></ul></li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">商品明细详见活动页</li></ul><h1 style=\"font-size:1.5em;font-weight:600;margin:.8em 0 .4em;line-height:1.4\">骑士团-我的成就</h1><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">玩法开放时间：11月30日12:00~12月31日24:00；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">用户参与用户玩法或赠送盲盒即可解锁对应成就：</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">成就解锁时，可获得对应用户装扮及成就点奖励：<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">仅部分成就存在用户装扮奖励；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">用户装扮需要在活动页-点击已解锁成就-明细弹窗中主动领取；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">若对应玩法下线时，用户仍未主动领取，平台将自动发放未被领取的装扮奖励；</li></ul></li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">部分成就可以反复解锁：<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">每次解锁均可以获得成就点；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">仅第一次解锁时可获得用户装扮奖励；</li></ul></li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">成就明细详见活动页</li></ul><h1 style=\"font-size:1.5em;font-weight:600;margin:.8em 0 .4em;line-height:1.4\">骑士团-骑士进阶、骑士榜</h1><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">玩法开放时间：11月30日12:00~12月31日24:00；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">战力值<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">用户赠送有价值礼物即可获得战力值，1电池=1战力值</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">纳入统计的礼物包括：礼物栏礼物、金瓜子包裹、醒目留言、开通/续费大航海，盲盒按爆出折算</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">战力值数据在活动期间持续累计；</li></ul></li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">战力值奖励：用户战力值达到门槛，即可获得对应的装扮</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/d79296cf04e84ba7177858c8337780deabc33768.png\" alt=\"表格9\" style=\"width:557px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">战力值排名奖励：全站用户战力值榜单，Top10可获得奖励</li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/940384e4acdb026dd95d4494733e8239a63245f3.png\" alt=\"表格10\" style=\"width:663px;max-width:100%;height:auto;display:block;\" /></p><h2 style=\"font-size:1.3em;font-weight:600;margin:.8em 0 .4em;line-height:1.4\">其它规则</h2><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">BLS势力突围赛正式活动时间:2026年12月21日12:00:00至2026年12月27日23:59:59</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动期间主播未开播状态下收礼只报名不加分；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">直播间挂件上展示的赛道等信息受网络及每日流量高峰期等因素影响致未能实时更新，请勿担心，此类场景仅为消息更新延迟，不影响正常参赛；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">主播在未报名状态下，用户首次助力（付费送礼）即触发报名且计入榜单闪耀值；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">消费异常账号和组织账号不可获得本次活动奖励；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动期间，批量新增非真实的粉丝团或大航海人数，将被列入哔哩哔哩直播活动的主播黑名单，不可获得活动奖励；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">每个赛段结束后的5分钟为结算期，期间榜单积分可能出现变动，请以结算后的榜单积分为准；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">聊天室只能以主持为单位参与活动，聊天室房主不可参与活动；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">团播只能以团员为单位参与活动，团播团长不可参与活动；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">主播奖励金以贝壳形式下发，贝壳、虚拟装扮、必火、星光等将在活动结束后14个工作日内发放；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">用户获得实物奖励后，请在14天内前往【我的】-【我的直播】-【获奖记录】中填写收货信息；收货地址仅限于中国大陆地区，收货信息填写后将不支持修改；用户未及时填写收货信息或信息不正确导致的奖品无法发放，视为用户放弃奖励；<u style=\"text-decoration:underline\">若因不可抗力无法采购到指定实物奖励，将采购类型价值相近的实物奖励进行替换</u>；实体奖励将在活动结束后90个工作日内发放；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">平台内其他榜单与数值加分按照盲盒实际开出的礼物价值进行积分计算，包括但不限于以下模块：高能榜、热门榜、大乱斗的PK乱斗值、粉丝团亲密度、大航海原力值等；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">差旅说明：</li></ul><p style=\"margin:.5em 0\">1）差旅（含机票、酒店）按照哔哩哔哩勤俭节约相关规定执行：机票为经济舱，酒店按相应节约标准安排，且仅限主播本人。</p><p style=\"margin:.5em 0\">2）领奖主播的妆造由项目组统一承担，服装由主播自行准备。</p><p style=\"margin:.5em 0\">3）参与节目表演主播的服装、妆造均由项目组承担。</p><p style=\"margin:.5em 0\">4）节目演出安排说明：项目组将结合主播自身特点统筹协调安排，参与主播须服从统一调配管理。</p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">哔哩哔哩依法运营本活动，并有权根据法律法规、国家政策、行业规范、哔哩哔哩经营策略和/或合作方（如有）的变化调整，单方变更、中止、终止本活动，哔哩哔哩无须为此承担任何责任；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">因不可抗力（指不能预见、不能避免且不能克服的客观情况，包括国家法律、法规、政策及国家机关的命令及其他政府行为或者其它的诸如台风、洪水、地震、海啸、战争、罢工、疫情等）及不可归责于哔哩哔哩的原因，导致您无法参与本活动或参与失败的，哔哩哔哩无须为此承担任何责任；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动期间，因您自身原因（包括但不限于操作不当、错过活动时间等）导致无法参与本活动或参与失败的，哔哩哔哩无须为此承担任何责任；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">您不得以不正当手段或舞弊行为参与本活动，包括但不限于：开设多个哔哩哔哩账号重复参与本活动，或通过机器人软件、蜘蛛软件、爬虫软件、刷屏软件等任何程序或技术手段（包括但不限于刷粉、盗用他人账号等）参与本活动；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">若主播存在挂播等违规行为，将被取消活动奖励；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动期间不可随意更换身份分区，若擅自变更平台将取消活动期间所获得的名次以及奖励；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">您不得在活动期间违反法律法规、哔哩哔哩平台规则和/或本活动规则，或在本活动前曾因违反哔哩哔哩平台规则导致账号封禁；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">通过互动玩法获得的包裹礼物仅限于在平台内消费，不得以任何形式兑换成法定货币、现金及其他任何具有交换价值的物品或服务；禁止主播、用户及其第三方主体进行任何形式的包裹礼物的交易，否则平台将严格按照相关规则对主播、用户采取相关管理措施。</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">如我们发现或接举报后发现您存在以上任意一种情况，一经查实，平台有权回收已发放/兑换的奖励并将依据违规的严重程度视情况采取处罚措施（包括不限于取消参与资格、取消本次活动奖励，或永久取消获奖资格、冻结/封禁账号、冻结/封禁直播间等）；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">请您通过哔哩哔哩官方手机客户端及哔哩哔哩官方指定途径参与本活动。哔哩哔哩无须对非经哔哩哔哩指定途径参与本活动的用户，或非经哔哩哔哩官方名义发布的信息承担任何义务或责任；</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">本活动奖品由哔哩哔哩提供，与苹果公司无关。</li></ul></div>","4344":"<div style=\"font-size:12px;color:#ffffff;line-height:1.7;word-break:break-word;text-align:left\"><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">玩法开放时间：12月21日12:00~12月31日24:00</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">玩法<ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:circle;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">存在1~5关，游戏默认从第1关开始，每关需点亮所有的灯盏</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">每关的灯盏数量不同，默认为熄灭样式</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">付费后可点亮任意一盏熄灭的灯</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">选中的灯盏必定点亮</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">选中灯盏周围的8盏灯，若为熄灭状态，则各有32%的概率被引燃</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">灯盏被引燃时，周围的8盏灯，若为熄灭状态，也各有32%的概率被引燃</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">至少通过第1关可主动退出游戏、结算奖励</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:circle\">通过第5关自动结算本局游戏</li></ul></li></ul><p style=\"margin:.5em 0\"><img src=\"https://i0.hdslb.com/bfs/live/e72448b82f1b406a8bea4ea34cd7e95ba326ab5c.png\" alt=\"表格1\" style=\"width:338px;max-width:100%;height:auto;display:block;\" /></p><ul style=\"margin:.5em 0;padding-left:1.6em;list-style-type:disc;list-style-position:outside\"><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">同一用户选中不同收礼人时，游戏进度独立统计</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">通过糖果奇灯获得的包裹礼物，仅限在获取的直播间中赠送（语聊房/团播仅能向游戏时指定的收礼人赠送）</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">通过糖果奇灯获得的包裹礼物，有效期至次日24点，超时自动送出（次日0点~1点）</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">包裹礼物自动送出时，无弹幕区动效</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">因主播被封禁、用户被主播拉黑等原因导致包裹礼物无法送出，平台不予补偿</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">用户在付费时，主播不获得分成和收益，平台内其他榜单和数值不加分，包括但不限于高能榜、原力值、活动榜单等</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">用户将包裹礼物投喂给主播时，主播正常获得礼物分成以及平台内的其他榜单加分</li><li style=\"margin:.25em 0;list-style-position:outside;list-style-type:disc\">活动结束时，若存在进行中的游戏，将根据主动退出的规则结算奖励</li></ul><p style=\"margin:.5em 0\">&nbsp;</p><p style=\"margin:.5em 0\">&nbsp;</p><p style=\"margin:.5em 0\">&nbsp;</p><p style=\"margin:.5em 0\">&nbsp;</p><p style=\"margin:.5em 0\">&nbsp;</p><p style=\"margin:.5em 0\">&nbsp;</p><p style=\"margin:.5em 0\">&nbsp;</p><p style=\"margin:.5em 0\">&nbsp;</p><p style=\"margin:.5em 0\">&nbsp;</p><p style=\"margin:.5em 0\">&nbsp;</p><p style=\"margin:.5em 0\">&nbsp;</p></div>"};

    var sim = {
      level: 1,
      round: 1,
      gameId: 'mock-s4-' + Date.now(),
      lit: {},          // 'row:col' -> 1
      log: log
    };

    function nowSec() { return FAKE_NOW; }
    function levelConfig(lv) { return LEVELS[Math.min(Math.max(Number(lv) || 1, 1), LEVEL_COUNT) - 1]; }
    function gridOf(lv) { return GRID[Math.min(Math.max(Number(lv) || 1, 1), LEVEL_COUNT)]; }
    function litList() {
      var out = [];
      for (var k in sim.lit) {
        if (!Object.prototype.hasOwnProperty.call(sim.lit, k)) continue;
        var p = k.split(':');
        out.push([Number(p[0]), Number(p[1])]);
      }
      return out;
    }
    function litCount() { return litList().length; }
    function totalCells(lv) { var g = gridOf(lv); return g[0] * g[1]; }
    function resetLit() { sim.lit = {}; }

    // ===== 盈亏统计（按轮）：金额统一用 gold（1/100 电池）累计，展示时换算为电池 =====
    var RECORD_STORAGE_KEY = 'moni-s4-record-stats-v1';
    var currentRound = newRoundStats();
    var lastRound = null;             // 刚结束的上一轮
    var historyStats = newRoundStats(); // 所有已结束轮次累计
    var statsVersion = 0;

    function newRoundStats() { return { spendGold: 0, rewardGold: 0, gifts: {} }; }
    function addRoundGift(bucket, lv, count) {
      var cfg = levelConfig(lv);
      var reward = (cfg && cfg.reward) || {};
      var name = reward.name || ('礼物' + lv);
      var valueGold = Number(reward.reward_price_gold) || 0;
      var item = bucket.gifts[name];
      if (!item) item = bucket.gifts[name] = { name: name, count: 0, valueGold: 0 };
      item.count += count;
      item.valueGold += valueGold * count;
      bucket.rewardGold += valueGold * count;
    }
    function snapshotRound(round) {
      var gifts = {};
      for (var k in round.gifts) {
        if (!Object.prototype.hasOwnProperty.call(round.gifts, k)) continue;
        var g = round.gifts[k];
        gifts[k] = { name: g.name, count: g.count, valueGold: g.valueGold };
      }
      return { spendGold: round.spendGold, rewardGold: round.rewardGold, gifts: gifts };
    }
    // 玩法记录持久化到浏览器本地数据，刷新页面后上轮/历史统计不丢失
    function sanitizeGiftMap(raw) {
      var gifts = {};
      if (!raw || typeof raw !== 'object') return gifts;
      for (var k in raw) {
        if (!Object.prototype.hasOwnProperty.call(raw, k)) continue;
        var g = raw[k];
        if (!g || typeof g !== 'object') continue;
        var name = (typeof g.name === 'string' && g.name) ? g.name : String(k);
        var count = Math.trunc(Number(g.count));
        if (!isFinite(count) || count <= 0) continue;
        var valueGold = Number(g.valueGold);
        if (!isFinite(valueGold) || valueGold < 0) valueGold = 0;
        gifts[name] = { name: name, count: count, valueGold: valueGold };
      }
      return gifts;
    }
    function sanitizeSavedRound(raw) {
      if (!raw || typeof raw !== 'object') return null;
      var spendGold = Number(raw.spendGold);
      var rewardGold = Number(raw.rewardGold);
      return {
        spendGold: isFinite(spendGold) && spendGold > 0 ? spendGold : 0,
        rewardGold: isFinite(rewardGold) && rewardGold > 0 ? rewardGold : 0,
        gifts: sanitizeGiftMap(raw.gifts)
      };
    }
    function loadSavedRecordStats() {
      try {
        var raw = localStorage.getItem(RECORD_STORAGE_KEY);
        if (!raw) return null;
        var data = JSON.parse(raw);
        if (!data || typeof data !== 'object') return null;
        var history = sanitizeSavedRound(data.history);
        return {
          last: sanitizeSavedRound(data.last),
          history: history || newRoundStats()
        };
      } catch (e) {
        return null;
      }
    }
    function saveRecordStats() {
      try {
        localStorage.setItem(RECORD_STORAGE_KEY, JSON.stringify({
          last: lastRound ? snapshotRound(lastRound) : null,
          history: snapshotRound(historyStats)
        }));
      } catch (e) {}
    }
    var savedRecordStats = loadSavedRecordStats();
    if (savedRecordStats) {
      lastRound = savedRecordStats.last;
      historyStats = savedRecordStats.history || newRoundStats();
    }
    // 一轮结束（主动结算或第 5 关自动结算）：奖励为结算关卡的礼物，归入上轮/历史
    function finishRound(rewardLevel) {
      currentRound.rewardGold = 0;
      currentRound.gifts = {};
      addRoundGift(currentRound, rewardLevel, 1);
      lastRound = snapshotRound(currentRound);
      historyStats.spendGold += currentRound.spendGold;
      historyStats.rewardGold += currentRound.rewardGold;
      for (var k in currentRound.gifts) {
        if (!Object.prototype.hasOwnProperty.call(currentRound.gifts, k)) continue;
        var g = currentRound.gifts[k];
        var h = historyStats.gifts[k];
        if (!h) h = historyStats.gifts[k] = { name: g.name, count: 0, valueGold: 0 };
        h.count += g.count;
        h.valueGold += g.valueGold;
      }
      log.push('ROUND done reward=L' + rewardLevel + ' spend=' + Math.trunc(currentRound.spendGold / 100) + ' profit=' + Math.trunc((currentRound.rewardGold - currentRound.spendGold) / 100));
      saveRecordStats();
      currentRound = newRoundStats();
      statsVersion += 1;
      renderRecordUI();
    }

    // ===== 游戏建议模式：灯盘只做“亮/灭”手动输入 =====
    // 用途：让用户把他真实页面当前的亮灯分布在这个盘上点出来作为输入。
    // 规则：点击亮灯、再次点击灭灯，周围灯不受任何影响；不扣电池、不发接口请求，
    // 每次变更把 {level, lit} 推给父页面，由父页面实时计算盈亏期望与止损建议。
    function postAdviceState() {
      if (MONI_MODE !== 'advice') return;
      moniPost('state', { level: sim.level, lit: litList(), levelPassed: false, gold: Math.trunc(gold * 0.01) });
    }
    function findPackageVm() {
      var pkg = document.querySelector('.s4-lantern-package');
      var v = pkg && pkg.__vue__;
      while (v && (!v.$options || v.$options.name !== 'LanternPackageS4')) v = v.$parent;
      return v || null;
    }
    function findGridVm(pm, gridEl) {
      var out = null;
      (function walk(vm) {
        if (out) return;
        (vm.$children || []).forEach(function (c) {
          if (out) return;
          if (c.$options && c.$options.name === 'LanternGrid' && (!gridEl || c.$el === gridEl || (c.$el && c.$el.contains(gridEl)))) { out = c; return; }
          walk(c);
        });
      })(pm);
      return out;
    }
    function findAdviceVms() {
      var pm = findPackageVm();
      if (!pm || !pm.$data || !('displayLit' in pm.$data)) return null;
      var gvm = findGridVm(pm, null);
      return { gridEl: gvm && gvm.$el, gvm: gvm, pm: pm };
    }
    function pushAdviceToVue(resetLevelKey) {
      var v = findAdviceVms();
      if (!v) return;
      var pm = v.pm;
      var lit = litList();
      var st = pm.storeState;
      if (st) {
        try {
          st.currentLevel = sim.level;
          st.litCells = lit;
          st.gameId = sim.gameId;
          st.roundNum = sim.round;
        } catch (e) {}
      }
      try {
        pm.hintRemaining = null;
        pm.hintMode = lit.length ? 'partial' : 'initial';
        pm.litThisTurn = 0;
        pm.clickedCell = null;
        pm.newlyLit = [];
        pm.pendingCell = null;
        pm.allLevelsPassed = false;
        if (resetLevelKey && pm.displayLevel !== sim.level) pm.displayLevel = sim.level;
        pm.displayLit = lit;
      } catch (e) {}
    }
    function adviceToggleCell(cell, gridEl) {
      var pm = findPackageVm();
      var gvm = pm && findGridVm(pm, gridEl);
      if (!gvm || !pm) return;
      var board = gridEl.querySelector('.s4-board');
      var idx = board ? Array.prototype.indexOf.call(board.children, cell) : -1;
      var c = gvm.cells && gvm.cells[idx];
      if (!c) return;
      var lv = Math.min(Math.max(Number(gvm.level) || sim.level || 1, 1), LEVEL_COUNT);
      sim.level = lv;
      var key = c.row + ':' + c.col;
      if (sim.lit[key]) delete sim.lit[key];
      else sim.lit[key] = 1;
      log.push('ADVICE toggle ' + key + ' ' + (sim.lit[key] ? 'on' : 'off') + ' lit=' + litCount() + '/' + totalCells(lv));
      var advanced = false;
      if (sim.lit[key] && litCount() >= totalCells(lv)) {
        // 全盘点亮视为过关：进入下一关（第 5 关过关则开新一局），与真实玩法一致
        if (lv >= LEVEL_COUNT) {
          sim.level = 1;
          sim.round += 1;
          sim.gameId = 'mock-s4-' + Date.now();
          resetLit();
          log.push('ADVICE clear L' + lv + ' -> new round ' + sim.round);
        } else {
          sim.level = lv + 1;
          resetLit();
          log.push('ADVICE clear L' + lv + ' -> L' + sim.level);
        }
        advanced = true;
      }
      pushAdviceToVue(advanced);
      postAdviceState();
    }
    function adviceSetLevel(lv) {
      lv = Math.min(Math.max(Number(lv) || 1, 1), LEVEL_COUNT);
      sim.level = lv;
      resetLit();
      log.push('ADVICE set-level L' + lv);
      pushAdviceToVue(true);
      postAdviceState();
    }
    // 给「最优点击位置」目标格子加呼吸边框（标记属性，不依赖 Vue 的 class 绑定）
    var adviceTarget = null;
    function markAdviceTarget() {
      var marked = document.querySelectorAll('.s4-cell[data-moni-target]');
      for (var i = 0; i < marked.length; i++) marked[i].removeAttribute('data-moni-target');
      if (!adviceTarget) return true;
      var v = findAdviceVms();
      if (!v || !v.gridEl || !v.gvm) return false;
      var board = v.gridEl.querySelector('.s4-board');
      if (!board) return false;
      var cells = v.gvm.cells || [];
      for (var j = 0; j < board.children.length; j++) {
        var c = cells[j];
        if (c && Number(c.row) === adviceTarget.row && Number(c.col) === adviceTarget.col) {
          board.children[j].setAttribute('data-moni-target', '1');
          return true;
        }
      }
      return false;
    }
    function applyAdviceTarget(row, col) {
      if (MONI_MODE !== 'advice') return;
      row = Number(row) || 0; col = Number(col) || 0;
      adviceTarget = (row && col) ? { row: row, col: col } : null;
      if (markAdviceTarget()) return;
      var want = adviceTarget;
      var retry = function () {
        if (adviceTarget === want) markAdviceTarget();
      };
      setTimeout(retry, 120);
      setTimeout(retry, 350);
    }
    function installAdviceInput() {
      if (MONI_MODE !== 'advice' || window.__MONI_ADVICE_CLICK__) return;
      window.__MONI_ADVICE_CLICK__ = true;
      try {
        var st = document.createElement('style');
        st.id = '__moni_advice_style';
        st.textContent = '.s4-is-locked .s4-cell,.s4-cell.s4-on{cursor:pointer!important}' +
          '.s4-cell[data-moni-target="1"]{position:relative;z-index:5;outline:3px solid #ffc84a!important;outline-offset:-3px;animation:moniTargetBreathe 1.4s ease-in-out infinite!important}' +
          '@keyframes moniTargetBreathe{0%,100%{outline-color:rgba(255,200,74,.45);box-shadow:inset 0 0 12px 2px rgba(255,200,74,.35),0 0 10px 2px rgba(255,200,74,.45)}50%{outline-color:#ffe38a;box-shadow:inset 0 0 20px 6px rgba(255,200,74,.55),0 0 20px 7px rgba(255,200,74,.75)}}';
        (document.head || document.documentElement).appendChild(st);
      } catch (e) {}
      // 捕获阶段拦截网格点击，绕过官方的付费/引燃/动效流程，直接做亮灭切换
      document.addEventListener('click', function (ev) {
        var t = ev.target;
        var cell = t && t.closest ? t.closest('.s4-cell') : null;
        if (!cell) return;
        var gridEl = cell.closest('.s4-lantern-grid');
        if (!gridEl) return;
        ev.stopPropagation();
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
        ev.preventDefault();
        try { adviceToggleCell(cell, gridEl); } catch (e) { log.push('adviceClick:' + e); }
      }, true);
      // 初始及兜底上报，确保父页面拿到当前局面
      setTimeout(postAdviceState, 1200);
      setTimeout(postAdviceState, 3000);
    }

    function json(o) {
      var body = JSON.stringify(o);
      var res = new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
      // bxios 中间件可能重复读取 body，覆写为可重复读取
      res.json = function () { return Promise.resolve(JSON.parse(body)); };
      res.text = function () { return Promise.resolve(body); };
      res.clone = function () { return json(o); };
      return res;
    }

    // ---------- LanternGameInfo ----------
    function gameInfo() {
      return {
        code: 0,
        message: 'OK',
        data: {
          current_time: nowSec(),
          start_time: START_TIME,
          end_time: END_TIME,
          levels: LEVELS,
          game_id: sim.gameId,
          round_num: sim.round,
          current_level: sim.level,
          lit_cells_json: JSON.stringify(litList()),
          carousel: []
        }
      };
    }

    // 点灯引燃：选中必亮，周围 8 格 32% 概率引燃，被引燃的继续链式
    function ignite(lv, cell) {
      var g = gridOf(lv);           // [cols, rows]
      var cols = g[0], rows = g[1];
      var newly = [];
      function has(r, c) {
        return !!sim.lit[r + ':' + c];
      }
      function light(r, c) {
        if (r < 1 || r > rows || c < 1 || c > cols) return false;
        var k = r + ':' + c;
        if (sim.lit[k]) return false;
        sim.lit[k] = 1;
        newly.push([r, c]);
        return true;
      }
      // 选中灯盏必定点亮
      light(cell[0], cell[1]);
      var frontier = [[cell[0], cell[1]]];
      while (frontier.length) {
        var cur = frontier.shift();
        for (var dr = -1; dr <= 1; dr++) {
          for (var dc = -1; dc <= 1; dc++) {
            if (!dr && !dc) continue;
            if (Math.random() < IGNITE_RATE) {
              if (light(cur[0] + dr, cur[1] + dc)) frontier.push([cur[0] + dr, cur[1] + dc]);
            }
          }
        }
      }
      return newly;
    }

    // ---------- LightLantern ----------
    function lightLantern(b) {
      var lv = sim.level;
      var cell = [];
      try { cell = JSON.parse(b.cell_json || '[]'); } catch (e) { cell = []; }
      var row = Number(cell[0]), col = Number(cell[1]);
      var g = gridOf(lv);
      if (!(row >= 1 && row <= g[1] && col >= 1 && col <= g[0])) {
        return { code: 0, data: { status: 1, msg: '参数错误', achievements: [], newly_lit_cells_json: '[]', level_passed: false, level: lv, game_id: sim.gameId, round_num: sim.round } };
      }
      if (sim.lit[row + ':' + col]) {
        return { code: 0, data: { status: 1, msg: '灯盏已点亮', achievements: [], newly_lit_cells_json: '[]', level_passed: false, level: lv, game_id: sim.gameId, round_num: sim.round } };
      }
      var price = levelConfig(lv).price_gold;
      // 建议模式：只做局面推演，不校验余额、不扣电池
      if (MONI_MODE !== 'advice') {
        if (gold < price) {
          // status 3 => 余额不足（码 1300012），组件据此弹充值引导
          return { code: 0, data: { status: 3, msg: '电池余额不足~，刷新页面重新开始', achievements: [], newly_lit_cells_json: '[]', level_passed: false, level: lv, game_id: sim.gameId, round_num: sim.round } };
        }
        gold -= price;
        currentRound.spendGold += price;
      }
      var newly = ignite(lv, [row, col]);
      var passed = litCount() >= totalCells(lv);
      log.push('light L' + lv + ' r' + row + 'c' + col + ' new=' + newly.length + ' lit=' + litCount() + '/' + totalCells(lv) + ' cost=' + Math.trunc(price * 0.01) + ' passed=' + passed);
      if (passed) {
        if (lv >= LEVEL_COUNT) {
          // 通过第 5 关：服务端自动结算本局，直接开新一局
          var doneLevel = lv;
          finishRound(doneLevel);
          sim.level = 1;
          sim.round += 1;
          sim.gameId = 'mock-s4-' + Date.now();
          resetLit();
          log.push('AUTO_SETTLE L' + doneLevel + ' -> new round ' + sim.round);
          return { code: 0, data: { status: 0, msg: '', achievements: [], newly_lit_cells_json: JSON.stringify(newly), level_passed: true, level: doneLevel, game_id: sim.gameId, round_num: sim.round, ruid: String(b.ruid || '') } };
        }
        var passedLevel = lv;
        sim.level = lv + 1;
        resetLit();
        log.push('PASS L' + passedLevel + ' -> L' + sim.level);
        return { code: 0, data: { status: 0, msg: '', achievements: [], newly_lit_cells_json: JSON.stringify(newly), level_passed: true, level: passedLevel, game_id: sim.gameId, round_num: sim.round, ruid: String(b.ruid || '') } };
      }
      return { code: 0, data: { status: 0, msg: '', achievements: [], newly_lit_cells_json: JSON.stringify(newly), level_passed: false, level: lv, game_id: sim.gameId, round_num: sim.round } };
    }

    // ---------- SettleLantern（主动退出结算） ----------
    function settleLantern(b) {
      var lv = sim.level;
      // 至少通过第 1 关才能结算，奖励取「当前关 - 1」
      if (lv < 2) {
        return { code: 0, data: { status: 1, msg: '至少通过第1关后才可结算奖励', achievements: [], level: 1, ruid: String(b.ruid || '') } };
      }
      var rewardLevel = lv - 1;
      finishRound(rewardLevel);
      sim.level = 1;
      sim.round += 1;
      sim.gameId = 'mock-s4-' + Date.now();
      resetLit();
      log.push('SETTLE reward L' + rewardLevel + ' -> new round ' + sim.round);
      return { code: 0, data: { status: 0, level: rewardLevel, achievements: [], ruid: String(b.ruid || '') } };
    }

    // ---------- 红线 guard ----------
    var raw = window.fetch ? window.fetch.bind(window) : null;
    window.__mockFetchRawFetch__ = raw;
    var blocked = 0;
    function guard(input, init) {
      var u = (typeof input === 'string' ? input : (input && input.url) || '');
      var m = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      if (u.indexOf('api.live.bilibili.com') >= 0 && m !== 'GET' && m !== 'HEAD') {
        blocked++;
        window.__redlineBlocked = blocked;
        log.push('BLOCKED ' + m + ' ' + u.slice(0, 120));
        return Promise.reject(new Error('REDLINE_BLOCKED: non-GET to api.live.bilibili.com'));
      }
      if (!raw) return Promise.reject(new Error('no raw fetch'));
      return raw(input, init);
    }

    function parseBody(init, input) {
      var b = (init && init.body != null) ? init.body : (input && typeof input === 'object' ? input.body : null);
      if (b == null) return {};
      if (typeof b === 'string') {
        try { return JSON.parse(b); } catch (e) {}
        try {
          var p = new URLSearchParams(b);
          var o = {};
          p.forEach(function (v, k) { o[k] = v; });
          return o;
        } catch (e2) {}
        return {};
      }
      try {
        if (typeof URLSearchParams !== 'undefined' && b instanceof URLSearchParams) {
          var o2 = {};
          b.forEach(function (v, k) { o2[k] = v; });
          return o2;
        }
      } catch (e3) {}
      return {};
    }

    function uidsOf(u) {
      try {
        var g = new URL(u, location.href).searchParams.get('uids');
        if (g) return g;
      } catch (e) {}
      return (u.split('uids=')[1] || '').split('&')[0] || String(MONI_ANCHOR.uid);
    }

    // ---------- 统一 mock 路由：fetch 与 XHR 共用 ----------
    // 返回 null 表示未命中：fetch 走 guard 放行，XHR 走原生 send
    function mockData(u, m, body) {
      // 请求流水：排查“昵称获取失败”等问题时能看到组件真实请求了什么
      try {
        var rl = (window.__MONI_REQ = window.__MONI_REQ || []);
        rl.push(m + ' ' + String(u).slice(0, 180));
        if (rl.length > 500) rl.shift();
      } catch (e) {}
      if (u.indexOf('LanternGameInfo') >= 0) return gameInfo();
      // interflow / 名片接口：结算弹窗与昵称组件会用它取昵称与头像
      if (u.indexOf('x/web-interface/card') >= 0 || u.indexOf('/x/space/wbi/acc/info') >= 0 || u.indexOf('/x/space/acc/info') >= 0) {
        return {
          code: 0, message: '0', ttl: 1,
          data: {
            card: { mid: String(MONI_ANCHOR.uid), name: MONI_ANCHOR.name, face: MONI_ANCHOR.face },
            mid: String(MONI_ANCHOR.uid),
            name: MONI_ANCHOR.name,
            face: MONI_ANCHOR.face
          }
        };
      }
      // 昵称/头像组件（Nickname / Avatar）走 GeneralGetUserInfo，按 uid 取 uname、face。
      // 真实响应为 { code, message, ttl, data: { data: { "<uid>": {...} } } }（多一层 data），
      // 组件经 jZ 响应拦截器取出外层 data 后仍按 a.data[uid] 读取，缺少内层 data 会判定失败。
      // 组件请求时 uids 传的是房间号，但查表可能用主播 uid / 观众 uid 等任意键，
      // 这里把请求里的 id + 主播 uid + 房间号都塞进 map，保证任何键都能查到
      if (u.indexOf('GeneralGetUserInfo') >= 0) {
        var map = {};
        var ids = uidsOf(u).split(',');
        ids.push(String(MONI_ANCHOR && MONI_ANCHOR.uid || ''));
        ids.push(String(UID));
        ids.push(String((typeof gs !== 'undefined' && gs && gs.currentSelectAnchorId) || ''));
        ids.push('1844040969');
        ids.forEach(function (id) {
          id = String(id).trim();
          if (!id || map[id]) return;
          map[id] = {
            uid: id,
            uname: (MONI_ANCHOR && MONI_ANCHOR.name) || '模拟器',
            face: (MONI_ANCHOR && MONI_ANCHOR.face) || '',
            master_verify: -1,
            is_mystery: false,
            live_status: '0',
            room_id: '0',
            follow_status: 0,
            voice_room_info: null
          };
        });
        return { code: 0, message: 'OK', ttl: 1, data: { data: map } };
      }
      if (u.indexOf('GetDocContent') >= 0) {
        // 与官方一致：按请求的 id 返回真实文档内容（图片地址改写到同源代理）
        var mDoc = /[?&]id=(\d+)/.exec(u);
        var docId = mDoc ? mDoc[1] : '4344';
        var docHtml = Object.prototype.hasOwnProperty.call(REAL_DOCS_HTML, docId) ? REAL_DOCS_HTML[docId] : REAL_DOCS_HTML['4344'];
        return { code: 0, message: 'OK', ttl: 1, data: { content: rewriteCssText(docHtml || '') } };
      }
      if (u.indexOf('GetActTime') >= 0) {
        return { code: 0, message: 'OK', ttl: 1, data: { currentTime: nowSec() } };
      }
      if (u.indexOf('GetRoomVoiceInfo') >= 0) {
        return {
          code: 0, message: 'OK', ttl: 1,
          data: {
            uid: UID,
            uname: (MONI_ANCHOR && MONI_ANCHOR.name) || '模拟器',
            face: (MONI_ANCHOR && MONI_ANCHOR.face) || '',
            room_id: 1844040969
          }
        };
      }
      if (u.indexOf('kv-frontend/namespace/data') >= 0) {
        return { code: 0, message: 'OK', ttl: 1, data: {} };
      }
      if (u.indexOf('LightLantern') >= 0) {
        var lr = lightLantern(body);
        clickCount += 1;
        try {
          var ld = (lr && lr.data) || {};
          var newlyList = [];
          try { newlyList = JSON.parse(ld.newly_lit_cells_json || '[]'); } catch (e) {}
          moniPost('state', {
            level: ld.level,
            lit: litList(),
            clicks: clickCount,
            levelPassed: !!ld.level_passed,
            newly: newlyList,
            gold: Math.trunc(gold * 0.01)
          });
        } catch (e) {}
        return lr;
      }
      if (u.indexOf('SettleLantern') >= 0) return settleLantern(body);
      if (u.indexOf('LanternRecords') >= 0) return { code: 0, message: 'OK', data: { list: [], offset: 0 } };
      if (u.indexOf('myWallet') >= 0) return { code: 0, data: { gold: gold, wbp_num: gold } };
      if (u.indexOf('GetTodayCostTotal') >= 0) return { code: 0, data: { today_cost_total: 0 } };
      if (u.indexOf('api.bilibili.com/x/web-interface/nav') >= 0) {
        return { code: 0, message: '0', data: { isLogin: true, mid: UID, uname: '模拟器', face: '', level: 5, money: 0, role: '', login: true } };
      }
      return null;
    }

    function mockFetch(input, init) {
      var u = (typeof input === 'string' ? input : (input && input.url) || '');
      var m = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      var o = mockData(u, m, parseBody(init, input));
      if (o != null) return Promise.resolve(json(o));
      return guard(input, init);
    }
    window.fetch = mockFetch;

    // ---------- XHR 拦截 ----------
    // 官方请求层（interflow/jZ）对 GetDocContent、GeneralGetUserInfo、
    // GetRoomVoiceInfoV2、kv-frontend 等走 XMLHttpRequest 而不是 fetch，
    // 只拦 fetch 会导致这些请求跨域 status=0：规则文档空、昵称获取失败。
    try {
      var XHRP = XMLHttpRequest.prototype;
      var _xhrOpen = XHRP.open;
      var _xhrSend = XHRP.send;
      var _xhrAbort = XHRP.abort;
      function xhrSet(xhr, name, value) {
        try { Object.defineProperty(xhr, name, { configurable: true, value: value }); } catch (e) {}
      }
      function xhrFire(xhr, type) { try { xhr.dispatchEvent(new Event(type)); } catch (e) {} }
      function xhrRespond(xhr, obj, status) {
        var text = '';
        if (obj != null) {
          try { text = JSON.stringify(obj); } catch (e) { text = ''; status = 0; }
        }
        setTimeout(function () {
          if (xhr.__moniAborted) return;
          xhr.__moniHandled = true;
          xhrSet(xhr, 'status', status);
          xhrSet(xhr, 'statusText', status === 200 ? 'OK' : '');
          xhrSet(xhr, 'responseURL', xhr.__moniUrl || '');
          xhrSet(xhr, 'getAllResponseHeaders', function () { return status === 200 ? 'content-type: application/json\r\n' : ''; });
          xhrSet(xhr, 'getResponseHeader', function (k) {
            return status === 200 && String(k).toLowerCase() === 'content-type' ? 'application/json' : null;
          });
          var rt = '';
          try { rt = xhr.responseType || ''; } catch (e) {}
          if (rt === 'json') {
            xhrSet(xhr, 'response', text ? JSON.parse(text) : null);
          } else if (rt === '' || rt === 'text') {
            xhrSet(xhr, 'responseText', text);
            xhrSet(xhr, 'response', text);
          } else {
            xhrSet(xhr, 'response', null);
          }
          // 模拟 2(HEADERS_RECEIVED) -> 3(LOADING) -> 4(DONE) 状态推进
          [2, 3, 4].forEach(function (rs) {
            xhrSet(xhr, 'readyState', rs);
            xhrFire(xhr, 'readystatechange');
          });
          xhrFire(xhr, status === 200 ? 'load' : 'error');
          xhrFire(xhr, 'loadend');
        }, 8);
      }
      XHRP.open = function (method, url) {
        try {
          this.__moniUrl = String(url == null ? '' : url);
          this.__moniMethod = String(method || 'GET').toUpperCase();
        } catch (e) {}
        return _xhrOpen.apply(this, arguments);
      };
      XHRP.send = function (body) {
        var u = this.__moniUrl || '';
        var m = this.__moniMethod || 'GET';
        var data = null;
        try { data = mockData(u, m, parseBody({ body: body }, null)); } catch (e) { data = null; }
        if (data != null) {
          this.__moniHandled = true;
          return xhrRespond(this, data, 200);
        }
        // 红线：非 GET 到 api.live 的 XHR 本地拒绝，不出网
        if (u.indexOf('api.live.bilibili.com') >= 0 && m !== 'GET' && m !== 'HEAD') {
          blocked++;
          window.__redlineBlocked = blocked;
          log.push('BLOCKED_XHR ' + m + ' ' + u.slice(0, 120));
          this.__moniHandled = true;
          return xhrRespond(this, null, 0);
        }
        return _xhrSend.apply(this, arguments);
      };
      XHRP.abort = function () {
        this.__moniAborted = true;
        if (this.__moniHandled) return;
        return _xhrAbort.apply(this, arguments);
      };
    } catch (e) {}

    // ---------- 登录态与消费确认（避免每次点灯都弹确认框） ----------
    try {
      window.__BiliUser__ = {
        get: function () {
          return Promise.resolve({ code: 0, data: { mid: UID, uname: '模拟器', face: '', isLogin: true } });
        }
      };
    } catch (e) {}
    try { window.__LIVE_USER_LOGIN_STATUS__ = { isLogin: true, uid: UID }; } catch (e) {}
    try {
      // 消费确认键：CONSUME_CONFIRM_BLS_WINTER_2026_S4_{actId}_{uid}
      localStorage.setItem('CONSUME_CONFIRM_BLS_WINTER_2026_S4_' + ACT_ID + '_' + UID, '1');
      // 单日累计消费提醒键：CONSUMPTION_WARNING_{YYYY/MM/DD}_{actId}_{uid}
      for (var d = 20; d <= 31; d++) {
        var dd = d < 10 ? '0' + d : String(d);
        localStorage.setItem('CONSUMPTION_WARNING_2026/12/' + dd + '_' + ACT_ID + '_' + UID, '1');
      }
    } catch (e) {}

    // ---------- 切到第 4 期：拨时间 + 改 playState ----------
    function getReq() {
      if (!window.__WP_REQ__) {
        try {
          window.webpackChunkbls_winter_2026.push([['__s4_probe' + Date.now() + '__'], {}, function (r) { window.__WP_REQ__ = r; }]);
        } catch (e) {}
      }
      return window.__WP_REQ__;
    }
    var gs = null;
    var gsMgr = null;
    var ps = null;
    var switched = false;

    function applySwitch() {
      var req = getReq();
      try {
        if (req) {
          gsMgr = (req.c[89793] && req.c[89793].exports.J) || gsMgr;
          gs = (gsMgr && gsMgr.state) || gs;
          ps = (req.c[74346] && req.c[74346].exports._) || ps;
        }
      } catch (e) { log.push('req:' + e); }
      try {
        if (gs) {
          // 主播 uid 缺省时用房间号补齐（否则组件 fetchGameInfo 报"未获取到收礼主播"）
          if (!Number(gs.currentSelectAnchorId)) {
            var mRoom = String(location.search).match(/room_id=(\d+)/);
            var anchorId = Number(mRoom && mRoom[1]) || Number(gs.roomId) || 0;
            if (anchorId) gs.currentSelectAnchorId = anchorId;
          }
          // 拨表：Fm() = Date.now() - 1000 * timeDiff
          gs.timeDiff = Math.floor(Date.now() / 1000) - FAKE_NOW;
        }
        if (ps && ps.state) {
          ps.state.currentPlay = {
            name: '糖果奇灯', beginDate: '2026-12-21 12:00:00', endDate: '2026-12-31 23:59:59',
            actId: ACT_ID, route: '/play', rName: 'lantern', ruleId: 4344,
            start: START_TIME, end: END_TIME
          };
          ps.state.isResolved = true;
          if (!switched) {
            switched = true;
            log.push('timeDiff=' + (gs ? gs.timeDiff : '?') + ' playState=lantern');
          }
          return true;
        }
      } catch (e) { log.push('switch:' + e); }
      return false;
    }

    // 本脚本在 <head> 中先于应用执行，webpack 模块此时可能还没加载，因此轮询重试
    (function bootSwitch(tries) {
      if (applySwitch()) return;
      if (tries >= 80) { log.push('switch timeout'); return; }
      setTimeout(function () { bootSwitch(tries + 1); }, 400);
    })(0);

    // ---------- 素材/价格自动同步（只读 GET，官方更新素材后无需改脚本） ----------
    var syncState = { done: false, ok: false, at: 0, applied: 0, uniqueImages: 0, error: null, tried: [] };
    var SYNC_BASE = 'https://api.live.bilibili.com/xlive/custom-activity-interface/activities2026/LanternGameInfo';
    var roomMatch = String(location.search).match(/room_id=(\d+)/);
    var SYNC_ROOM = roomMatch ? roomMatch[1] : '';
    function syncUrls() {
      var ruid = '';
      try { ruid = new URLSearchParams(location.search).get('uid') || ''; } catch (e) {}
      if (!ruid) {
        var um = String(location.search).match(/[?&]uid=(\d+)/);
        ruid = um ? um[1] : '';
      }
      if (!ruid && typeof DEFAULT_ANCHOR !== 'undefined' && DEFAULT_ANCHOR) ruid = DEFAULT_ANCHOR.uid || '';
      var urls = [];
      if (ruid) {
        // 官方接口现要求 ruid（主播 uid），否则返回 -400
        urls.push(SYNC_BASE + '?act_id=' + ACT_ID + '&ruid=' + encodeURIComponent(ruid));
        urls.push(SYNC_BASE + '?act_id=' + ACT_ID + '&ruid=' + encodeURIComponent(ruid) + '&app_name=bls_winter_2026');
      }
      urls.push(SYNC_BASE + '?act_id=' + ACT_ID + '&app_name=bls_winter_2026');
      if (SYNC_ROOM) urls.push(SYNC_BASE + '?act_id=' + ACT_ID + '&room_id=' + SYNC_ROOM);
      urls.push(SYNC_BASE + '?act_id=' + ACT_ID);
      return urls;
    }

    function applyRemoteLevels(list) {
      if (!list || !list.length) return 0;
      var applied = 0;
      for (var i = 0; i < list.length; i++) {
        var r = list[i] || {};
        var lv = Number(r.level) || (i + 1);
        if (lv < 1 || lv > LEVEL_COUNT) continue;
        var local = LEVELS[lv - 1];
        if (!local) continue;
        if (r.name) local.name = r.name;
        if (Number(r.price_gold) > 0) local.price_gold = Number(r.price_gold);
        var rw = r.reward || {};
        local.reward = local.reward || {};
        if (rw.name) local.reward.name = rw.name;
        if (rw.image) local.reward.image = rw.image;
        if (Number(rw.reward_price_gold) > 0) local.reward.reward_price_gold = Number(rw.reward_price_gold);
        applied++;
      }
      return applied;
    }

    // 已渲染的旧占位图直接替换（仅当新旧 URL 能一一对应时）
    function patchDomImages(oldToNew) {
      var n = 0;
      var values = {};
      for (var k in oldToNew) { if (Object.prototype.hasOwnProperty.call(oldToNew, k)) values[oldToNew[k]] = 1; }
      if (Object.keys(values).length > 1) return 0; // 5 关新图各不相同，无法判定归属，交给组件重渲染
      try {
        var imgs = document.querySelectorAll('img');
        for (var i = 0; i < imgs.length; i++) {
          var el = imgs[i];
          var src = el.getAttribute('src') || '';
          var next = oldToNew[src];
          if (next && next !== src) { el.setAttribute('src', next); n++; }
        }
      } catch (e) {}
      return n;
    }

    // 让玩法组件用同步后的 LEVELS 重新渲染（不重置我们的 sim 状态）
    function refreshPlay() {
      try {
        if (ps && ps.state && ps.state.currentPlay) {
          var c = ps.state.currentPlay;
          var copy = {};
          for (var k in c) { if (Object.prototype.hasOwnProperty.call(c, k)) copy[k] = c[k]; }
          ps.state.currentPlay = copy;
          log.push('refreshPlay');
        }
      } catch (e) { log.push('refreshPlay:' + e); }
    }

    function syncLevels(force) {
      if (!raw) return;
      if (syncState.done && !force) return;
      syncState.done = true;
      var oldImages = {};
      for (var k = 0; k < LEVELS.length; k++) oldImages[k + 1] = (LEVELS[k].reward && LEVELS[k].reward.image) || '';
      var urls = syncUrls();
      var idx = 0;
      function tryNext() {
        if (idx >= urls.length) {
          if (!syncState.error) syncState.error = 'all urls failed';
          log.push('SYNC_FAIL ' + syncState.error);
          return;
        }
        var url = urls[idx++];
        syncState.tried.push(url);
        raw(url, { method: 'GET', credentials: 'include', headers: { Accept: 'application/json' } })
          .then(function (res) {
            if (!res || !res.ok) throw new Error('HTTP ' + (res && res.status));
            return res.json();
          })
          .then(function (j) {
            var list = (j && j.data && j.data.levels) || [];
            if (!j || j.code !== 0 || !list.length) throw new Error('code ' + (j && j.code) + ' ' + (j && j.message));
            var applied = applyRemoteLevels(list);
            var map = {};
            var uniq = {};
            for (var i = 0; i < LEVELS.length; i++) {
              var o = oldImages[i + 1];
              var nv = (LEVELS[i].reward && LEVELS[i].reward.image) || '';
              if (o && nv && o !== nv) map[o] = nv;
              if (nv) uniq[nv] = 1;
            }
            syncState.ok = true;
            syncState.at = Date.now();
            syncState.applied = applied;
            syncState.uniqueImages = Object.keys(uniq).length;
            log.push('SYNC ok levels=' + applied + ' uniqueImages=' + syncState.uniqueImages + ' changed=' + Object.keys(map).length);
            patchDomImages(map);
            setTimeout(function () { patchDomImages(map); }, 1500);
            setTimeout(function () { patchDomImages(map); }, 4000);
            if (Object.keys(map).length) setTimeout(refreshPlay, 300);
            try { window.dispatchEvent(new CustomEvent('s4-levels-synced')); } catch (e) {}
          })
          .catch(function (e) {
            syncState.error = String((e && e.message) || e);
            tryNext();
          });
      }
      tryNext();
    }

    // ===== 主播头像/昵称替换（页面内 + 结算弹窗） =====
    var DEFAULT_ANCHOR = {
      uid: '3546967191849918',
      name: '在下香菜教主',
      face: 'https://i0.hdslb.com/bfs/face/b658082a6324a6e7032ae714d1b35e912808ff98.jpg'
    };
    var MONI_ANCHOR = null;
    try { MONI_ANCHOR = JSON.parse(localStorage.getItem('moni-anchor') || 'null'); } catch (e) { MONI_ANCHOR = null; }
    if (!MONI_ANCHOR || !MONI_ANCHOR.face || !MONI_ANCHOR.name) MONI_ANCHOR = DEFAULT_ANCHOR;
    var currentAnchorName = '';

    function isFaceImg(img) {
      var s = img.getAttribute('src') || '';
      var c = String(img.className || '');
      return s.indexOf('/bfs/face/') >= 0 || s.indexOf('face') >= 0 || c.indexOf('avatar') >= 0;
    }
    function receiverNameEl() {
      return document.querySelector('.s4-receiver-name');
    }
    function faceImages() {
      var out = [];
      var imgs = document.querySelectorAll('img');
      for (var i = 0; i < imgs.length; i++) { if (isFaceImg(imgs[i])) out.push(imgs[i]); }
      return out;
    }
    function detectAnchorName() {
      var nameEl = receiverNameEl();
      if (nameEl) {
        var t0 = String(nameEl.textContent || '').trim();
        if (t0) return t0;
      }
      var imgs = faceImages();
      for (var i = 0; i < imgs.length; i++) {
        var box = imgs[i].parentElement;
        for (var up = 0; up < 3 && box; up++) {
          var t = String(box.innerText || '').replace(/\s+/g, ' ').trim();
          if (t && t.length <= 20 && t.indexOf('电池') < 0 && t.indexOf('UID') < 0) return t;
          box = box.parentElement;
        }
      }
      return '';
    }
    function replaceExactText(oldText, newText) {
      if (!oldText || !newText || oldText === newText) return 0;
      var n = 0;
      try {
        var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
        var node;
        while ((node = walker.nextNode())) {
          if (node.nodeValue && node.nodeValue.trim() === oldText) { node.nodeValue = node.nodeValue.replace(oldText, newText); n++; }
        }
      } catch (e) {}
      return n;
    }
    // 官方昵称/头像组件有 60 秒批量缓存（模块 23495），换主播后必须清掉才能拉到新主播
    function clearAvatarCache() {
      try {
        var req = getReq();
        if (!req) return;
        var m = (req.c && req.c[23495] && req.c[23495].exports) || null;
        if (!m) { try { m = req(23495); } catch (e) { m = null; } }
        var batch = m && m.v;
        if (batch && typeof batch.clearCache === 'function') batch.clearCache();
      } catch (e) {}
    }
    var lastAnchorEventKey = '';
    function applyAnchor(a, persist) {
      if (!a || !a.face) return;
      MONI_ANCHOR = a;
      if (persist !== false) {
        try { localStorage.setItem('moni-anchor', JSON.stringify(a)); } catch (e) {}
      }
      var imgs = faceImages();
      for (var i = 0; i < imgs.length; i++) {
        if (imgs[i].getAttribute('src') !== a.face) imgs[i].src = a.face;
      }
      var nameEl = receiverNameEl();
      if (nameEl && a.name) {
        nameEl.textContent = a.name;
        currentAnchorName = a.name;
      } else {
        if (!currentAnchorName) currentAnchorName = detectAnchorName();
        replaceExactText(currentAnchorName, a.name);
        currentAnchorName = a.name;
      }
      // 切换收礼主播：清空官方昵称/头像缓存，并把官方全局状态的当前收礼主播切到新 uid。
      // 组件 watch currentSelectAnchorId 会重新拉取数据，结算/礼物弹窗里的 NicknameV2、Avatar
      // 也会随之按新 uid 取到新主播，而不是沿用旧缓存。
      if (gs && String(gs.currentSelectAnchorId) !== String(a.uid)) {
        clearAvatarCache();
        try {
          if (gsMgr && typeof gsMgr.setSelectAnchorId === 'function') gsMgr.setSelectAnchorId(String(a.uid));
          else gs.currentSelectAnchorId = String(a.uid);
        } catch (e) { log.push('setAnchor:' + e); }
      }
      var key = String(a.uid) + '|' + String(a.name) + '|' + String(a.face);
      if (key !== lastAnchorEventKey) {
        lastAnchorEventKey = key;
        moniPost('anchor', { uid: a.uid, name: a.name, face: a.face });
      }
    }

    function openUidDialog() {
      if (document.getElementById('__moni_uid_mask')) return;
      var mask = document.createElement('div');
      mask.id = '__moni_uid_mask';
      mask.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.62);display:flex;align-items:center;justify-content:center;padding:24px;font:14px/1.6 -apple-system,"Microsoft YaHei",sans-serif';
      mask.innerHTML =
        '<div style="width:min(88vw,330px);background:linear-gradient(180deg,#251f35,#1a1626);border:1px solid #3b3354;border-radius:18px;padding:18px;color:#f1ecff">' +
        '<div style="font-size:15px;font-weight:700;color:#ffc84a;margin-bottom:6px">设置直播间</div>' +
        '<div style="font-size:12px;color:#9c94b8;margin-bottom:10px;line-height:1.6">输入 B 站主播 uid（注意不是房间号），头像与昵称会同步到页面和结算弹窗</div>' +
        '<input id="__moni_uid_input" inputmode="numeric" autocomplete="off" placeholder="主播uid，不是直播间号" style="width:100%;box-sizing:border-box;background:#0f0c16;color:#f1ecff;border:1px solid #2e2840;border-radius:10px;padding:9px 11px;font-size:14px;outline:none">' +
        '<div id="__moni_uid_err" style="min-height:18px;font-size:12px;color:#ff9d9d;margin-top:5px"></div>' +
        '<div style="display:flex;gap:8px;justify-content:flex-end">' +
        '<button id="__moni_uid_cancel" style="background:rgba(255,255,255,.07);border:1px solid #2e2840;color:#f1ecff;border-radius:999px;padding:7px 14px;cursor:pointer;font-size:13px">取消</button>' +
        '<button id="__moni_uid_ok" style="background:linear-gradient(135deg,#ffd257,#ff9a2e);border:0;color:#3a2400;font-weight:700;border-radius:999px;padding:8px 18px;cursor:pointer;font-size:13px">确定</button>' +
        '</div></div>';
      document.body.appendChild(mask);
      var input = document.getElementById('__moni_uid_input');
      input.value = (MONI_ANCHOR && MONI_ANCHOR.uid) || '';
      setTimeout(function () { input.focus(); }, 30);
      document.getElementById('__moni_uid_cancel').onclick = function () { mask.remove(); };
      document.getElementById('__moni_uid_ok').onclick = function () {
        var uid = String(input.value || '').trim();
        var err = document.getElementById('__moni_uid_err');
        if (!/^\d{1,20}$/.test(uid)) { err.textContent = 'UID 只能为数字'; return; }
        err.textContent = '查询中…';
        fetch('/api/moni/user?uid=' + encodeURIComponent(uid))
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (j && j.code === 0 && j.data) {
              applyAnchor({ uid: j.data.uid, name: j.data.name, face: j.data.face || (MONI_ANCHOR && MONI_ANCHOR.face) || '' });
              mask.remove();
            } else {
              err.textContent = (j && j.message) || '查询失败';
            }
          })
          .catch(function () { err.textContent = '网络异常，请稍后重试'; });
      };
    }

    // CSS 里的 background-image 也会指向 CDN（协议相对/绝对），统一改写为同源代理
    function rewriteCssText(css) {
      if (!css || css.indexOf('hdslb.com') < 0) return css;
      return css
        .split('https://i1.hdslb.com/').join('/moni/i1/')
        .split('http://i1.hdslb.com/').join('/moni/i1/')
        .split('//i1.hdslb.com/').join('/moni/i1/')
        .split('https://i0.hdslb.com/').join('/moni/i0/')
        .split('http://i0.hdslb.com/').join('/moni/i0/')
        .split('//i0.hdslb.com/').join('/moni/i0/')
        .split('https://s1.hdslb.com/bfs/').join('/moni/bfs/')
        .split('http://s1.hdslb.com/bfs/').join('/moni/bfs/')
        .split('//s1.hdslb.com/bfs/').join('/moni/bfs/');
    }
    // 样式表里还有两种改不到的情况：style-loader 用 insertRule 注入的规则
    // 不在 textContent 里，必须直接改 CSSOM（否则 border-image 等仍指向 CDN 403）
    function rewriteRuleList(list, owner) {
      for (var i = list.length - 1; i >= 0; i--) {
        var r = list[i];
        if (!r.cssText || r.cssText.indexOf('hdslb.com') < 0) continue;
        if (r.cssRules && r.cssRules.length) {
          rewriteRuleList(r.cssRules, r); // @media / @keyframes：向内层继续
          continue;
        }
        if (!r.style) continue;
        var t = rewriteCssText(r.cssText);
        if (t === r.cssText) continue;
        try { owner.deleteRule(i); owner.insertRule(t, i); } catch (e) {}
      }
    }
    function rewriteCssUrls() {
      var styles = document.querySelectorAll('style');
      for (var i = 0; i < styles.length; i++) {
        var el = styles[i];
        var css = el.textContent || '';
        if (css.indexOf('hdslb.com') < 0) continue;
        el.textContent = rewriteCssText(css);
      }
      var nodes = document.querySelectorAll('[style*="hdslb.com"]');
      for (var j = 0; j < nodes.length; j++) {
        var s = nodes[j].getAttribute('style') || '';
        var ns = rewriteCssText(s);
        if (ns !== s) nodes[j].setAttribute('style', ns);
      }
      var sheets = document.styleSheets;
      for (var k = 0; k < sheets.length; k++) {
        var sh = sheets[k];
        var rs;
        try { rs = sh.cssRules; } catch (e) { continue; }
        if (rs && rs.length) {
          try { rewriteRuleList(rs, sh); } catch (e2) {}
        }
      }
    }

    // 修复已经渲染的图片：去掉相对 srcset，并用已改写的 src 重新触发加载
    function fixImages() {
      var imgs = document.querySelectorAll('img');
      for (var i = 0; i < imgs.length; i++) {
        var im = imgs[i];
        var src = im.getAttribute('src');
        if (im.getAttribute('srcset')) im.removeAttribute('srcset');
        if (im.getAttribute('data-srcset')) im.removeAttribute('data-srcset');
        if (!src || im.naturalWidth > 0) continue;
        if (im.__moniFix >= 2) continue;
        im.__moniFix = (im.__moniFix || 0) + 1;
        im.removeAttribute('src');
        im.setAttribute('src', src);
      }
    }

    var anchorTimer = null;
    function scheduleAnchorApply() {
      if (!MONI_ANCHOR || !MONI_ANCHOR.face) return;
      if (anchorTimer) return;
      anchorTimer = setTimeout(function () {
        anchorTimer = null;
        fixImages();
        applyAnchor(MONI_ANCHOR, false);
      }, 400);
    }

    // 只保留游戏面板：隐藏顶部 KV、菜单与「势力突围赛」等并列 tab 栏
    function applyFocusMode() {
      if (document.getElementById('__moni_focus_style')) return;
      var css = '.kv-container,.more-menu,.main-tab-container,.refresh,.close{display:none!important}' +
        'html,body{overflow-y:auto!important;overflow-x:hidden!important;background:transparent!important}' +
        '.router-view-half.is-fill{top:0!important;min-height:100vh!important;margin:0!important}' +
        '.--sm.half.root{min-height:100vh!important;top:0!important;padding:0!important}' +
        '.activity-iframe-page,.live-activity{height:100%!important}';
      var el = document.createElement('style');
      el.id = '__moni_focus_style';
      el.textContent = css;
      (document.head || document.documentElement).appendChild(el);
    }

    // ===== 玩法记录：在官方「玩法记录」抽屉的「糖果奇灯」页签内注入盈亏卡片 =====
    function fmtBattery(goldUnits) {
      var v = Math.round((Number(goldUnits) || 0)) / 100;
      return String(Math.round(v * 100) / 100);
    }
    function escapeRecordText(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    }
    function giftEntries(gifts) {
      var list = [];
      for (var k in gifts) {
        if (!Object.prototype.hasOwnProperty.call(gifts, k)) continue;
        var g = gifts[k];
        if (!g || !g.count) continue;
        list.push({
          name: g.name,
          count: g.count,
          valueGold: g.valueGold || 0,
          unitGold: (g.valueGold || 0) / g.count
        });
      }
      return list;
    }
    // 上轮只可能得到一个礼物：不显示数量，显示名称与礼物价值（右对齐）
    function lastGiftText(gifts) {
      var list = giftEntries(gifts);
      if (!list.length) return '暂无';
      var parts = [];
      for (var i = 0; i < list.length; i++) {
        parts.push(escapeRecordText(list[i].name) + ' ' + fmtBattery(list[i].valueGold) + ' 电池');
      }
      return parts.join('、');
    }
    // 历史礼物：按单个礼物价值从小到大排列，所有礼物种类和数量占据一行
    function historyGiftText(gifts) {
      var list = giftEntries(gifts);
      if (!list.length) return '暂无';
      list.sort(function (a, b) {
        if (a.unitGold !== b.unitGold) return a.unitGold - b.unitGold;
        if (a.valueGold !== b.valueGold) return a.valueGold - b.valueGold;
        return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
      });
      var parts = [];
      for (var i = 0; i < list.length; i++) {
        parts.push(escapeRecordText(list[i].name) + '*' + list[i].count);
      }
      return parts.join('、');
    }
    function profitHtml(goldUnits) {
      var v = Math.round((Number(goldUnits) || 0) / 100);
      var cls = v > 0 ? ' is-profit' : (v < 0 ? ' is-loss' : '');
      return '<span class="moni-rec-profit' + cls + '">' + (v > 0 ? '+' : '') + v + ' 电池</span>';
    }
    function buildRecordHtml() {
      var lastBody;
      if (!lastRound) {
        lastBody = '<div class="moni-rec-empty">暂无已结束的轮次<br>点击结算或通过第5关自动结算后统计</div>';
      } else {
        lastBody =
          '<div class="moni-rec-row"><span class="moni-rec-label">本轮花费电池</span><span class="moni-rec-value">' + fmtBattery(lastRound.spendGold) + ' 电池</span></div>' +
          '<div class="moni-rec-row"><span class="moni-rec-label">本轮得到礼物</span><span class="moni-rec-value">' + lastGiftText(lastRound.gifts) + '</span></div>' +
          '<div class="moni-rec-row"><span class="moni-rec-label">盈亏</span>' + profitHtml(lastRound.rewardGold - lastRound.spendGold) + '</div>';
      }
      var historyBody =
        '<div class="moni-rec-row"><span class="moni-rec-label">总花费电池</span><span class="moni-rec-value">' + fmtBattery(historyStats.spendGold) + ' 电池</span></div>' +
        '<div class="moni-rec-row"><span class="moni-rec-label">礼物记录</span><span class="moni-rec-value">总价值 ' + fmtBattery(historyStats.rewardGold) + ' 电池</span></div>' +
        '<div class="moni-rec-gift-list">' + historyGiftText(historyStats.gifts) + '</div>' +
        '<div class="moni-rec-row"><span class="moni-rec-label">总盈亏</span>' + profitHtml(historyStats.rewardGold - historyStats.spendGold) + '</div>';
      return '<div class="moni-rec-cards">' +
        '<section class="moni-rec-card"><div class="moni-rec-title">上轮盈亏</div>' + lastBody + '</section>' +
        '<section class="moni-rec-card"><div class="moni-rec-title">历史总盈亏</div>' + historyBody + '</section>' +
        '</div>' +
        '<button type="button" class="moni-rec-clear">清空记录</button>';
    }
    function clearRecordStats() {
      lastRound = null;
      historyStats = newRoundStats();
      try { localStorage.removeItem(RECORD_STORAGE_KEY); } catch (e) {}
      statsVersion += 1;
      renderRecordUI();
    }
    var recordRenderTimer = 0;
    function renderRecordUI() {
      try {
        var list = document.querySelector('.s4-lantern-record-list');
        if (!list) return;
        var host = list.querySelector('.moni-s4-record');
        var ver = String(statsVersion);
        if (!host) {
          host = document.createElement('div');
          host.className = 'moni-s4-record';
          // 其他子节点（官方暂无记录/加载中）由样式隐藏，避免 Vue 重渲染时互相干扰
          host.innerHTML = buildRecordHtml();
          host.setAttribute('data-ver', ver);
          host.addEventListener('click', function (ev) {
            var btn = ev.target && ev.target.closest ? ev.target.closest('.moni-rec-clear') : null;
            if (!btn) return;
            clearRecordStats();
          });
          list.appendChild(host);
        } else if (host.getAttribute('data-ver') !== ver) {
          host.innerHTML = buildRecordHtml();
          host.setAttribute('data-ver', ver);
        }
      } catch (e) {}
    }
    function scheduleRecordUI() {
      if (recordRenderTimer) return;
      recordRenderTimer = setTimeout(function () {
        recordRenderTimer = 0;
        renderRecordUI();
      }, 60);
    }
    // 官方付费校验会先弹「电池余额不足~」并拦截请求，这里统一补齐“刷新页面重新开始”提示
    var BALANCE_TOAST_TEXT = '电池余额不足~，刷新页面重新开始';
    function patchBalanceToastEl(el) {
      if (!el || el.nodeType !== 1 || !el.classList) return;
      if (!el.classList.contains('agile-toast-wrap-new')) return;
      var text = el.textContent || '';
      if (text.indexOf('电池余额不足') < 0 || text.indexOf('刷新页面重新开始') >= 0) return;
      el.textContent = BALANCE_TOAST_TEXT;
    }
    function patchBalanceToasts(node) {
      if (!node || node.nodeType !== 1) return;
      patchBalanceToastEl(node);
      if (!node.querySelectorAll) return;
      var list = node.querySelectorAll('.agile-toast-wrap-new');
      for (var i = 0; i < list.length; i++) patchBalanceToastEl(list[i]);
    }
    function installRecordHook() {
      if (document.getElementById('__moni_record_style')) return;
      try {
        var st = document.createElement('style');
        st.id = '__moni_record_style';
        st.textContent =
          '.s4-lantern-record-list>:not(.moni-s4-record){display:none!important}' +
          '.moni-s4-record{flex:1;min-width:0;width:100%;height:100%;overflow-y:auto;box-sizing:border-box;padding:.32rem .3rem .56rem;display:flex;flex-direction:column;color:#b6c5ff;font-family:-apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif}' +
          '.moni-rec-cards{display:flex;flex-direction:column;gap:.28rem;width:100%}' +
          '.moni-rec-card{width:100%;box-sizing:border-box;border-radius:.2rem;padding:.28rem .32rem;background:linear-gradient(180deg,rgba(84,60,190,.55),rgba(50,31,130,.55));border:1px solid rgba(150,130,255,.28)}' +
          '.moni-rec-title{font-size:.4rem;line-height:1.3;font-weight:700;color:#ffd86b;margin-bottom:.18rem;letter-spacing:.02rem}' +
          '.moni-rec-row{display:flex;align-items:flex-start;justify-content:space-between;gap:.2rem;padding:.14rem 0;font-size:.32rem;line-height:1.45;border-top:1px solid rgba(150,130,255,.14)}' +
          '.moni-rec-title+.moni-rec-row{border-top:0}' +
          '.moni-rec-label{flex:0 0 auto;color:#9fa9e8}' +
          '.moni-rec-value{flex:1;text-align:right;color:#eef1ff;word-break:break-word}' +
          '.moni-rec-profit{font-weight:700}' +
          '.moni-rec-profit.is-profit{color:#6fe39b}' +
          '.moni-rec-profit.is-loss{color:#ff8b8b}' +
          '.moni-rec-gift-list{padding:.1rem 0 .04rem;font-size:.3rem;line-height:1.5;color:#eef1ff;word-break:break-word}' +
          '.moni-rec-empty{font-size:.3rem;line-height:1.6;color:#8f98cf;text-align:center;padding:.32rem 0 .12rem}' +
          '.moni-rec-clear{flex:0 0 auto;width:100%;margin-top:.3rem;padding:.22rem 0;border-radius:.16rem;border:1px solid rgba(255,139,139,.45);background:rgba(255,120,120,.14);color:#ffb3b3;font-size:.34rem;line-height:1.4;font-weight:600;cursor:pointer;-webkit-tap-highlight-color:transparent}' +
          '.moni-rec-clear:active{background:rgba(255,120,120,.26)}';
        (document.head || document.documentElement).appendChild(st);
      } catch (e) {}
      try {
        var mo = new MutationObserver(function (mutations) {
          scheduleRecordUI();
          for (var i = 0; i < mutations.length; i++) {
            var mu = mutations[i];
            if (mu.type === 'childList') {
              for (var j = 0; j < mu.addedNodes.length; j++) patchBalanceToasts(mu.addedNodes[j]);
            } else if (mu.type === 'characterData' && mu.target.parentElement) {
              patchBalanceToastEl(mu.target.parentElement);
            }
          }
        });
        mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
      } catch (e) {}
      renderRecordUI();
      patchBalanceToasts(document.body || document.documentElement);
    }

    function startAnchorHook() {
      applyFocusMode();
      installRecordHook();
      var rounds = 0;
      var fixTimer = setInterval(function () {
        fixImages();
        rewriteCssUrls();
        if (++rounds >= 900) clearInterval(fixTimer);
      }, 1000);
      // 默认主播仅应用于当前页面，不写入 localStorage；只有横幅「设置主播」才持久化
      if (MONI_ANCHOR && MONI_ANCHOR.face) {
        setTimeout(function () { applyAnchor(MONI_ANCHOR, false); }, 1200);
        setTimeout(function () { applyAnchor(MONI_ANCHOR, false); }, 3200);
        try {
          var mo = new MutationObserver(function () { scheduleAnchorApply(); });
          mo.observe(document.body, { childList: true, subtree: true });
        } catch (e2) {}
      }

      // 父页面可主动请求打开设置框或直接设置主播；建议模式可切换关卡
      window.addEventListener('message', function (ev) {
        var d = ev.data || {};
        if (d.__moniParent !== 1) return;
        if (d.type === 'open-anchor') openUidDialog();
        if (d.type === 'set-anchor' && d.anchor) applyAnchor(d.anchor);
        if (d.type === 'set-level' && MONI_MODE === 'advice') adviceSetLevel(d.level);
        if (d.type === 'advice-sync' && MONI_MODE === 'advice') postAdviceState();
        if (d.type === 'advice-target' && MONI_MODE === 'advice') applyAdviceTarget(d.row, d.col);
      });
      if (MONI_MODE === 'advice') installAdviceInput();

      moniPost('ready', { mode: MONI_MODE });
    }

    window.__S4_MOCK__ = {
      installed: true,
      sim: sim,
      log: log,
      levels: LEVELS,
      grid: GRID,
      blocked: function () { return blocked; },
      wallet: function () { return { gold: gold, balance: Math.trunc(gold * 0.01) }; },
      switched: function () { return switched; },
      sync: syncState,
      resync: function () { syncState.done = false; syncState.error = null; syncLevels(true); },
      mode: MONI_MODE,
      clickCount: function () { return clickCount; },
      stats: function () {
        return {
          current: snapshotRound(currentRound),
          last: lastRound,
          history: snapshotRound(historyStats)
        };
      }
    };
    // 注入后立即尝试拉一次官方配置（只读 GET，失败则保留本地兜底）；
    // 本地 localhost 跨域必失败，跳过以免每次加载都报 Failed to fetch
    if (location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') syncLevels(false);
    startAnchorHook();
    return JSON.stringify({
      installed: true,
      switched: switched,
      anchor: gs ? Number(gs.currentSelectAnchorId) || 0 : null,
      wallet: { gold: gold, balance: Math.trunc(gold * 0.01) },
      guardOk: !!raw,
      syncStarted: syncState.done
    });
  } catch (e) {
    return JSON.stringify({ err: String(e), stack: e && e.stack ? String(e.stack).slice(0, 400) : '' });
  }
})();
