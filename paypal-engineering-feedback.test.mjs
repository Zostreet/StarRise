// PayPal engineering feedback (Dec 8, 2026) — regression tests.
// Run: node paypal-engineering-feedback.test.mjs
// Bundles the shared TS modules with esbuild, then asserts the feedback
// guide requirements: verbatim messages, BN code header, ACCESS_MERCHANT_INFORMATION,
// merchant-integrations validation, Orders v2 items, disconnect confirmation.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert";

const bundle = "/tmp/paypal-feedback-bundle.mjs";
execFileSync("npx", ["-y", "esbuild",
  "supabase/functions/_shared/paypal-platform.ts",
  "supabase/functions/_shared/sandbox-seller-status.ts",
  "--bundle=false", "--format=esm", "--outdir=/tmp/paypal-feedback-out", "--log-level=error"], { stdio: "inherit" });
const platform = await import("/tmp/paypal-feedback-out/paypal-platform.js");
const sandboxStatus = await import("/tmp/paypal-feedback-out/sandbox-seller-status.js");

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log("PASS", name); };

const DISCLAIMER = "Disconnecting your PayPal account will prevent you from offering PayPal services and products on your website. Do you wish to continue?";
const RECEIVABLE_MSG = "Attention: You currently cannot receive payments due to restriction on your PayPal account. Please reach out to PayPal Customer Support or connect to https://www.paypal.com for more information.";
const EMAIL_MSG = "Attention: Please confirm your email address on https://www.paypal.com/businessprofile/settings in order to receive payments! You currently cannot receive payments.";

check("verbatim disconnect disclaimer", () => {
  assert.equal(platform.PAYPAL_DISCONNECT_DISCLAIMER, DISCLAIMER);
  assert.equal(sandboxStatus.PAYPAL_DISCONNECT_DISCLAIMER, DISCLAIMER);
});
check("verbatim failure messages", () => {
  assert.equal(platform.PAYPAL_PAYMENTS_RECEIVABLE_FALSE_MESSAGE, RECEIVABLE_MSG);
  assert.equal(platform.PAYPAL_PRIMARY_EMAIL_CONFIRMED_FALSE_MESSAGE, EMAIL_MSG);
  assert.equal(sandboxStatus.PAYPAL_PAYMENTS_RECEIVABLE_FALSE_MESSAGE, RECEIVABLE_MSG);
  assert.equal(sandboxStatus.PAYPAL_PRIMARY_EMAIL_CONFIRMED_FALSE_MESSAGE, EMAIL_MSG);
});
check("attention messages: both false -> both messages", () => {
  assert.deepEqual(platform.sellerAttentionMessages({ payments_receivable: false, primary_email_confirmed: false }), [RECEIVABLE_MSG, EMAIL_MSG]);
});
check("attention messages: receivable false only", () => {
  assert.deepEqual(platform.sellerAttentionMessages({ payments_receivable: false, primary_email_confirmed: true }), [RECEIVABLE_MSG]);
});
check("attention messages: email false only", () => {
  assert.deepEqual(platform.sellerAttentionMessages({ payments_receivable: true, primary_email_confirmed: false }), [EMAIL_MSG]);
});
check("attention messages: both true -> none", () => {
  assert.deepEqual(platform.sellerAttentionMessages({ payments_receivable: true, primary_email_confirmed: true }), []);
});
check("sandbox state carries validation + attention messages", () => {
  const state = sandboxStatus.sandboxSellerState({ merchant_id: "MP3FCT92K5SBE", payments_receivable: false, primary_email_confirmed: false, oauth_integrations: [] }, "client");
  assert.deepEqual(state.validation, { payments_receivable: false, primary_email_confirmed: false });
  assert.deepEqual(state.attentionMessages, [RECEIVABLE_MSG, EMAIL_MSG]);
  assert.equal(state.ready, false);
  assert.equal(state.accountStatus, "limited");
});
check("Orders v2 purchase unit carries items + breakdown", () => {
  const unit = platform.purchaseUnit({ id: "11111111-1111-4111-8111-111111111111", amount_cents: 2500, platform_fee_cents: 250, paypal_seller_merchant_id: "MP3FCT92K5SBE", paypal_platform_merchant_id: "4NWY5K8MZVY3G" }, "StarRise test listing");
  assert.equal(unit.items[0].name, "StarRise test listing");
  assert.deepEqual(unit.items[0].unit_amount, { currency_code: "USD", value: "25.00" });
  assert.equal(unit.items[0].quantity, "1");
  assert.ok(["DIGITAL_GOODS", "PHYSICAL_GOODS"].includes(unit.items[0].category));
  assert.deepEqual(unit.amount.breakdown.item_total, { currency_code: "USD", value: "25.00" });
});
check("BN code constant", () => assert.equal(platform.PAYPAL_BN_CODE, "FAMEMT_SP_PPCP"));

