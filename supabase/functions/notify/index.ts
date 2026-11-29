import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import webpush from 'https://esm.sh/web-push@3.6.7' // Deno-compatible fork

// Load secrets
const VAPID_PUBLIC_KEY = Deno.env.get('BB2V_StlixGbhjTjwNHEUybN33VypcfJP_p5TYYtq8178WRobMAIRUhTCGGROn7_2rveyroQ4z9XllVo8b8v2_c')!
const VAPID_PRIVATE_KEY = Deno.env.get('-sI-ufN--RfQhNpNGjPA3CO5mha1ahjHAqMw8HazTWE')!
const VAPID_SUBJECT = Deno.env.get('VAPID_SUBJECT')!
const WEBHOOK_SECRET = Deno.env.get('33c8134105781b1e39d8b91a90ebe2d0680d425f3c713bdd3b6035a503dba42b')!

// Configure web-push
webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)

serve(async (req) => {
  // 1. Security: Verify the request came from our webhook
  if (req.headers.get('x-webhook-secret') !== WEBHOOK_SECRET) {
    return new Response('Unauthorized', { status: 401 })
  }

  const payload = await req.json()
  const note = payload.record // The new row inserted into run_notes

  // 2. Create a Supabase client with service role (bypasses RLS)
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  )

  // 3. Find the recipient (the other person in the duo)
  const { data: duo, error: duoError } = await supabase
    .from('duos')
    .select('player_a, player_b')
    .eq('id', note.duo_id)
    .single()

  if (duoError || !duo) {
    return new Response('Duo not found', { status: 404 })
  }

  const recipientId = duo.player_a === note.author_id ? duo.player_b : duo.player_a

  // 4. Get the recipient's push subscriptions
  const { data: subs, error: subError } = await supabase
    .from('push_subscriptions')
    .select('endpoint, p256dh, auth')
    .eq('user_id', recipientId)

  if (subError || !subs || subs.length === 0) {
    return new Response('No subscriptions for recipient', { status: 200 })
  }

  // 5. Send the push notification to every subscription
  const pushPayload = JSON.stringify({
    title: 'New message',
    body: note.note.slice(0, 100), // Preview of the message
    url: '/' // Or a deep link if you have routing
  })

  const results = await Promise.allSettled(
    subs.map(sub =>
      webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth }
        },
        pushPayload
      )
    )
  )

  const sent = results.filter(r => r.status === 'fulfilled').length
  console.log(`Push sent to ${sent}/${subs.length} subscriptions.`)

  return new Response(JSON.stringify({ sent, total: subs.length }), {
    headers: { 'Content-Type': 'application/json' }
  })
})