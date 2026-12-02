// Sandbox marketplace ledger sync.
//
// Why this exists: the $1 PayPal checklist sandbox checkout
// (paypal-sandbox-create-order / paypal-sandbox-capture-order) records
// purchases only in paypal_sandbox_orders — a standalone test log with no
// seller, item, or fee split. The seller pages (Seller Orders, Seller
// Earnings, Transactions) read marketplace_orders, so completed sandbox
// captures never appeared there (found Dec 1, 2026: the $1 captures were
// invisible while older cart-test orders showed).
//
// This module mirrors each sandbox test purchase into marketplace_orders
// with sandbox markers (paypal_environment='sandbox',
// payment_provider='paypal_sandbox') and the same 10% partner-fee split
// the live marketplace uses, so seller pages display sandbox captures
// exactly like the older cart-test orders. Live handlers ignore these
// rows: every live lookup filters payment_provider='paypal_live'.

export const SANDBOX_TEST_ITEM_TITLE = "StarRise PayPal Sandbox Test Purchase";
export const SANDBOX_AMOUNT_CENTS = 100;

export type SandboxDb = (path: string, method?: string, body?: unknown) => Promise<any>;

// REST client shaped like Runtime.db in paypal-platform.ts, built from the
// sandbox functions' own env handling.
export function createSandboxDb(supabaseUrl: string, serviceKey: string, requestFetch: typeof fetch = fetch): SandboxDb {
  return async (path, method = "GET", body) => {
    const r = await requestFetch(`${supabaseUrl}/rest/v1/${path}`, {
      method,
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json", Prefer: "return=representation" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    const data = await r.json().catch(() => null);
    if (!r.ok) throw new Error(`Sandbox ledger database request failed (${r.status})`);
    return data;
  };
}

// Same 10% partner fee as feeFor() in paypal-platform.ts, without the
// live amount bounds (sandbox amounts are fixed test values).
export function sandboxFeeSplit(amountCents: number): { platform_fee_cents: number; seller_amount_cents: number } {
  const fee = Math.round(amountCents / 10);
  return { platform_fee_cents: fee, seller_amount_cents: amountCents - fee };
}

function moneyCents(money: any): number | null {
  if (money?.currency_code !== "USD" || !/^\d+(?:\.\d{1,2})?$/.test(String(money?.value))) return null;
  const [whole, fraction = ""] = String(money.value).split(".");
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(result) ? result : null;
}

// The sandbox test item lives outside the public store: marketplace.html
// lists only status='active', so a 'draft' test item never appears for
// sale. 'draft' and category 'other' are the values the existing listing
// flows already use, so no new status/category values are introduced.
export async function ensureSandboxTestItem(db: SandboxDb, sellerId: string): Promise<string | null> {
  const query = `marketplace_items?seller_id=eq.${encodeURIComponent(sellerId)}&title=eq.${encodeURIComponent(SANDBOX_TEST_ITEM_TITLE)}&status=eq.draft&select=id&limit=1`;
  const existing = await db(query);
  if (existing?.[0]?.id) return existing[0].id;
  const created = await db("marketplace_items", "POST", {
    seller_id: sellerId,
    title: SANDBOX_TEST_ITEM_TITLE,
    description: "Internal $1.00 PayPal sandbox checkout test. Not a real product and never listed for sale.",
    category: "other",
    price_cents: SANDBOX_AMOUNT_CENTS,
    status: "draft",
  });
  return created?.[0]?.id || null;
}

export function sandboxMarketplaceOrder(input: {
  userId: string;
  paypalOrderId: string;
  itemId: string | null;
  sellerMerchantId?: string | null;
  amountCents?: number;
}) {
  const amount = input.amountCents ?? SANDBOX_AMOUNT_CENTS;
  const split = sandboxFeeSplit(amount);
  return {
    id: crypto.randomUUID(),
    buyer_id: input.userId,
    seller_id: input.userId,
    item_id: input.itemId,
    amount_cents: amount,
    platform_fee_cents: split.platform_fee_cents,
    seller_amount_cents: split.seller_amount_cents,
    paypal_order_id: input.paypalOrderId,
    paypal_seller_merchant_id: input.sellerMerchantId || null,
    paypal_environment: "sandbox",
    payment_provider: "paypal_sandbox",
    payment_status: "pending",
    fulfillment_status: "pending",
  };
}

async function findSandboxMarketplaceOrder(db: SandboxDb, paypalOrderId: string) {
  const rows = await db(`marketplace_orders?paypal_order_id=eq.${encodeURIComponent(paypalOrderId)}&payment_provider=eq.paypal_sandbox&select=*&limit=1`);
  return rows?.[0] || null;
}

// Create the pending marketplace row for a new sandbox checkout.
// Best-effort at create time: syncSandboxMarketplaceCapture re-creates it
// if this step was missed, so a failure here never blocks checkout.
export async function recordSandboxMarketplaceOrder(db: SandboxDb, input: {
  userId: string;
  paypalOrderId: string;
  sellerMerchantId?: string | null;
}): Promise<{ ok: boolean; order_id?: string }> {
  const existing = await findSandboxMarketplaceOrder(db, input.paypalOrderId);
  if (existing) return { ok: true, order_id: existing.id };
  const itemId = await ensureSandboxTestItem(db, input.userId);
  const row = sandboxMarketplaceOrder({ ...input, itemId });
  const saved = await db("marketplace_orders", "POST", row);
  if (!saved?.length) throw new Error("Sandbox marketplace order was not saved");
  return { ok: true, order_id: row.id };
}

// Apply a PayPal capture outcome to the marketplace ledger row, creating
// the row first if the create-time record is missing (self-healing for
// captures recorded before this fix). Idempotent: a paid row with the
// same capture id is left untouched.
export async function syncSandboxMarketplaceCapture(db: SandboxDb, input: {
  userId: string;
  paypalOrderId: string;
  capture: { id?: string; status?: string; seller_receivable_breakdown?: any };
  sellerMerchantId?: string | null;
  capturedAt?: string;
}): Promise<{ ok: boolean; order_id?: string; payment_status?: string }> {
  let order = await findSandboxMarketplaceOrder(db, input.paypalOrderId);
  if (!order) {
    await recordSandboxMarketplaceOrder(db, input);
    order = await findSandboxMarketplaceOrder(db, input.paypalOrderId);
    if (!order) throw new Error("Sandbox marketplace order could not be created");
  }

  const captureId = input.capture?.id || null;
  const status = String(input.capture?.status || "").toUpperCase();
  if (order.payment_status === "paid" && captureId && order.paypal_capture_id === captureId) {
    return { ok: true, order_id: order.id, payment_status: "paid" };
  }

  let patch: Record<string, unknown>;
  if (status === "COMPLETED") {
    const breakdown = input.capture?.seller_receivable_breakdown;
    patch = {
      payment_status: "paid",
      fulfillment_status: "available",
      paypal_capture_id: captureId,
      paid_at: input.capturedAt || new Date().toISOString(),
      paypal_processing_fee_cents: moneyCents(breakdown?.paypal_fee),
      paypal_net_amount_cents: moneyCents(breakdown?.net_amount),
      updated_at: new Date().toISOString(),
    };
  } else if (status === "PENDING") {
    patch = { paypal_capture_id: captureId, updated_at: new Date().toISOString() };
  } else {
    patch = {
      payment_status: "failed",
      fulfillment_status: "revoked",
      paypal_capture_id: captureId,
      updated_at: new Date().toISOString(),
    };
  }

  const saved = await db(`marketplace_orders?id=eq.${order.id}&payment_status=in.(pending,failed)`, "PATCH", patch);
  if (!saved?.length) {
    const latest = await findSandboxMarketplaceOrder(db, input.paypalOrderId);
    if (latest?.payment_status === "paid" && latest.paypal_capture_id === captureId) {
      return { ok: true, order_id: latest.id, payment_status: "paid" };
    }
    throw new Error("Sandbox marketplace order could not be updated");
  }
  return { ok: true, order_id: order.id, payment_status: String(patch.payment_status || order.payment_status) };
}

// A cancelled sandbox checkout must not linger as a pending sale.
export async function cancelSandboxMarketplaceOrder(db: SandboxDb, paypalOrderId: string): Promise<{ ok: boolean }> {
  await db(
    `marketplace_orders?paypal_order_id=eq.${encodeURIComponent(paypalOrderId)}&payment_provider=eq.paypal_sandbox&payment_status=eq.pending`,
    "PATCH",
    { payment_status: "failed", fulfillment_status: "revoked", updated_at: new Date().toISOString() },
  );
  return { ok: true };
}
