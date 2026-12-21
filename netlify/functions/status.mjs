import { getStore } from "@netlify/blobs";
export default async () => {
  const s = getStore({ name: "twdata", consistency: "strong" });
  const days = await s.get("days", { type: "json" });
  const meta = await s.getMetadata("meta");
  return Response.json({ days, hasIndustry: !!meta });
};
export const config = { path: "/api/status" };
