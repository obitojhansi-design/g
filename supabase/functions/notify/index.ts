import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "https://esm.sh/web-push@3.6.7";

const VAPID_PUBLIC_KEY  = Deno.env.get("VAPID_PUBLIC_KEY")!;
const VAPID_PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY")!;
const VAPID_SUBJECT     = Deno.env.get("VAPID_SUBJECT")!;
const WEBHOOK_SECRET    = Deno.env.get("WEBHOOK_SECRET")!;

webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

serve(async (req) => {
  console.log("[notify] invoked", req.method, req.headers.get("x-webhook-secret") ? "secret=present" : "secret=missing");

  if (req.headers.get("x-webhook-secret") !== WEBHOOK_SECRET) {
    console.error("[notify] 401 unauthorized — secret mismatch");
    return new Response("Unauthorized", { status: 401 });
  }

  let payload: any;
  try { payload = await req.json(); }
  catch (e) {
    console.error("[notify] invalid JSON body", e);
    return new Response("Bad request", { status: 400 });
  }

  const note = payload.record;
  if (!note || !note.duo_id || !note.author_id) {
    console.error("[notify] missing record fields", payload);
    return new Response("Bad payload", { status: 400 });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  const { data: duo, error: duoError } = await supabase
    .from("duos")
    .select("player_a, player_b")
    .eq("id", note.duo_id)
    .single();

  if (duoError || !duo) {
    console.error("[notify] duo not found", duoError);
    return new Response("Duo not found", { status: 404 });
  }

  const recipientId = duo.player_a === note.author_id ? duo.player_b : duo.player_a;

  const { data: subs, error: subError } = await supabase
    .from("push_subscriptions")
    .select("endpoint, p256dh, auth")
    .eq("user_id", recipientId);

  if (subError) {
    console.error("[notify] sub query failed", subError);
    return new Response("Sub query failed", { status: 500 });
  }
  if (!subs || subs.length === 0) {
    console.warn("[notify] no subscriptions for", recipientId);
    return new Response(JSON.stringify({ sent: 0, total: 0 }), { status: 200 });
  }

  const pushPayload = JSON.stringify({
    title: "New message",
    body: note.note.slice(0, 100),
    url: "/",
    tag: "goingball-msg",
  });

  const results = await Promise.allSettled(
    subs.map(async (sub) => {
      try {
        const res = await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          pushPayload
        );
        return { ok: true, status: res.statusCode };
      } catch (err: any) {
        const status = err?.statusCode ?? 0;
        console.error(`[notify] push failed status=${status}`, err?.body || err?.message);
        if (status === 404 || status === 410) {
          await supabase.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
        }
        return { ok: false, status };
      }
    })
  );

  const sent = results.filter(r => r.status === "fulfilled" && r.value.ok).length;
  const statuses = results.map(r => (r.status === "fulfilled" ? r.value.status : "rejected"));
  console.log(`[notify] result ${sent}/${subs.length} statuses=`, statuses);

  return new Response(JSON.stringify({ sent, total: subs.length, statuses }), {
    headers: { "Content-Type": "application/json" },
  });
});