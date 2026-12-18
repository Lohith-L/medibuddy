/**
 * emergency-qr edge function
 *
 * Two actions (POST JSON):
 * 1. { action: "sign" }
 *    Requires caller Authorization JWT (verified via supabase.auth.getUser).
 *    Returns { patientId, token } where token = base64url(HMAC-SHA256(patientId, EMERGENCY_QR_SECRET)).slice(0, 22).
 *    No database access.
 *
 * 2. { action: "alert", u, t, lat?, lng? }
 *    Public (deployed with --no-verify-jwt).
 *    Verifies HMAC token t for u in constant time, checks 2-minute rate limit,
 *    and inserts one row into sos_events (option_used: "alert") using service role,
 *    so existing DB triggers fan out caregiver_alerts and FCM push notifications.
 */

import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function b64url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signPatientId(patientId: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(patientId)));
  return b64url(sig).slice(0, 22);
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const secret = Deno.env.get("EMERGENCY_QR_SECRET");
  if (!secret) return json({ error: "Server configuration missing" }, 500);

  let body: {
    action?: string;
    u?: unknown;
    t?: unknown;
    lat?: unknown;
    lng?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

  if (body.action === "sign") {
    const bearer = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    if (!bearer) return json({ error: "Unauthorized" }, 401);

    const { data, error } = await admin.auth.getUser(bearer);
    if (error || !data.user) return json({ error: "Unauthorized" }, 401);

    const patientId = data.user.id;
    const token = await signPatientId(patientId, secret);
    return json({ patientId, token });
  }

  if (body.action === "alert") {
    if (typeof body.u !== "string" || typeof body.t !== "string") {
      return json({ error: "invalid" }, 400);
    }
    const u = body.u.trim();
    const t = body.t.trim();
    if (!u || !t) return json({ error: "invalid" }, 400);

    const expected = await signPatientId(u, secret);
    if (!constantTimeEqual(t, expected)) {
      return json({ error: "invalid" }, 400);
    }

    if (!UUID_RE.test(u)) {
      // Never reveal whether a patient exists
      return json({ ok: true });
    }

    const { data: patient } = await admin
      .from("patients")
      .select("id")
      .or(`user_id.eq.${u},id.eq.${u}`)
      .limit(1)
      .maybeSingle();

    if (!patient) {
      return json({ ok: true });
    }

    // Replicate 2-minute rate limit for active (non-cancelled) SOS events.
    const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const { data: recentActive } = await admin
      .from("sos_events")
      .select("id")
      .eq("patient_id", patient.id)
      .eq("status", "active")
      .gt("created_at", twoMinutesAgo)
      .limit(1)
      .maybeSingle();

    if (recentActive) {
      return json({ ok: true, alreadyNotified: true });
    }

    const hasValidCoords =
      typeof body.lat === "number" &&
      typeof body.lng === "number" &&
      Number.isFinite(body.lat) &&
      Number.isFinite(body.lng) &&
      body.lat >= -90 &&
      body.lat <= 90 &&
      body.lng >= -180 &&
      body.lng <= 180;

    const { error: insertError } = await admin.from("sos_events").insert({
      patient_id: patient.id,
      option_used: "alert",
      latitude: hasValidCoords ? body.lat : null,
      longitude: hasValidCoords ? body.lng : null,
    });

    if (insertError) {
      if (insertError.message?.includes("sos_rate_limited")) {
        return json({ ok: true, alreadyNotified: true });
      }
      return json({ error: "Failed to create alert" }, 500);
    }

    return json({ ok: true });
  }

  return json({ error: "Invalid action" }, 400);
});
