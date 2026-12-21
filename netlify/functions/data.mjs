import { combined } from "../lib/core.mjs";
export default async () => {
  const body = await combined();
  if (!body) return Response.json({ error: "資料還在第一次下載中" }, { status: 503 });
  return new Response(body, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" } });
};
export const config = { path: "/api/data" };
