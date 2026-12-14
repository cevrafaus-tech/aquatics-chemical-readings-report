// Sends an alert email for out-of-range readings.
// Called FROM THE APP (supabase.functions.invoke) after a reading is saved: body {reading_id}
// Admin "Send test email" button calls it with body {test:true}.
// Secrets required: GMAIL_USER, GMAIL_APP_PASSWORD (Google "App password", 16 letters, NO spaces).
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided automatically.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const LOW = ["¼", "Empty"];
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function send(to: string[], subject: string, content: string) {
  const user = Deno.env.get("GMAIL_USER");
  const pass = (Deno.env.get("GMAIL_APP_PASSWORD") ?? "").replace(/\s+/g, "");
  if (!user || !pass) throw new Error("Secrets GMAIL_USER / GMAIL_APP_PASSWORD are not set in Supabase > Edge Functions > Secrets.");
  const client = new SMTPClient({
    connection: { hostname: "smtp.gmail.com", port: 465, tls: true, auth: { username: user.trim(), password: pass } },
  });
  try {
    await client.send({ from: user.trim(), to, subject, content });
  } finally {
    try { await client.close(); } catch (_) { /* ignore */ }
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const auth = req.headers.get("Authorization") ?? "";
    // 1) who is calling? must be an approved user
    const caller = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
    const { data: u } = await caller.auth.getUser();
    if (!u?.user) return json({ error: "Not signed in." }, 401);
    const sb = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: me } = await sb.from("profiles").select("status,role").eq("id", u.user.id).single();
    if (me?.status !== "approved") return json({ error: "Account not approved." }, 403);

    const body = await req.json().catch(() => ({}));
    const { data: rcp, error: e1 } = await sb.from("alert_recipients").select("email");
    if (e1) return json({ error: "Reading recipients failed: " + e1.message }, 500);
    const to = (rcp ?? []).map((x: { email: string }) => x.email);

    if (body.test) {
      if (me.role !== "admin") return json({ error: "Only admins can send a test." }, 403);
      if (!to.length) return json({ error: "No recipients yet. Add an email in Admin > Alert emails first." }, 400);
      await send(to, "Test - Aquatics Chemical Readings alert", "This is a test email from the Aquatics Chemical Readings Report app.\nIf you received it, out-of-range alerts are working.");
      return json({ message: "Test email sent to " + to.join(", ") });
    }

    if (!body.reading_id) return json({ error: "reading_id missing" }, 400);
    const { data: rec, error: e2 } = await sb.from("readings").select("*").eq("id", body.reading_id).single();
    if (e2 || !rec) return json({ error: "Reading not found: " + (e2?.message ?? "") }, 404);
    if (!to.length) return json({ message: "No recipients configured." });

    const [p, f, b, ov] = await Promise.all([
      sb.from("parameters").select("*").order("sort"),
      sb.from("facilities").select("name").eq("id", rec.facility_id).single(),
      sb.from("bodies").select("name").eq("id", rec.body_id).single(),
      sb.from("range_overrides").select("*").eq("facility_id", rec.facility_id),
    ]);
    // range priority: body-of-water override > facility override > global default
    const ovs = ov.data ?? [];
    const lines: string[] = [];
    for (const base of p.data ?? []) {
      const o = ovs.find((x: any) => x.param_key === base.key && x.body_id === rec.body_id) ??
        ovs.find((x: any) => x.param_key === base.key && x.body_id == null);
      const prm = o ? { ...base, min_val: o.min_val, max_val: o.max_val } : base;
      const v = rec.vals?.[prm.key];
      if (v == null || v === "" || v === "N/A") continue;
      if (prm.kind === "level") { if (LOW.includes(v)) lines.push(`${prm.label} level: ${v} (low)`); continue; }
      const n = parseFloat(v); if (isNaN(n)) continue;
      if (prm.min_val != null && n < prm.min_val) lines.push(`${prm.label}: ${n} ${prm.unit ?? ""} (below ${prm.min_val})`);
      else if (prm.max_val != null && n > prm.max_val) lines.push(`${prm.label}: ${n} ${prm.unit ?? ""} (above ${prm.max_val})`);
    }
    if (!lines.length) return json({ message: "All values in range." });

    await send(
      to,
      `ALERT: out-of-range reading - ${f.data?.name} / ${b.data?.name}`,
      `Facility: ${f.data?.name}\nBody of water: ${b.data?.name}\nDate: ${rec.reading_date}  ${rec.shift} ${rec.sample_time}\nStaff: ${rec.staff_name ?? ""} ${rec.initials ?? ""}\n\n${lines.join("\n")}\n\nNotes: ${rec.notes ?? ""}\n\nNotify the supervisor and take the required corrective action.`,
    );
    return json({ message: "Alert sent to " + to.join(", ") });
  } catch (err) {
    console.error("alert-email failed:", err);
    return json({ error: String((err as Error)?.message ?? err) }, 500);
  }
});