// Mock-fetch runtime: capture headers + payloads for referrals/orders calls.
const captured = [];
const mockFetch = async (url, init = {}) => {
  const u = String(url);
  captured.push({ url: u, method: init.method || "GET", headers: init.headers || {}, body: init.body || null });
  const json = (obj, ok = true, status = 200) => ({ ok, status, json: async () => obj, headers: { get: () => null } });
  if (u.includes("/v1/oauth2/token")) return json({ access_token: "test-token", expires_in: 3600, scope: "https://uri.paypal.com/services/payments/partnerfee https://uri.paypal.com/services/customer/partner-referrals" });
  if (u.includes("paypal_platform_settings")) return json([{ singleton: true, partner_merchant_id: "4NWY5K8MZVY3G", partner_attribution_id: "", marketplace_approved: true, checkout_enabled: true }]);
  if (u.includes("/v2/customer/partner-referrals")) return json({ links: [{ rel: "action_url", href: "https://www.paypal.com/onboarding" }] });
  if (u.includes("/v2/checkout/orders")) return json({ id: "ORDER1234567", links: [{ rel: "approve", href: "https://www.paypal.com/checkout" }] });
  if (u.includes("/merchant-integrations")) return json({ merchant_id: "MP3FCT92K5SBE", payments_receivable: false, primary_email_confirmed: false, oauth_integrations: [] });
  return json([]);
};
const env = (n) => ({ SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k", PAYPAL_LIVE_CLIENT_ID: "cid", PAYPAL_LIVE_CLIENT_SECRET: "secret", PAYPAL_LIVE_WEBHOOK_ID: "wh" })[n];
const rt = platform.createRuntime(env, mockFetch);
await rt.paypal("/v2/customer/partner-referrals", "POST", { tracking_id: "t" });
await rt.paypal("/v2/checkout/orders", "POST", { intent: "CAPTURE" });
check("BN header on partner-referrals + orders (fallback when settings blank)", () => {
  for (const path of ["/v2/customer/partner-referrals", "/v2/checkout/orders"]) {
    const call = captured.find(c => c.url.includes(path));
    assert.ok(call, path);
    assert.equal(call.headers["PayPal-Partner-Attribution-ID"], "FAMEMT_SP_PPCP", path);
  }
});

// Source assertions for payloads built inside Deno.serve functions.
const read = (p) => readFileSync(p, "utf8");
check("ACCESS_MERCHANT_INFORMATION in live + sandbox referrals", () => {
  assert.ok(read("supabase/functions/_shared/paypal-handlers.ts").includes('"ACCESS_MERCHANT_INFORMATION"'));
  assert.ok(read("supabase/functions/paypal-sandbox-seller-referral/index.ts").includes('"ACCESS_MERCHANT_INFORMATION"'));
});
check("merchant-integrations path form used when merchant known", () => {
  assert.ok(read("supabase/functions/_shared/paypal-handlers.ts").includes("/merchant-integrations/${encodeURIComponent(account.paypal_merchant_id)}"));
  assert.ok(read("supabase/functions/paypal-sandbox-seller-status/index.ts").includes("/merchant-integrations/${encodeURIComponent(knownMerchantId)}"));
});
check("sandbox orders carry items + BN header", () => {
  for (const f of ["supabase/functions/paypal-sandbox-create-order/index.ts", "supabase/functions/paypal-marketplace-create-order/index.ts"]) {
    const s = read(f);
    assert.ok(s.includes("unit_amount"), f);
    assert.ok(s.includes("item_total"), f);
    assert.ok(s.includes('"PayPal-Partner-Attribution-ID"'), f);
    assert.ok(s.includes('"FAMEMT_SP_PPCP"'), f);
  }
});
check("disconnect requires explicit confirmation + verbatim disclaimer in UI", () => {
  assert.ok(read("supabase/functions/_shared/paypal-handlers.ts").includes("DISCONNECT_CONFIRMATION_REQUIRED"));
  assert.ok(read("supabase/functions/paypal-sandbox-seller-disconnect/index.ts").includes("confirm_disconnect"));
  assert.ok(read("css/payments.js").includes(DISCLAIMER));
  assert.ok(read("paypal-sandbox-seller-test.html").includes(DISCLAIMER));
});
check("no incorrect PayPal capitalization in visible HTML text", () => {
  for (const f of readdirSync(".").filter(x => x.endsWith(".html"))) {
    const s = read(f);
    assert.ok(!/Paypal|Pay Pal|PAYPAL(?!_)/.test(s.replace(/PAYPAL_[A-Z_]+/g, "")), f);
  }
});

console.log(`\nAll ${passed} checks passed.`);
