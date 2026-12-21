// 抓證交所、櫃買每日公開資料並解析。

const HEAD = { "User-Agent": "Mozilla/5.0 (tw-inst-metrics)", Accept: "application/json,text/html;q=0.9,*/*;q=0.8" };

export const num = (s) => {
  if (s == null) return 0;
  const n = Number(String(s).replace(/<[^>]*>/g, "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 台北時間
export function tpeNow() { return new Date(Date.now() + 8 * 3600e3); }
export const iso = (d) => d.toISOString().slice(0, 10);

async function getJSON(url, ms = 20000) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { headers: HEAD, signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    console.log(`ok ${Date.now() - t0}ms ${url.split("?")[0]}`);
    return j;
  } catch (e) {
    console.log(`fail ${Date.now() - t0}ms ${url.split("?")[0]} ${e.message || e}`);
    throw e;
  }
}

/* ---------- 類股(產業指數)---------- */
export const sectKey = (n) => String(n).replace(/\s+/g, "").replace(/^櫃買/, "").replace(/(類)?指數$/, "").replace(/類$/, "").replace(/(工業|業)$/, "");
const SKIP = new Set(["電子", "化學生技醫療", "櫃買", "櫃買指數"]);
// MI_INDEX 的「價格指數(臺灣證券交易所)」+ BFIAMU 各類指數成交金額 → { 名稱: [漲跌%, 成交金額(元)] }
export function parseTwseSect(quotes, bfiamu) {
  const out = {};
  const it = (quotes.tables || []).find((t) => /價格指數\(臺灣證券交易所\)/.test(t.title || "") && (t.fields || []).includes("漲跌百分比(%)"));
  const pct = {};
  if (it) {
    const f = it.fields, ni = f.indexOf("指數"), si = f.indexOf("漲跌(+/-)"), pi = f.indexOf("漲跌百分比(%)");
    for (const r of it.data || []) {
      let p = num(r[pi]);
      if (p > 0 && /-/.test(String(r[si]).replace(/<[^>]*>/g, ""))) p = -p;
      pct[sectKey(r[ni])] = p;
    }
  }
  if (bfiamu?.stat === "OK") {
    const f = bfiamu.fields || [], ni = f.indexOf("分類指數名稱"), vi = f.indexOf("成交金額");
    for (const r of bfiamu.data || []) {
      const k = sectKey(r[ni]);
      if (!k || SKIP.has(k)) continue;
      out[k] = [pct[k] ?? null, num(r[vi])];
    }
  }
  return out;
}
// 櫃買 sectinx(類股指數)+ sectRatio(類股成交比重)
export function parseTpexSect(inx, ratio) {
  const out = {}, pct = {};
  for (const r of (inx?.tables || [])[0]?.data || []) {
    const close = num(r[1]), ch = num(r[2]);
    if (close && close - ch) pct[sectKey(r[0])] = (ch / (close - ch)) * 100;
  }
  for (const r of (ratio?.tables || [])[0]?.data || []) {
    const k = sectKey(r[0]);
    if (!k || SKIP.has(k) || /合計|總計/.test(k)) continue;
    out[k] = [pct[k] ?? null, num(r[1])];
  }
  return out;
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
    // [收盤, 成交股數, 外資買, 外資賣, 投信買, 投信賣, 自營買, 自營賣, 開盤, 最高, 最低]
    out[String(r[qi("證券代號")]).trim()] = [close, num(r[qi("成交股數")]), 0, 0, 0, 0, 0, 0, num(r[qi("開盤價")]) || close, num(r[qi("最高價")]) || close, num(r[qi("最低價")]) || close];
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
export async function fetchTwse(ymd) {
  const d = ymd.replace(/-/g, "");
  const quotes = await getJSON(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${d}&type=ALLBUT0999&response=json`);
  if (quotes.stat && quotes.stat !== "OK") return null;
  await sleep(800);
  const t86 = await getJSON(`https://www.twse.com.tw/rwd/zh/fund/T86?date=${d}&selectType=ALLBUT0999&response=json`);
  const stocks = parseTwse(quotes, t86);
  if (!stocks) return null;
  let sect = {};
  try {
    await sleep(800);
    sect = parseTwseSect(quotes, await getJSON(`https://www.twse.com.tw/rwd/zh/afterTrading/BFIAMU?date=${d}&response=json`));
  } catch (e) { console.log("twse sect", e.message); }
  return { stocks, sect };
}

/* ---------- 櫃買(上櫃) ---------- */
export function parseTpex(quotes, insti) {
  const qt = (quotes.tables || [])[0];
  if (!qt?.data?.length) return null;
  const f = qt.fields || [];
  const ci = f.findIndex((x) => /收盤/.test(x)), vi = f.findIndex((x) => /成交股數/.test(x));
  const oi = f.findIndex((x) => /開盤/.test(x)), hi = f.findIndex((x) => /最高/.test(x)), li = f.findIndex((x) => /最低/.test(x));
  const out = {};
  for (const r of qt.data) {
    const close = num(r[ci >= 0 ? ci : 2]);
    if (!close) continue;
    out[String(r[0]).trim()] = [close, num(r[vi >= 0 ? vi : 8]), 0, 0, 0, 0, 0, 0,
      num(r[oi >= 0 ? oi : 4]) || close, num(r[hi >= 0 ? hi : 5]) || close, num(r[li >= 0 ? li : 6]) || close];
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
// 櫃買網站有時很慢,失敗就等一下再試一次
async function getJSON2(url, ms) {
  try { return await getJSON(url, ms); } catch { await sleep(5000); return getJSON(url, ms); }
}
export async function fetchTpex(ymd) {
  const d = ymd.replace(/-/g, "/");
  const quotes = await getJSON2(`https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date=${d}&response=json`, 30000);
  await sleep(800);
  const insti = await getJSON2(`https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date=${d}&response=json`, 30000);
  const stocks = parseTpex(quotes, insti);
  let sect = {};
  try {
    await sleep(800);
    const inx = await getJSON2(`https://www.tpex.org.tw/www/zh-tw/indexInfo/sectinx?date=${d}&response=json`, 30000);
    await sleep(800);
    sect = parseTpexSect(inx, await getJSON2(`https://www.tpex.org.tw/www/zh-tw/afterTrading/sectRatio?date=${d}&response=json`, 30000));
  } catch (e) { console.log("tpex sect", e.message); }
  return stocks && { stocks, sect };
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
export async function fetchIndustry() {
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

