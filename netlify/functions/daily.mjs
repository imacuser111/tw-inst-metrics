// 平日台北時間 17:00~21:45 每 15 分鐘跑一次(UTC 9~13 點)
import { run } from "../lib/core.mjs";
export default async () => { console.log("daily", await run(22000)); };
export const config = { schedule: "*/15 9-13 * * 1-5" };
