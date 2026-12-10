// Sends an email when a reading has out-of-range values.
// Triggered by a Database Webhook on public.readings (INSERT and UPDATE).
// Secrets required: GMAIL_USER, GMAIL_APP_PASSWORD (Google "App password").
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";

const LOW = ["¼", "Empty"];
Deno.serve(async (req) => {
  const payload = await req.json();
  const rec = payload.record, old = payload.old_record;
  if (!rec) return new Response("no record");
  if (payload.type === "UPDATE" && JSON.stringify(old?.vals) === JSON.stringify(rec.vals)) return new Response("unchanged");

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const [p, r, f, b] = await Promise.all([
    sb.from("parameters").select("*").order("sort"),
    sb.from("alert_recipients").select("email"),
    sb.from("facilities").select("name").eq("id", rec.facility_id).single(),
    sb.from("bodies").select("name").eq("id", rec.body_id).single(),
  ]);
  const to = (r.data ?? []).map((x: { email: string }) => x.email);
  if (!to.length) return new Response("no recipients");

  const lines: string[] = [];
  for (const prm of p.data ?? []) {
    const v = rec.vals?.[prm.key];
    if (v == null || v === "" || v === "N/A") continue;
    if (prm.kind === "level") { if (LOW.includes(v)) lines.push(`${prm.label} level: ${v} (low)`); continue; }
    const n = parseFloat(v); if (isNaN(n)) continue;
    if (prm.min_val != null && n < prm.min_val) lines.push(`${prm.label}: ${n} ${prm.unit} (below ${prm.min_val})`);
    else if (prm.max_val != null && n > prm.max_val) lines.push(`${prm.label}: ${n} ${prm.unit} (above ${prm.max_val})`);
  }
  if (!lines.length) return new Response("in range");

  const user = Deno.env.get("GMAIL_USER")!;
  const client = new SMTPClient({ connection: { hostname: "smtp.gmail.com", port: 465, tls: true, auth: { username: user, password: Deno.env.get("GMAIL_APP_PASSWORD")! } } });
  await client.send({
    from: user, to,
    subject: `Out-of-range reading — ${f.data?.name} / ${b.data?.name}`,
    content: `Facility: ${f.data?.name}\nBody of water: ${b.data?.name}\nDate: ${rec.reading_date}  ${rec.shift} ${rec.sample_time}\nStaff: ${rec.initials ?? ""}\n\n${lines.join("\n")}\n\nNotes: ${rec.notes ?? ""}\n\nNotify the supervisor and take the required corrective action.`,
  });
  await client.close();
  return new Response("sent");
});
