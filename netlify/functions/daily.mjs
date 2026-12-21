// 每 5 分鐘跑一步:缺資料就補一天,資料齊了就只讀一下狀態。
// 當天資料要台北時間 17:00 後才會去抓。
import { run } from "../lib/core.mjs";
export default async () => { console.log("daily", await run(1)); };
export const config = { schedule: "*/5 * * * *" };
