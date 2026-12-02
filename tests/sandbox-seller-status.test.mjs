import { test } from "node:test";
import assert from "node:assert/strict";
import { sandboxSellerState } from "../supabase/functions/_shared/sandbox-seller-status.ts";

const CLIENT_ID = "sandbox-client-id";

function remoteWith(overrides = {}) {
  return {
    merchant_id: "ABC123XYZ9",
    payments_receivable: true,
    primary_email_confirmed: true,
    products: [{ name: "EXPRESS_CHECKOUT", vetting_status: "SUBSCRIBED" }],
    oauth_integrations: [{
      oauth_third_party: [{
        partner_client_id: CLIENT_ID,
        scopes: [
          "https://uri.paypal.com/services/payments/realtimepayment",
          "https://uri.paypal.com/services/payments/refund",
          "https://uri.paypal.com/services/payments/partnerfee",
        ],
      }],
    }],
    ...overrides,
  };
}

test("fully onboarded seller is connected and ready", () => {
  const state = sandboxSellerState(remoteWith(), CLIENT_ID);
  assert.equal(state.merchantId, "ABC123XYZ9");
  assert.equal(state.paymentsReceivable, true);
  assert.equal(state.primaryEmailConfirmed, true);
  assert.equal(state.consentGranted, true);
  assert.equal(state.capabilitiesVerified, true);
  assert.equal(state.accountStatus, "connected");
  assert.equal(state.ready, true);
  assert.deepEqual(state.permissions, { payment: true, refund: true, platformFee: true });
});

test("merchant without confirmed email is limited, not ready", () => {
  const state = sandboxSellerState(remoteWith({ primary_email_confirmed: false }), CLIENT_ID);
  assert.equal(state.merchantId, "ABC123XYZ9");
  assert.equal(state.accountStatus, "limited");
  assert.equal(state.ready, false);
});

test("missing partner-fee scope blocks readiness", () => {
  const remote = remoteWith();
  remote.oauth_integrations[0].oauth_third_party[0].scopes = [
    "https://uri.paypal.com/services/payments/realtimepayment",
    "https://uri.paypal.com/services/payments/refund",
  ];
  const state = sandboxSellerState(remote, CLIENT_ID);
  assert.equal(state.permissions.platformFee, false);
  assert.equal(state.ready, false);
  assert.equal(state.accountStatus, "limited");
});

test("denied product vetting blocks readiness", () => {
  const state = sandboxSellerState(
    remoteWith({ products: [{ name: "EXPRESS_CHECKOUT", vetting_status: "DENIED" }] }),
    CLIENT_ID,
  );
  assert.equal(state.ready, false);
  assert.equal(state.accountStatus, "limited");
});

test("empty response (merchant not found yet) is pending", () => {
  const state = sandboxSellerState({}, CLIENT_ID);
  assert.equal(state.merchantId, null);
  assert.equal(state.accountStatus, "pending");
  assert.equal(state.ready, false);
  assert.equal(state.consentGranted, false);
});

test("grant for a different partner client does not count as consent", () => {
  const state = sandboxSellerState(remoteWith(), "some-other-client");
  assert.equal(state.consentGranted, false);
  assert.equal(state.ready, false);
  assert.equal(state.accountStatus, "limited");
});
