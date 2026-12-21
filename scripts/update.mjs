// GitHub Actions 每天跑:補齊最近 60 個交易日的證交所、櫃買資料,產生 public/data.json(最近 30 天)與 public/s/代號.json(每檔 60 天)
// 用法:node scripts/update.mjs
import { readFile, writeFile, mkdir, rm, appendFile } from "node:fs/promises";
const T0 = Date.now(), BUDGET = 30 * 60e3; // 每次最多抓 30 分鐘,先存檔,剩下的下一輪繼續
import { fetchTwse, fetchTpex, fetchIndustry, tpeNow, iso } from "./lib.mjs";

const KEEP_DAYS = 30; // 首頁資料用的天數(氣氛值的平滑要 30 天才夠準)
const HIST_DAYS = 60; // 個股歷史保留的天數
const DATA = new URL("../data/", import.meta.url);
const OUT = new URL("../public/data.json", import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJSON = async (u, d) => { try { return JSON.parse(await readFile(u, "utf8")); } catch { return d; } };
const writeJSON = (u, v) => writeFile(u, JSON.stringify(v));

function wantedDates() {
  const now = tpeNow(), out = [];
  const after = now.getUTCHours() * 60 + now.getUTCMinutes() >= 17 * 60; // 17:00 後才抓當天
  for (let i = after ? 0 : 1; out.length < 100 && i < 150; i++) {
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
  // 舊格式(沒有開高低)的日子要重抓
  const stale = new Set();
  for (const d of Object.keys(have)) {
    if (have[d] === "closed") continue;
    const v = await readJSON(new URL(`days/${d}.json`, DATA), null);
    const row = v && Object.values(v.tw || {})[0];
    if (!row || row.length < 11) stale.add(d);
  }
  let fetched = 0, twseFail = 0;
  for (let loop = 0; loop < 100; loop++) {
    let trading = 0, target = null;
    for (const d of wantedDates()) {
      if (trading >= HIST_DAYS + 1) break;
      const st = stale.has(d) ? undefined : have[d];
      if (st === "ok") { trading++; continue; }
      if (st === "closed") continue;
      if (st && st.startsWith("partial") && Number(st.split(":")[1]) >= 3) { trading++; continue; }
      if (st && st.startsWith("partial") && st.endsWith("tried")) { trading++; continue; } // 這次已重試過
      target = d; break;
    }
    if (!target) break;
    if (Date.now() - T0 > BUDGET) {
      console.log("這次時間到,先存檔,剩下的日期下一輪繼續");
      if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, "more=true\n");
      break;
    }
    let tpErr = "";
    let twr;
    try {
      twr = await fetchTwse(target);
    } catch (e) {
      console.log(`${target} 證交所失敗:${e.message}`);
      stale.delete(target);
      if (++twseFail >= 2) break;
      await sleep(5000); continue;
    }
    stale.delete(target);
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
  const all = Object.keys(have).filter((d) => have[d] !== "closed").sort().slice(-HIST_DAYS);
  const hist = [];
  for (const d of all) { const v = await readJSON(new URL(`days/${d}.json`, DATA), null); if (v) hist.push([d, v]); }
  const days = hist.slice(-KEEP_DAYS), dates = days.map(([d]) => d);
  const lots = (x) => Math.round((x || 0) / 1000);
  const stocks = [];
  const SDIR = new URL("../public/s/", import.meta.url);
  await rm(SDIR, { recursive: true, force: true });
  await mkdir(SDIR, { recursive: true });
  for (const [code, [n, m, g]] of Object.entries(meta.map)) {
    const row = (v) => (m === "上市" ? v.tw : v.tp)[code];
    const d = [];
    days.forEach(([, v], i) => {
      const r = row(v);
      if (!r) return;
      const e = [i, r[0], ...r.slice(1, 8).map(lots)];
      if (i === days.length - 1) e.push(r[8] ?? r[0], r[9] ?? r[0], r[10] ?? r[0]); // 最後一天附開高低
      d.push(e);
    });
    if (d.length >= 2) stocks.push([code, n, m, g, d]);
    // 個股歷史:[日期, 開, 高, 低, 收, 量(張), 外資, 投信, 自營](法人為買賣超張數)
    const h = [];
    for (const [t, v] of hist) {
      const r = row(v);
      if (r) h.push([t, r[8] ?? r[0], r[9] ?? r[0], r[10] ?? r[0], r[0], lots(r[1]), lots(r[2] - r[3]), lots(r[4] - r[5]), lots(r[6] - r[7])]);
    }
    if (h.length) await writeJSON(new URL(`${code}.json`, SDIR), { d: h });
  }
  // 給 Cloudflare 即時中繼用:代號、市場、產業、權重(收盤價 × 平均張數)
  const meta2 = stocks.map(([c, , m, g, d]) => {
    const L = d.at(-1), av = d.reduce((a, x) => a + x[2], 0) / d.length;
    return [c, m === "上市" ? "tse" : "otc", g, Math.round(L[1] * av), Math.round(av)];
  });
  await writeJSON(new URL("../public/meta.json", import.meta.url), { date: days.at(-1)?.[0] || "", codes: meta2 });
  const sect = days.slice(-2).map(([d, v]) => ({ date: d, ...(v.sect || {}) }));
  const out = { date: days.at(-1)?.[0] || "", days: days.map(([d]) => d), sect, status: Object.fromEntries(dates.map((d) => [d, have[d]])), built: new Date().toISOString(), stocks };
  // 主動式 ETF 持股增減(由 etf.yml 的開源爬蟲產生),沒有就略過
  out.etf = await readJSON(new URL("etf.json", DATA), {});
  await mkdir(new URL(".", OUT), { recursive: true });
  await writeJSON(OUT, out);
  console.log(`data.json:${stocks.length} 檔,${days.length} 個交易日,最新 ${out.date};個股歷史 ${hist.length} 天`);
}

main().catch((e) => { console.error(e); process.exit(1); });
