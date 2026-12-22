// 台股盤中即時中繼(Cloudflare Worker)
// - 每分鐘(盤中)向證交所基本市況報導網站抓全市場成交價,算出各產業與大盤的盤中漲跌,存進 KV
// - GET /live   最新快照與今日每分鐘產業走勢
// - GET /quote?c=2330,6488  個股即時報價(最多 10 檔,快取 5 秒)
// - GET /status 最後一次抓取的狀態
// - GET /run    手動抓一次(60 秒內只能一次),部署後測試用
const PAGES = "https://imacuser111.github.io/tw-inst-metrics/";
const MIS = "https://mis.twse.com.tw/stock/api/getStockInfo.jsp";
const HEAD = { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" };
const UA = { "User-Agent": "Mozilla/5.0 (tw-inst-metrics)", Referer: "https://mis.twse.com.tw/stock/index.jsp", Accept: "application/json" };
const BATCH = 100;
const GAP = 1500;    // 每次向證交所要資料之間停 1.5 秒,太密會被擋(回傳空白)
const MIN_LOTS = 100;
const TOP = 300; // 只抓平均每天成交 100 張以上的股票,約 1270 檔
// ponytail: 冷門股不抓盤中價,清單和產業走勢都以成交量大的為主;要全抓得換付費方案或拉長間隔
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tpe = () => new Date(Date.now() + 8 * 3600e3);
const hhmm = (d) => d.getUTCHours() * 100 + d.getUTCMinutes();
const ymd = (d) => d.toISOString().slice(0, 10);
const json = (v, extra = {}) => new Response(JSON.stringify(v), { headers: { ...HEAD, ...extra } });
const num = (s) => { const n = parseFloat(s); return Number.isFinite(n) && n > 0 ? n : NaN; };
const r2 = (x) => Math.round(x * 100) / 100;

// 成交價;還沒成交時用最佳買賣價中間
function price(m) {
  const z = num(m.z);
  if (z) return z;
  const b = num(String(m.b || "").split("_")[0]), a = num(String(m.a || "").split("_")[0]);
  if (b && a) return (a + b) / 2;
  return b || a || NaN;
}

async function getMeta(env) {
  const cached = await env.LIVE.get("meta", "json");
  if (cached && Date.now() - cached.fetched < 6 * 3600e3) return cached;
  const r = await fetch(PAGES + "meta.json", { cf: { cacheTtl: 300 } });
  if (!r.ok) { if (cached) return cached; throw new Error("meta.json " + r.status); }
  const m = await r.json();
  const v = { fetched: Date.now(), codes: m.codes };
  await env.LIVE.put("meta", JSON.stringify(v));
  return v;
}

async function mis(list, retry = 1) {
  const url = `${MIS}?ex_ch=${list.join("|")}&json=1&delay=0&_=${Date.now()}`;
  const r = await fetch(url, { headers: UA });
  const txt = r.ok ? await r.text() : "";
  if (!txt.trim().startsWith("{")) {
    if (retry > 0) { await sleep(3000); return mis(list, retry - 1); }
    throw new Error(r.ok ? "證交所回傳空白" : "MIS HTTP " + r.status);
  }
  return (JSON.parse(txt).msgArray || []).filter((m) => m && m.c);
}

// 富果個股即時報價;成交量單位照富果回傳(個股為張)
// ponytail: 張/股 單位沒在文件寫明,拿到金鑰後用台積電對一次
async function fugle(key, code) {
  const r = await fetch(`https://api.fugle.tw/marketdata/v1.0/stock/intraday/quote/${code}`, { headers: { "X-API-KEY": key } });
  if (!r.ok) return null;
  const q = await r.json();
  const p = q.lastPrice ?? q.closePrice, y = q.previousClose;
  if (!p || !y) return null;
  const t = q.lastUpdated ? new Date(q.lastUpdated / 1000 + 8 * 3600e3).toISOString().slice(11, 19) : "";
  return { p, y, v: q.total?.tradeVolume ?? 0, o: q.openPrice ?? p, h: q.highPrice ?? p, l: q.lowPrice ?? p, time: t, d: String(q.date || "").replaceAll("-", ""), src: "fugle" };
}

async function snapshot(env, force = false) {
  const now = tpe(), t = hhmm(now), date = ymd(now), wd = now.getUTCDay();
  if (!force && (wd === 0 || wd === 6 || t < 900 || t > 1335)) return { skipped: true, t };
  // 上一輪還沒跑完就跳過,避免一直疊加請求被證交所擋得更兇
  const busy = Number(await env.LIVE.get("busy")) || 0;
  if (!force && Date.now() - busy < 240e3) return { skipped: "busy", t };
  await env.LIVE.put("busy", String(Date.now()));
  try { return await snap(env, t, date); } finally { await env.LIVE.delete("busy"); }
}

async function snap(env, t, date) {
  const meta = await getMeta(env);
  // 證交所對雲端來的請求很慢,先只抓成交值最大的 TOP 檔,一輪約 3 次請求
  const codes = meta.codes.filter((c) => !(c[4] < MIN_LOTS)).sort((a, b) => b[3] - a[3]).slice(0, TOP); // [代號, tse|otc, 產業, 權重, 平均張數]
  const got = {};
  let fail = 0, lastErr = "";
  for (let i = 0; i < codes.length; i += BATCH) {
    if (i) await sleep(GAP);
    try {
      for (const m of await mis(codes.slice(i, i + BATCH).map((c) => `${c[1]}_${c[0]}.tw`))) {
        const p = price(m), y = num(m.y);
        if (!p || !y) continue;
        got[m.c] = [r2(p), y, Math.round(parseFloat(m.v) || 0), num(m.o) || p, num(m.h) || p, num(m.l) || p];
      }
    } catch (e) { fail++; lastErr = String(e.message || e); }
  }
  const n = Object.keys(got).length;
  if (!n) {
    throw new Error("沒有抓到任何報價 " + lastErr);
  }
  // 產業與大盤:Σ 權重 ×(現價/昨收 − 1)÷ Σ 權重
  const agg = {}, vol = {};
  for (const [c, mk, g, w] of codes) {
    const q = got[c];
    if (!q) continue;
    for (const k of [g, mk === "tse" ? "上市" : "上櫃"]) {
      const a = (agg[k] ??= [0, 0]);
      a[0] += w * (q[0] / q[1] - 1); a[1] += w;
      vol[k] = (vol[k] || 0) + q[2];
    }
  }
  const prev = await env.LIVE.get("live", "json");
  const series = prev && prev.date === date ? prev.series : { t: [], pct: {}, vol: {} };
  // 只有盤中(09:00~13:35)才記走勢點,手動試跑或收盤後只更新報價
  if (t >= 900 && t <= 1335 && series.t.at(-1) !== t) {
    series.t.push(t);
    for (const [k, [s, w]] of Object.entries(agg)) {
      (series.pct[k] ??= []).push(w ? Math.round((s / w) * 1e4) / 100 : null);
      (series.vol[k] ??= []).push(vol[k]);
    }
    // 補齊這分鐘沒資料的產業,讓陣列長度一致
    for (const k of Object.keys(series.pct)) while (series.pct[k].length < series.t.length) series.pct[k].push(series.pct[k].at(-1) ?? null);
    for (const k of Object.keys(series.vol)) while (series.vol[k].length < series.t.length) series.vol[k].push(series.vol[k].at(-1) ?? 0);
  }
  const live = { date, t, at: new Date().toISOString(), ok: n, fail, err: lastErr, s: got, series };
  await env.LIVE.put("live", JSON.stringify(live));
  return { at: live.at, date, t, ok: n, fail, err: lastErr };
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(snapshot(env).catch((e) => console.log("snapshot", e.message)));
  },
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: { ...HEAD, "access-control-allow-methods": "GET" } });
    try {
      if (url.pathname === "/live") {
        const v = await env.LIVE.get("live");
        return new Response(v || "{}", { headers: { ...HEAD, "cache-control": "public, max-age=20" } });
      }
      if (url.pathname === "/status") {
        const v = (await env.LIVE.get("live", "json")) || {};
        return json({ at: v.at, date: v.date, t: v.t, ok: v.ok, fail: v.fail, err: v.err, points: v.series?.t?.length || 0, busy: Number(await env.LIVE.get("busy")) || 0 });
      }
      if (url.pathname === "/quote") {
        const cache = caches.default, key = new Request(url.toString());
        const hit = await cache.match(key);
        if (hit) return hit;
        const want = (url.searchParams.get("c") || "").split(",").map((x) => x.trim()).filter((x) => /^[0-9A-Z]{4,6}$/.test(x)).slice(0, 10);
        if (!want.length) return json({ error: "c 參數要放股票代號" }, {});
        const out = {};
        // 有富果金鑰就先問富果(每分鐘 60 次的免費額度,快取 5 秒),拿不到的再問證交所
        // 富果規範禁止轉發行情:只有帶著私人通行碼(ACCESS_CODE)的請求才用富果,公開頁面一律用證交所
        if (env.FUGLE_KEY && env.ACCESS_CODE && url.searchParams.get("k") === env.ACCESS_CODE) {
          const rs = await Promise.allSettled(want.map((c) => fugle(env.FUGLE_KEY, c)));
          rs.forEach((r, i) => { if (r.status === "fulfilled" && r.value) out[want[i]] = r.value; });
        }
        const rest = want.filter((c) => !out[c]);
        if (rest.length) {
          const meta = await getMeta(env).catch(() => ({ codes: [] }));
          const mk = Object.fromEntries(meta.codes.map((c) => [c[0], c[1]]));
          // 不知道上市或上櫃時兩邊都問,證交所只會回有的那一邊
          const ms = await mis(rest.flatMap((c) => (mk[c] ? [`${mk[c]}_${c}.tw`] : [`tse_${c}.tw`, `otc_${c}.tw`])));
          for (const m of ms) out[m.c] = { p: price(m), y: num(m.y), v: Math.round(parseFloat(m.v) || 0), o: num(m.o), h: num(m.h), l: num(m.l), tv: Math.round(parseFloat(m.tv) || 0), time: m.t || "", d: m.d || "", src: "twse" };
        }
        const priv = Object.values(out).some((q) => q.src === "fugle");
        const res = json({ at: new Date().toISOString(), q: out }, { "cache-control": priv ? "private, no-store" : "public, max-age=5" });
        if (!priv) ctx.waitUntil(cache.put(key, res.clone()));
        return res;
      }
      if (url.pathname === "/probe") {
        // 量證交所回應速度:一次查 n 檔要多久(除錯用)
        const n = Math.min(200, Number(url.searchParams.get("n")) || 50);
        const meta = await getMeta(env);
        const list = meta.codes.filter((c) => !(c[4] < MIN_LOTS)).slice(0, n).map((c) => `${c[1]}_${c[0]}.tw`);
        const t0 = Date.now();
        try { const r = await mis(list, 0); return json({ n, got: r.length, ms: Date.now() - t0 }); }
        catch (e) { return json({ n, err: String(e.message || e), ms: Date.now() - t0 }); }
      }
      if (url.pathname === "/run") {
        const last = Number(await env.LIVE.get("lastRun")) || 0;
        if (Date.now() - last < 60e3) return json({ error: "60 秒內只能手動跑一次" });
        await env.LIVE.put("lastRun", String(Date.now()));
        return json(await snapshot(env, true));
      }
      return json({ ok: true, endpoints: ["/live", "/quote?c=2330", "/status"] });
    } catch (e) {
      return json({ error: String(e.message || e) });
    }
  },
};
