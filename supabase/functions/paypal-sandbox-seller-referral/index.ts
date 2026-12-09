// RECONSTRUCTION — NOT the deployed source, NOT DEPLOYED.
// ---------------------------------------------------------------------------
// The deployed paypal-sandbox-seller-referral function was never committed to
// this repo: it exists only in Supabase, and Supabase does not expose deployed
// function source. This file rebuilds it from three pieces of evidence in the
// repo, so the code is no longer only in Supabase:
//
//   1. The LIVE seller-onboarding handler (supabase/functions/_shared/
//      paypal-handlers.ts, startSeller) — the referral request body.
//   2. The sandbox test page (paypal-sandbox-seller-test.html) — the exact
//      request/response contract the deployed function satisfies.
//   3. The sibling sandbox function (paypal-sandbox-create-order/index.ts) —
//      the self-contained sandbox conventions (admin gate, env gate, CORS,
//      PayPal sandbox token flow).
//
// ASSUMPTIONS (verify against Supabase function logs before deploying):
//   - return_url mirrors the live handler: paypal-seller-setup.html?paypal=return.
//     The deployed sandbox function's actual return URL is unverified. Note the
//     Oct 16 "Cannot GET /unifiedonboarding/after-login" error is a PayPal
//     sandbox-side failure inside PayPal's own onboarding flow, not a StarRise
//     route (see paperwork/paypal/PAYPAL_CHECKLIST_TRACKER.md) — changing the
//     return URL here does not address that error.
//   - The paypal_connected_accounts upsert uses on_conflict=user_id,environment
//     so sandbox and live rows can coexist per user. The deployed function's
//     conflict target is unverified.
//   - referral_id is taken from the trailing segment of the response's "self"
//     link when present, else null. The partner-referrals response carries no
//     top-level id; the test page tolerates null.
//   - debug_id is read from the PayPal-Debug-Id response header, falling back
//     to the response body's debug_id field.
//
// DO NOT DEPLOY without Zo's approval and a check against the deployed
// function's Supabase logs. Deploying replaces the working deployed function.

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
    if (body?.consent !== true) {
      throw new HttpError(400, "Please acknowledge the seller setup instructions first.");
    }

    const trackingId = `starrise-sandbox-${user.id}`;
    await upsertSandboxAccount(user.id, trackingId);

    const accessToken = await getPayPalAccessToken();
    const attributionId = Deno.env.get("PAYPAL_PARTNER_ATTRIBUTION_ID")?.trim();

    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "PayPal-Request-Id": crypto.randomUUID(),
      Prefer: "return=representation",
    };
    // BN code required on Partner Referrals per PayPal engineering feedback.
    headers["PayPal-Partner-Attribution-ID"] = attributionId || "FAMEMT_SP_PPCP";

    const paypalResponse = await fetch(`${PAYPAL_SANDBOX}/v2/customer/partner-referrals`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        tracking_id: trackingId,
        operations: [{
          operation: "API_INTEGRATION",
          api_integration_preference: {
            rest_api_integration: {
              integration_method: "PAYPAL",
              integration_type: "THIRD_PARTY",
              third_party_details: { features: ["PAYMENT", "REFUND", "PARTNER_FEE", "ACCESS_MERCHANT_INFORMATION"] },
            },
          },
        }],
        products: ["EXPRESS_CHECKOUT"],
        legal_consents: [{ type: "SHARE_DATA_CONSENT", granted: true }],
        partner_config_override: {
          return_url: `${SITE_URL}/paypal-seller-setup.html?paypal=return`,
          return_url_description: "Return to StarRise seller setup",
        },
      }),
    });

    const referral = await paypalResponse.json().catch(() => null);
    const debugId =
      paypalResponse.headers.get("PayPal-Debug-Id") ||
      (typeof referral?.debug_id === "string" ? referral.debug_id : null);

    if (!paypalResponse.ok || !referral) {
      console.error(
        "PayPal sandbox seller referral failed",
        paypalResponse.status,
        referral?.name,
        debugId,
      );
      return json({
        success: false,
        paypal_error: "PayPal could not create the sandbox seller referral.",
        debug_id: debugId,
      }, 502, cors);
    }

    const links = Array.isArray(referral.links) ? referral.links : [];
    const actionUrl = links.find((link: { rel?: string }) => link.rel === "action_url")?.href;
    const onboardingUrl = safePayPalURL(actionUrl);
    if (!onboardingUrl) {
      console.error("PayPal sandbox seller referral returned no action_url", debugId);
      throw new HttpError(502, "PayPal did not return a valid onboarding URL.");
    }

    const selfHref = links.find((link: { rel?: string }) => link.rel === "self")?.href;
    const referralId = typeof selfHref === "string" && selfHref.includes("/")
      ? selfHref.split("/").filter(Boolean).pop() || null
      : null;

    return json({
      success: true,
      environment: "sandbox",
      referral_id: referralId,
      tracking_id: trackingId,
      debug_id: debugId,
      attribution_header_sent: Boolean(attributionId),
      onboarding_url: onboardingUrl,
    }, 200, cors);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Unexpected error";
    console.error("PayPal sandbox seller referral error", status, message);
    return json({
      success: false,
      error: status >= 500 ? "Unable to start the sandbox seller referral." : message,
    }, status, cors);
  }
});

function requireSandbox() {
  if ((Deno.env.get("PAYPAL_ENVIRONMENT") || "").toLowerCase() !== "sandbox") {
    throw new HttpError(409, "PayPal sandbox referral is disabled outside sandbox mode.");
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

async function upsertSandboxAccount(userId: string, trackingId: string) {
  const supabaseUrl = requiredEnv("SUPABASE_URL");
  const serviceKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
  const now = new Date().toISOString();
  const response = await fetch(
    `${supabaseUrl}/rest/v1/paypal_connected_accounts?on_conflict=user_id,environment`,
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
        account_status: "pending",
        payments_receivable: false,
        primary_email_confirmed: false,
        consent_granted: false,
        capabilities_verified: false,
        updated_at: now,
      }),
    },
  );
  if (!response.ok) {
    console.error("Sandbox seller account upsert failed", response.status, trackingId);
    throw new Error("StarRise could not save the sandbox seller setup.");
  }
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

function safePayPalURL(value: unknown): string | null {
  try {
    const url = new URL(String(value));
    if (
      url.protocol === "https:" &&
      ["www.sandbox.paypal.com", "www.paypal.com"].includes(url.hostname) &&
      !url.username &&
      !url.password
    ) {
      return url.href;
    }
  } catch {
    // Fail closed on an invalid or unrelated redirect.
  }
  return null;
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
