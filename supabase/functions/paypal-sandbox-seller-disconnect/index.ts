// Sandbox seller disconnect: marks the caller's sandbox seller connection
// disconnected after explicit confirmation. The UI must show the PayPal
// disconnect disclaimer verbatim before calling this function
// (confirm_disconnect: true). Admin-only; sandbox environment only.

import { PAYPAL_DISCONNECT_DISCLAIMER } from "../_shared/sandbox-seller-status.ts";

const SITE_URL = "https://starrisebyfament.com";
const ALLOWED_ORIGINS = new Set([
  SITE_URL,
  "https://www.starrisebyfament.com",
  "https://zostreet.github.io",
]);

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

Deno.serve(async (request: Request) => {
  const cors = corsHeaders(request);
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405, cors);

  try {
    requireSandbox();
    const user = await requireAdmin(request);
    const body = await request.json().catch(() => null);
    if (body?.confirm_disconnect !== true) {
      throw new HttpError(400, PAYPAL_DISCONNECT_DISCLAIMER);
    }

    const account = await readSandboxAccount(user.id);
    if (!account) {
      return json({
        success: true,
        environment: "sandbox",
        disconnected: false,
        message: "No sandbox seller account is connected.",
      }, 200, cors);
    }

    const now = new Date().toISOString();
    await patchSandboxAccount(user.id, {
      account_status: "disconnected",
      consent_granted: false,
      capabilities_verified: false,
      payments_receivable: false,
      updated_at: now,
    });

    return json({
      success: true,
      environment: "sandbox",
      disconnected: true,
      message: "Your PayPal sandbox seller account has been disconnected from StarRise. You can reconnect at any time.",
      disconnected_at: now,
    }, 200, cors);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Unexpected error";
    console.error("PayPal sandbox seller disconnect error", status, message);
    return json({
      success: false,
      error: status >= 500 ? "Unable to disconnect the sandbox seller." : message,
    }, status, cors);
  }
});

function requireSandbox() {
  if ((Deno.env.get("PAYPAL_ENVIRONMENT") || "").toLowerCase() !== "sandbox") {
    throw new HttpError(409, "PayPal sandbox seller disconnect is disabled outside sandbox mode.");
  }
}

async function requireAdmin(request: Request) {
  const authorization = request.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) throw new HttpError(401, "Unauthorized");

  const supabaseUrl = requiredEnv("SUPABASE_URL");
  const serviceKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
  const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { Authorization: authorization, apikey: serviceKey },
  });
  if (!userResponse.ok) throw new HttpError(401, "Unauthorized");

  const user = await userResponse.json();
  if (!user?.id || user?.is_anonymous === true) throw new HttpError(401, "Unauthorized");

  const adminResponse = await fetch(
    `${supabaseUrl}/rest/v1/platform_admins?user_id=eq.${encodeURIComponent(user.id)}&select=user_id`,
    { headers: serviceHeaders(serviceKey) },
  );
  const admins = await adminResponse.json().catch(() => null);
  if (!adminResponse.ok) throw new Error("Administrator lookup failed");
  if (!Array.isArray(admins) || !admins.length) {
    throw new HttpError(403, "Administrator access required");
  }
  return user as { id: string };
}

async function readSandboxAccount(userId: string) {
  const supabaseUrl = requiredEnv("SUPABASE_URL");
  const serviceKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(
    `${supabaseUrl}/rest/v1/paypal_connected_accounts?user_id=eq.${encodeURIComponent(userId)}&environment=eq.sandbox&select=*&limit=1`,
    { headers: serviceHeaders(serviceKey) },
  );
  const rows = await response.json().catch(() => null);
  if (!response.ok) throw new Error("Seller account lookup failed");
  return Array.isArray(rows) ? rows[0] ?? null : null;
}

async function patchSandboxAccount(userId: string, fields: Record<string, unknown>) {
  const supabaseUrl = requiredEnv("SUPABASE_URL");
  const serviceKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(
    `${supabaseUrl}/rest/v1/paypal_connected_accounts?user_id=eq.${encodeURIComponent(userId)}&environment=eq.sandbox`,
    {
      method: "PATCH",
      headers: {
        ...serviceHeaders(serviceKey),
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify(fields),
    },
  );
  if (!response.ok) {
    console.error("Sandbox seller disconnect patch failed", response.status);
    throw new Error("StarRise could not record the sandbox seller disconnect");
  }
}

function corsHeaders(request: Request) {
  const origin = request.headers.get("Origin") || "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : SITE_URL,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

function serviceHeaders(key: string) {
  return { Authorization: `Bearer ${key}`, apikey: key };
}

function requiredEnv(name: string) {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`Missing server configuration: ${name}`);
  return value;
}

function json(body: unknown, status: number, cors: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
