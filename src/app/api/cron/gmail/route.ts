import { overlaySql as sql } from "@/lib/overlay-db";
import { sync } from "@/lib/gmail/sync";
export const maxDuration = 60;
export async function GET(req: Request) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== "Bearer " + process.env.CRON_SECRET)
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  const rows = await sql`SELECT s.* FROM communication_senders s JOIN gmail_sync g ON g.sender_id=s.id
 WHERE g.owner_id=s.owner_user_id AND g.mailbox=lower(s.sender_value) AND s.is_active AND s.provider='gmail'
 AND s.connection_status='connected' AND g.activated_at>=s.connected_at ORDER BY g.checkpoint LIMIT 10`;
  const results = await Promise.allSettled(rows.map(sync));
  const failed = results.filter((r) => r.status === "rejected").length;
  return Response.json(
    { checked: results.length, failed },
    { status: failed ? 503 : 200, headers: { "Cache-Control": "no-store" } },
  );
}
