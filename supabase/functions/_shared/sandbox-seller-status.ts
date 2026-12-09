// Pure mapping from a PayPal merchant-integrations response (sandbox) to the
// seller state StarRise stores and displays. Mirrors the live sellerReadiness
// rules in paypal-platform.ts so sandbox and live judge readiness the same way.

export interface SandboxSellerState {
  merchantId: string | null;
  paymentsReceivable: boolean;
  primaryEmailConfirmed: boolean;
  consentGranted: boolean;
  capabilitiesVerified: boolean;
  grantedScopes: string[];
  permissions: { payment: boolean; refund: boolean; platformFee: boolean };
  accountStatus: "connected" | "limited" | "pending";
  ready: boolean;
  validation: { payments_receivable: boolean; primary_email_confirmed: boolean };
  attentionMessages: string[];
}

// Verbatim seller-facing messages required by PayPal engineering feedback
// (Dec 8, 2026) when merchant-integrations validation flags are false.
export const PAYPAL_PAYMENTS_RECEIVABLE_FALSE_MESSAGE = "Attention: You currently cannot receive payments due to restriction on your PayPal account. Please reach out to PayPal Customer Support or connect to https://www.paypal.com for more information.";
export const PAYPAL_PRIMARY_EMAIL_CONFIRMED_FALSE_MESSAGE = "Attention: Please confirm your email address on https://www.paypal.com/businessprofile/settings in order to receive payments! You currently cannot receive payments.";
export const PAYPAL_DISCONNECT_DISCLAIMER = "Disconnecting your PayPal account will prevent you from offering PayPal services and products on your website. Do you wish to continue?";

export function sandboxAttentionMessages(remote: any): string[] {
  const messages: string[] = [];
  if (remote?.payments_receivable !== true) messages.push(PAYPAL_PAYMENTS_RECEIVABLE_FALSE_MESSAGE);
  if (remote?.primary_email_confirmed !== true) messages.push(PAYPAL_PRIMARY_EMAIL_CONFIRMED_FALSE_MESSAGE);
  return messages;
}

const PAYMENT_SCOPES = [
  "https://uri.paypal.com/services/payments/realtimepayment",
  "https://uri.paypal.com/services/payments/payment/authcapture",
];
const REFUND_SCOPE = "https://uri.paypal.com/services/payments/refund";
const FEE_SCOPE = "https://uri.paypal.com/services/payments/partnerfee";
const DENIED_STATES = ["DENIED", "DECLINED", "REVOKED"];

function validMerchantId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z0-9]{8,30}$/.test(value);
}

export function sandboxSellerState(remote: any, clientId: string): SandboxSellerState {
  const integrations = (Array.isArray(remote?.oauth_integrations) ? remote.oauth_integrations : [])
    .flatMap((i: any) => (Array.isArray(i?.oauth_third_party) ? i.oauth_third_party : []));
  const grant = integrations.find((i: any) => i?.partner_client_id === clientId);
  const scopes: string[] = Array.isArray(grant?.scopes)
    ? grant.scopes.filter((s: unknown) => typeof s === "string")
    : [];
  const payment = scopes.some((s) => PAYMENT_SCOPES.includes(s));
  const refund = scopes.includes(REFUND_SCOPE);
  const platformFee = scopes.includes(FEE_SCOPE);
  const denied = (Array.isArray(remote?.products) ? remote.products : [])
    .some((p: any) => DENIED_STATES.includes(p?.vetting_status || p?.status));
  const merchantId = validMerchantId(remote?.merchant_id) ? remote.merchant_id : null;
  const paymentsReceivable = remote?.payments_receivable === true;
  const primaryEmailConfirmed = remote?.primary_email_confirmed === true;
  const ready = !!merchantId && paymentsReceivable && primaryEmailConfirmed && payment && refund && platformFee && !denied;
  return {
    merchantId,
    paymentsReceivable,
    primaryEmailConfirmed,
    consentGranted: !!grant,
    capabilitiesVerified: ready,
    grantedScopes: scopes,
    permissions: { payment, refund, platformFee },
    accountStatus: ready ? "connected" : (merchantId ? "limited" : "pending"),
    ready,
    validation: { payments_receivable: paymentsReceivable, primary_email_confirmed: primaryEmailConfirmed },
    attentionMessages: sandboxAttentionMessages(remote),
  };
}
