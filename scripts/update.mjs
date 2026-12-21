// GitHub Actions 每天跑:補齊最近 20 個交易日的證交所、櫃買資料,產生 public/data.json
// 用法:node scripts/update.mjs
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { fetchTwse, fetchTpex, fetchIndustry, tpeNow, iso } from "./lib.mjs";

const KEEP_DAYS = 20;
const DATA = new URL("../data/", import.meta.url);
const OUT = new URL("../public/data.json", import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJSON = async (u, d) => { try { return JSON.parse(await readFile(u, "utf8")); } catch { return d; } };
const writeJSON = (u, v) => writeFile(u, JSON.stringify(v));

function wantedDates() {
  const now = tpeNow(), out = [];
  const after = now.getUTCHours() * 60 + now.getUTCMinutes() >= 17 * 60; // 17:00 後才抓當天
  for (let i = after ? 0 : 1; out.length < 40 && i < 60; i++) {
    const d = new Date(now.getTime() - i * 864e5), w = d.getUTCDay();
    if (w > 0 && w < 6) out.push(iso(d));
  }
  return out; // 新到舊
}

async function main() {
  await mkdir(new URL("days/", DATA), { recursive: true });
  let meta = await readJSON(new URL("meta.json", DATA), null);
  if (!meta || Date.now() - meta.updated > 7 * 864e5) {
    meta = { updated: Date.now(), map: await fetchIndustry() };
    await writeJSON(new URL("meta.json", DATA), meta);
    console.log(`產業清單 ${Object.keys(meta.map).length} 檔`);
  }
  const daysUrl = new URL("days.json", DATA);
  const have = await readJSON(daysUrl, {}); // date -> ok | closed | partial:n
  let fetched = 0, twseFail = 0;
  for (let loop = 0; loop < 30; loop++) {
    let trading = 0, target = null;
    for (const d of wantedDates()) {
      if (trading >= KEEP_DAYS + 1) break;
      const st = have[d];
      if (st === "ok") { trading++; continue; }
      if (st === "closed") continue;
      if (st && st.startsWith("partial") && Number(st.split(":")[1]) >= 3) { trading++; continue; }
      if (st && st.startsWith("partial") && st.endsWith("tried")) { trading++; continue; } // 這次已重試過
      target = d; break;
    }
    if (!target) break;
    let tpErr = "";
    let twr;
    try {
      twr = await fetchTwse(target);
    } catch (e) {
      console.log(`${target} 證交所失敗:${e.message}`);
      if (++twseFail >= 2) break;
      await sleep(5000); continue;
    }
    if (!twr) { have[target] = "closed"; console.log(`${target} 休市`); await writeJSON(daysUrl, have); continue; }
    const tpr = await fetchTpex(target).catch((e) => { tpErr = String(e.message || e); return null; });
    const tp = tpr?.stocks || null;
    await writeJSON(new URL(`days/${target}.json`, DATA), { tw: twr.stocks, tp: tp || {}, sect: { 上市: twr.sect, 上櫃: tpr?.sect || {} } });
    const prev = have[target];
    const n = prev && prev.startsWith("partial") ? Number(prev.split(":")[1]) + 1 : 1;
    have[target] = tp ? "ok" : `partial:${n}:tried`;
    await writeJSON(daysUrl, have);
    fetched++;
    console.log(`${target} 上市 ${Object.keys(twr.stocks).length} 檔 類股 ${Object.keys(twr.sect).length};上櫃 ${tp ? Object.keys(tp).length + " 檔 類股 " + Object.keys(tpr.sect).length : "失敗 " + tpErr}`);
    await sleep(3000);
  }
  // 清掉「本次已試」標記與過期資料
  const keep = new Set(wantedDates());
  for (const d of Object.keys(have)) {
    if (typeof have[d] === "string") have[d] = have[d].replace(/:tried$/, "");
    if (!keep.has(d)) { delete have[d]; await rm(new URL(`days/${d}.json`, DATA), { force: true }); }
  }
  await writeJSON(daysUrl, have);
  await build(meta, have);
  console.log(`這次抓了 ${fetched} 天`);
}

async function build(meta, have) {
  const dates = Object.keys(have).filter((d) => have[d] !== "closed").sort().slice(-KEEP_DAYS);
  const days = [];
  for (const d of dates) { const v = await readJSON(new URL(`days/${d}.json`, DATA), null); if (v) days.push([d, v]); }
  const stocks = [];
  for (const [code, [n, m, g]] of Object.entries(meta.map)) {
    const d = [];
    days.forEach(([, v], i) => {
      const r = (m === "上市" ? v.tw : v.tp)[code];
      if (r) d.push([i, r[0], ...r.slice(1).map((x) => Math.round(x / 1000))]);
    });
    if (d.length >= 2) stocks.push([code, n, m, g, d]);
  }
  const sect = days.slice(-2).map(([d, v]) => ({ date: d, ...(v.sect || {}) }));
  const out = { date: days.at(-1)?.[0] || "", days: days.map(([d]) => d), sect, status: Object.fromEntries(dates.map((d) => [d, have[d]])), built: new Date().toISOString(), stocks };
  await mkdir(new URL(".", OUT), { recursive: true });
  await writeJSON(OUT, out);
  console.log(`data.json:${stocks.length} 檔,${days.length} 個交易日,最新 ${out.date}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
