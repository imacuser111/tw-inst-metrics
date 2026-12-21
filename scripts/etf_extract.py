"""讀開源爬蟲 TWActiveETFCrawler 產生的 SQLite,算出每檔股票「主動式 ETF 持股張數的日增減」。

用法:python3 scripts/etf_extract.py <etf_holdings.db> <data/etf/snap.json> <data/etf.json>

snap.json 保存每檔 ETF 最近兩個持股日的快照({股票代號: 股數}),
etf.json 給網頁用:{持股日: {n, etfs, d: {股票代號: [加碼張數, 減碼張數]}}},最近 6 個持股日。
"""
import json, re, sqlite3, sys
from collections import defaultdict
from pathlib import Path

db, snap_path, out_path = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])
snap = json.loads(snap_path.read_text()) if snap_path.exists() else {}

con = sqlite3.connect(db)
rows = con.execute("SELECT etf_code, stock_code, shares, date FROM holdings").fetchall()
by = defaultdict(lambda: defaultdict(dict))  # etf -> date -> {stock: shares}
for etf, code, shares, date in rows:
    code = str(code or "").strip()
    if not re.fullmatch(r"\d{4}", code):  # 只算台股普通股(4 碼),跳過現金、期貨、債券
        continue
    d = str(date)[:10].replace("/", "-")
    by[etf][d][code] = by[etf][d].get(code, 0) + float(shares or 0)

# 合併進快照,每檔 ETF 只留最近 7 個持股日
for etf, dates in by.items():
    cur = dict(snap.get(etf, []))
    cur.update(dates)
    snap[etf] = sorted(cur.items())[-7:]

# 每檔 ETF 拿相鄰兩個持股日相減,記在較新的那天
days = defaultdict(lambda: {"etfs": [], "d": defaultdict(lambda: [0.0, 0.0])})
for etf, v in sorted(snap.items()):
    for (_, a), (t, b) in zip(v, v[1:]):
        day = days[t]
        day["etfs"].append(etf)
        for code in set(a) | set(b):
            x = (b.get(code, 0) - a.get(code, 0)) / 1000  # 股 → 張
            if x > 0: day["d"][code][0] += x
            elif x < 0: day["d"][code][1] -= x

snap_path.parent.mkdir(parents=True, exist_ok=True)
snap_path.write_text(json.dumps(snap, ensure_ascii=False, separators=(",", ":")))
keep = sorted(days)[-6:]
out = {t: {"n": len(days[t]["etfs"]), "etfs": days[t]["etfs"],
           "d": {c: [round(b, 1), round(x, 1)] for c, (b, x) in sorted(days[t]["d"].items()) if b or x}} for t in keep}
out_path.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
for t in keep:
    print(f"持股日 {t}:{out[t]['n']} 檔 ETF 可比前一日,{len(out[t]['d'])} 檔股票有增減")
