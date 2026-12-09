// Sandbox seller connection check: reads the caller's sandbox seller record,
// asks PayPal (merchant-integrations) whether that seller finished onboarding,
// stores the verified state, and returns it with the PayPal debug ID. This is
// the sandbox counterpart of the live seller-status refresh, which only
// handles live accounts. Admin-only; sandbox environment only.

import { sandboxSellerState } from "../_shared/sandbox-seller-status.ts";

const PAYPAL_SANDBOX = "https://api-m.sandbox.paypal.com";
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
    const account = await readSandboxAccount(user.id);
    const trackingId = account?.tracking_id || validTrackingId(body?.tracking_id);

    if (!trackingId) {
      return json({
        success: true,
        environment: "sandbox",
        seller_status: "not_started",
        merchant_id: null,
        payments_receivable: false,
        primary_email_confirmed: false,
        consent_granted: false,
        ready: false,
        debug_id: null,
        message: "No sandbox seller referral has been created for this account yet.",
      }, 200, cors);
    }

    const partnerMerchantId = await resolvePartnerMerchantId();
    if (!partnerMerchantId) {
      throw new HttpError(503, "Sandbox partner merchant ID is not configured.");
    }

    const accessToken = await getPayPalAccessToken();
    const clientId = requiredEnv("PAYPAL_CLIENT_ID");
    const attributionId = Deno.env.get("PAYPAL_PARTNER_ATTRIBUTION_ID")?.trim();

    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    };
    headers["PayPal-Partner-Attribution-ID"] = attributionId || "FAMEMT_SP_PPCP";

    // Account-status validation per PayPal engineering feedback: use the
    // /merchant-integrations/{merchant_id} path form once the merchant ID
    // is known; tracking_id lookup until then.
    const knownMerchantId = typeof account?.paypal_merchant_id === "string" && /^[A-Z0-9]{8,30}$/.test(account.paypal_merchant_id)
      ? account.paypal_merchant_id : null;
    const path = knownMerchantId
      ? `/v1/customer/partners/${encodeURIComponent(partnerMerchantId)}/merchant-integrations/${encodeURIComponent(knownMerchantId)}`
      : `/v1/customer/partners/${encodeURIComponent(partnerMerchantId)}/merchant-integrations?tracking_id=${encodeURIComponent(trackingId)}`;
    const paypalResponse = await fetch(`${PAYPAL_SANDBOX}${path}`, { method: "GET", headers });
    const remote = await paypalResponse.json().catch(() => null);
    const debugId = paypalResponse.headers.get("PayPal-Debug-Id") ||
      (typeof remote?.debug_id === "string" ? remote.debug_id : null);

    if (!paypalResponse.ok && paypalResponse.status !== 404) {
      console.error("PayPal merchant-integrations failed", paypalResponse.status, remote?.name, debugId);
      throw new HttpError(502, "PayPal could not report the sandbox seller status.");
    }

    // A 404 means PayPal has no merchant for this tracking ID yet (onboarding
    // not completed). Report pending rather than failing.
    const state = sandboxSellerState(paypalResponse.ok ? remote : {}, clientId);
    if (remote?.tracking_id && remote.tracking_id !== trackingId) {
      throw new HttpError(409, "PayPal returned a different seller connection.");
    }

    const now = new Date().toISOString();
    await upsertSandboxAccount(user.id, trackingId, {
      paypal_merchant_id: state.merchantId,
      payments_receivable: state.paymentsReceivable,
      primary_email_confirmed: state.primaryEmailConfirmed,
      consent_granted: state.consentGranted,
      capabilities_verified: state.capabilitiesVerified,
      granted_scopes: state.grantedScopes,
      account_status: state.accountStatus,
      last_verified_at: now,
      updated_at: now,
    });

    return json({
      success: true,
      environment: "sandbox",
      seller_status: state.accountStatus,
      merchant_id: state.merchantId,
      payments_receivable: state.paymentsReceivable,
      primary_email_confirmed: state.primaryEmailConfirmed,
      consent_granted: state.consentGranted,
      permissions: {
        payment: state.permissions.payment,
        refund: state.permissions.refund,
        platform_fee: state.permissions.platformFee,
      },
      ready: state.ready,
      validation: state.validation,
      attention_messages: state.attentionMessages,
      debug_id: debugId,
      checked_at: now,
    }, 200, cors);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Unexpected error";
    console.error("PayPal sandbox seller status error", status, message);
    return json({
      success: false,
      error: status >= 500 ? "Unable to check the sandbox seller status." : message,
    }, status, cors);
  }
});

function requireSandbox() {
  if ((Deno.env.get("PAYPAL_ENVIRONMENT") || "").toLowerCase() !== "sandbox") {
    throw new HttpError(409, "PayPal sandbox seller status is disabled outside sandbox mode.");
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

async function upsertSandboxAccount(userId: string, trackingId: string, fields: Record<string, unknown>) {
  const supabaseUrl = requiredEnv("SUPABASE_URL");
  const serviceKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(
    `${supabaseUrl}/rest/v1/paypal_connected_accounts?on_conflict=user_id`,
    {
      method: "POST",
      headers: {
        ...serviceHeaders(serviceKey),
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify({
        user_id: userId,
        tracking_id: trackingId,
        environment: "sandbox",
        ...fields,
      }),
    },
  );
  if (!response.ok) {
    console.error("Sandbox seller account upsert failed", response.status);
    throw new Error("StarRise could not record the sandbox seller status");
  }
}

function validTrackingId(value: unknown): string | null {
  return typeof value === "string" &&
      /^starrise-sandbox-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

async function resolvePartnerMerchantId(): Promise<string> {
  const fromEnv = Deno.env.get("PAYPAL_SANDBOX_PARTNER_MERCHANT_ID")?.trim() ||
    Deno.env.get("PAYPAL_PARTNER_MERCHANT_ID")?.trim() ||
    Deno.env.get("PAYPAL_MERCHANT_ID")?.trim();
  if (fromEnv) return fromEnv;

  const supabaseUrl = requiredEnv("SUPABASE_URL");
  const serviceKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(
    `${supabaseUrl}/rest/v1/paypal_platform_settings?singleton=eq.true&select=partner_merchant_id&limit=1`,
    { headers: serviceHeaders(serviceKey) },
  );
  const rows = await response.json().catch(() => null);
  const fromSettings = Array.isArray(rows) ? rows[0]?.partner_merchant_id : null;
  return typeof fromSettings === "string" ? fromSettings.trim() : "";
}

async function getPayPalAccessToken() {
  const clientId = requiredEnv("PAYPAL_CLIENT_ID");
  const secret = requiredEnv("PAYPAL_CLIENT_SECRET");
  const response = await fetch(`${PAYPAL_SANDBOX}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${clientId}:${secret}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.access_token) throw new Error("PayPal authentication failed");
  return body.access_token as string;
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

function json(body: unknown, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}
