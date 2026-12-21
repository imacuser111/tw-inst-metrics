// 部署成功後在背景把最近 20 個交易日補齊
import { run } from "../lib/core.mjs";
export default {
  async deploySucceeded() { console.log("backfill", await run(12 * 60e3)); },
};
