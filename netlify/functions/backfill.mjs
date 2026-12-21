// 部署成功後先跑一步,其餘交給每 5 分鐘的排程
import { run } from "../lib/core.mjs";
export default {
  async deploySucceeded() { console.log("backfill", await run(1)); },
};
