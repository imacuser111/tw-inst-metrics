// 抓證交所、櫃買每日公開資料,存在 Netlify Blobs,組成網頁要的格式。
import { getStore } from "@netlify/blobs";

const HEAD = { "User-Agent": "Mozilla/5.0 (tw-inst-metrics)", Accept: "application/json,text/html;q=0.9,*/*;q=0.8" };
const KEEP_DAYS = 20; // 網頁用的交易日數
const store = () => getStore({ name: "twdata", consistency: "strong" });

export const num = (s) => {
  if (s == null) return 0;
  const n = Number(String(s).replace(/<[^>]*>/g, "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 台北時間
export function tpeNow() { return new Date(Date.now() + 8 * 3600e3); }
const iso = (d) => d.toISOString().slice(0, 10);

async function getJSON(url) {
  const r = await fetch(url, { headers: HEAD, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

/* ---------- 證交所(上市) ---------- */
// 回傳 { code: [close, vol, fb, fs, tb, ts, db, ds] }(單位:股),休市回傳 null
export function parseTwse(quotes, t86) {
  const tbl = (quotes.tables || []).find((t) => (t.fields || []).includes("證券代號") && (t.fields || []).includes("收盤價"));
  if (!tbl || !tbl.data?.length) return null;
  const qf = tbl.fields, qi = (n) => qf.indexOf(n);
  const out = {};
  for (const r of tbl.data) {
    const close = num(r[qi("收盤價")]);
    if (!close) continue;
    out[String(r[qi("證券代號")]).trim()] = [close, num(r[qi("成交股數")]), 0, 0, 0, 0, 0, 0];
  }
  if (t86?.stat === "OK" && Array.isArray(t86.fields)) {
    const f = t86.fields, fi = (n) => f.indexOf(n);
    const col = {
      fb: [fi("外陸資買進股數(不含外資自營商)"), fi("外資自營商買進股數")],
      fs: [fi("外陸資賣出股數(不含外資自營商)"), fi("外資自營商賣出股數")],
      tb: [fi("投信買進股數")], ts: [fi("投信賣出股數")],
      db: [fi("自營商買進股數(自行買賣)"), fi("自營商買進股數(避險)")],
      ds: [fi("自營商賣出股數(自行買賣)"), fi("自營商賣出股數(避險)")],
    };
    const add = (r, idx) => idx.filter((i) => i >= 0).reduce((s, i) => s + num(r[i]), 0);
    for (const r of t86.data || []) {
      const row = out[String(r[0]).trim()];
      if (!row) continue;
      row[2] = add(r, col.fb); row[3] = add(r, col.fs); row[4] = add(r, col.tb);
      row[5] = add(r, col.ts); row[6] = add(r, col.db); row[7] = add(r, col.ds);
    }
  }
  return out;
}
async function fetchTwse(ymd) {
  const d = ymd.replace(/-/g, "");
  const quotes = await getJSON(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${d}&type=ALLBUT0999&response=json`);
  if (quotes.stat && quotes.stat !== "OK") return null;
  await sleep(1500);
  const t86 = await getJSON(`https://www.twse.com.tw/rwd/zh/fund/T86?date=${d}&selectType=ALLBUT0999&response=json`);
  return parseTwse(quotes, t86);
}

/* ---------- 櫃買(上櫃) ---------- */
export function parseTpex(quotes, insti) {
  const qt = (quotes.tables || [])[0];
  if (!qt?.data?.length) return null;
  const f = qt.fields || [];
  const ci = f.findIndex((x) => /收盤/.test(x)), vi = f.findIndex((x) => /成交股數/.test(x));
  const out = {};
  for (const r of qt.data) {
    const close = num(r[ci >= 0 ? ci : 2]);
    if (!close) continue;
    out[String(r[0]).trim()] = [close, num(r[vi >= 0 ? vi : 8]), 0, 0, 0, 0, 0, 0];
  }
  const it = (insti?.tables || []).find((t) => t.data?.length);
  for (const r of it?.data || []) {
    const row = out[String(r[0]).trim()];
    if (!row) continue;
    const v = r.slice(2).map(num);
    if (v.length >= 22) { // 外資及陸資(合計) 6-7、投信 9-10、自營商(合計) 18-19
      row[2] = v[6]; row[3] = v[7]; row[4] = v[9]; row[5] = v[10]; row[6] = v[18]; row[7] = v[19];
    } else if (v.length >= 14) { // 外資 0-1、投信 3-4、自營商 自行 7-8 + 避險 10-11
      row[2] = v[0]; row[3] = v[1]; row[4] = v[3]; row[5] = v[4]; row[6] = v[7] + v[10]; row[7] = v[8] + v[11];
    }
  }
  return out;
}
async function fetchTpex(ymd) {
  const d = ymd.replace(/-/g, "/");
  const quotes = await getJSON(`https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date=${d}&response=json`);
  await sleep(1500);
  const insti = await getJSON(`https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date=${d}&response=json`);
  return parseTpex(quotes, insti);
}

/* ---------- 產業別(證交所 ISIN 公開清單,上市+上櫃) ---------- */
export function parseIsin(html, mkt) {
  const out = {};
  for (const tr of html.split(/<tr[^>]*>/i).slice(1)) {
    const td = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1].replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim());
    if (td.length < 6) continue;
    const m = td[0].match(/^([0-9A-Z]{4,6})[\s\u3000]+(.+)$/);
    if (!m || !td[4] || !/^ES/.test(td[5])) continue;
    out[m[1]] = [m[2].trim(), mkt, td[4].replace(/(工業|事業)$/, "").replace(/業$/, "")];
  }
  return out;
}
async function fetchIndustry() {
  const res = {};
  for (const [mode, mkt] of [[2, "上市"], [4, "上櫃"]]) {
    const r = await fetch(`https://isin.twse.com.tw/isin/C_public.jsp?strMode=${mode}`, { headers: HEAD, signal: AbortSignal.timeout(25000) });
    if (!r.ok) throw new Error(`isin ${r.status}`);
    Object.assign(res, parseIsin(new TextDecoder("big5").decode(await r.arrayBuffer()), mkt));
    await sleep(1000);
  }
  if (Object.keys(res).length < 500) throw new Error("isin 清單太少,可能格式變了");
  return res;
}

/* ---------- 一步更新:每次只做一件事,避免超過函式時間 ---------- */
function wantedDates() {
  const now = tpeNow(), out = [];
  const after = now.getUTCHours() * 60 + now.getUTCMinutes() >= 17 * 60; // 17:00 後才抓當天
  for (let i = after ? 0 : 1; out.length < 40 && i < 60; i++) {
    const d = new Date(now.getTime() - i * 864e5), w = d.getUTCDay();
    if (w > 0 && w < 6) out.push(iso(d));
  }
  return out; // 新到舊
}

export async function step(log = console.log) {
  const s = store();
  const meta = await s.get("meta", { type: "json" });
  if (!meta || Date.now() - meta.updated > 7 * 864e5) {
    const map = await fetchIndustry();
    await s.setJSON("meta", { updated: Date.now(), map });
    log(`industry ${Object.keys(map).length}`);
    return { did: "industry", more: true };
  }
  const have = await s.get("days", { type: "json" }) || {}; // date -> "ok" | "closed" | "partial"
  let trading = 0, target = null;
  for (const d of wantedDates()) {
    if (trading >= KEEP_DAYS + 1) break;
    const st = have[d];
    if (st === "ok") { trading++; continue; }
    if (st === "closed") continue;
    if (st && st.startsWith("partial") && Number(st.split(":")[1]) >= 3) { trading++; continue; }
    target = d; break;
  }
  if (!target) { log("up to date"); return { did: "none", more: false }; }

  const tw = await fetchTwse(target);
  if (!tw) { have[target] = "closed"; await s.setJSON("days", have); log(`${target} closed`); return { did: target, more: true }; }
  let tp = null, tpErr = "";
  try { tp = await fetchTpex(target); } catch (e) { tpErr = String(e.message || e); }
  await s.setJSON(`day/${target}`, { tw, tp: tp || {} });
  const prev = have[target];
  have[target] = tp ? "ok" : `partial:${prev && prev.startsWith("partial") ? Number(prev.split(":")[1]) + 1 : 1}`;
  // 清掉太舊的
  const keep = new Set(wantedDates());
  for (const d of Object.keys(have)) if (!keep.has(d)) { delete have[d]; await s.delete(`day/${d}`); }
  await s.setJSON("days", have);
  log(`${target} twse=${Object.keys(tw).length} tpex=${tp ? Object.keys(tp).length : "ERR " + tpErr}`);
  await build();
  return { did: target, more: true, tpexError: tpErr || undefined };
}

// 連續跑到更新完或時間用完
export async function run(ms, log = console.log) {
  const end = Date.now() + ms, done = [];
  while (Date.now() < end) {
    try {
      const r = await step(log);
      done.push(r.did);
      if (!r.more) break;
    } catch (e) { log("step error " + (e.message || e)); done.push("error: " + (e.message || e)); break; }
    await sleep(2000);
  }
  return done;
}

/* ---------- 組成網頁用的資料 ---------- */
export async function build() {
  const s = store();
  const meta = await s.get("meta", { type: "json" });
  const have = await s.get("days", { type: "json" }) || {};
  const dates = Object.keys(have).filter((d) => have[d] !== "closed").sort().slice(-KEEP_DAYS);
  const days = [];
  for (const d of dates) { const v = await s.get(`day/${d}`, { type: "json" }); if (v) days.push([d, v]); }
  const stocks = [];
  for (const [code, [n, m, g]] of Object.entries(meta?.map || {})) {
    const d = [];
    days.forEach(([, v], i) => {
      const r = (m === "上市" ? v.tw : v.tp)[code];
      if (r) d.push([i, r[0], ...r.slice(1).map((x) => Math.round(x / 1000))]);
    });
    if (d.length >= 2) stocks.push([code, n, m, g, d]);
  }
  const out = { date: dates.at(-1) || "", days: days.map(([d]) => d), status: Object.fromEntries(dates.map((d) => [d, have[d]])), built: new Date().toISOString(), stocks };
  await s.set("combined", JSON.stringify(out));
  return out;
}

export async function combined() { return store().get("combined"); }
