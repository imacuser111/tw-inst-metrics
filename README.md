# 台股法人指標

用證交所、櫃買每日公開資料,算出各產業與個股的法人淨買賣比、法人參與率和自訂氣氛值,並列出類股漲跌與成交比重。

- `scripts/update.mjs`:抓資料、存到 `data/`,產生 `public/data.json`
- `.github/workflows/update.yml`:平日收盤後自動跑,並用 GitHub Pages 部署 `public/`
- `public/index.html`:網頁本體

資料是收盤後的日資料,不是盤中即時。氣氛值是自訂指標,算法寫在網頁下方。
