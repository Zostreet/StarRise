import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SANDBOX_TEST_ITEM_TITLE, sandboxFeeSplit, sandboxMarketplaceOrder,
  recordSandboxMarketplaceOrder, syncSandboxMarketplaceCapture, cancelSandboxMarketplaceOrder,
} from '../supabase/functions/_shared/sandbox-ledger.ts';

const USER = '11111111-1111-4111-8111-111111111111';
const ORDER_ID = 'TESTORDER1234567';
const CAPTURE_ID = 'TESTCAPTURE12345';

function fixture() {
  const state = { items: [], orders: [] };
  const db = async (path, method = 'GET', body) => {
    const table = path.split('?')[0];
    if (method === 'GET' && table === 'marketplace_items') {
      return structuredClone(state.items.filter(i => i.seller_id === USER && i.title === SANDBOX_TEST_ITEM_TITLE && i.status === 'draft'));
    }
    if (method === 'POST' && table === 'marketplace_items') {
      const row = { id: 'item-' + (state.items.length + 1), ...structuredClone(body) };
      state.items.push(row);
      return [structuredClone(row)];
    }
    if (method === 'GET' && table === 'marketplace_orders') {
      const id = decodeURIComponent(path.split('paypal_order_id=eq.')[1].split('&')[0]);
      return structuredClone(state.orders.filter(o => o.paypal_order_id === id && o.payment_provider === 'paypal_sandbox'));
    }
    if (method === 'POST' && table === 'marketplace_orders') {
      state.orders.push(structuredClone(body));
      return [structuredClone(body)];
    }
    if (method === 'PATCH' && table === 'marketplace_orders') {
      let matched = [...state.orders];
      if (/[?&]id=eq\./.test(path)) {
        const id = decodeURIComponent(path.split(/[?&]id=eq\./)[1].split('&')[0]);
        matched = matched.filter(o => o.id === id);
      }
      if (path.includes('paypal_order_id=eq.')) {
        const id = decodeURIComponent(path.split('paypal_order_id=eq.')[1].split('&')[0]);
        matched = matched.filter(o => o.paypal_order_id === id && o.payment_provider === 'paypal_sandbox');
      }
      if (path.includes('payment_status=in.(pending,failed)')) matched = matched.filter(o => ['pending', 'failed'].includes(o.payment_status));
      if (path.includes('payment_status=eq.pending')) matched = matched.filter(o => o.payment_status === 'pending');
      matched.forEach(o => Object.assign(o, structuredClone(body)));
      return structuredClone(matched);
    }
    throw new Error('Unexpected database call: ' + path + ' ' + method);
  };
  return { db, state };
}

const completedCapture = {
  id: CAPTURE_ID,
  status: 'COMPLETED',
  seller_receivable_breakdown: {
    gross_amount: { currency_code: 'USD', value: '1.00' },
    paypal_fee: { currency_code: 'USD', value: '0.33' },
    net_amount: { currency_code: 'USD', value: '0.67' },
  },
};

test('sandbox orders carry the same 10% partner-fee split as live orders', () => {
  assert.deepEqual(sandboxFeeSplit(100), { platform_fee_cents: 10, seller_amount_cents: 90 });
  const row = sandboxMarketplaceOrder({ userId: USER, paypalOrderId: ORDER_ID, itemId: 'item-1' });
  assert.equal(row.amount_cents, 100);
  assert.equal(row.platform_fee_cents, 10);
  assert.equal(row.seller_amount_cents, 90);
  assert.equal(row.paypal_environment, 'sandbox');
  assert.equal(row.payment_provider, 'paypal_sandbox');
  assert.equal(row.payment_status, 'pending');
  assert.equal(row.buyer_id, USER);
  assert.equal(row.seller_id, USER);
});

test('recording a sandbox checkout creates one pending order and one hidden test item', async () => {
  const { db, state } = fixture();
  await recordSandboxMarketplaceOrder(db, { userId: USER, paypalOrderId: ORDER_ID });
  await recordSandboxMarketplaceOrder(db, { userId: USER, paypalOrderId: ORDER_ID });
  assert.equal(state.orders.length, 1);
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0].status, 'draft');
  assert.equal(state.orders[0].item_id, state.items[0].id);
  assert.equal(state.orders[0].payment_status, 'pending');
});

test('a completed capture marks the marketplace order paid with seller earnings fields', async () => {
  const { db, state } = fixture();
  await recordSandboxMarketplaceOrder(db, { userId: USER, paypalOrderId: ORDER_ID });
  const result = await syncSandboxMarketplaceCapture(db, {
    userId: USER, paypalOrderId: ORDER_ID, capture: completedCapture, capturedAt: '2026-12-01T18:50:00Z',
  });
  assert.equal(result.payment_status, 'paid');
  const order = state.orders[0];
  assert.equal(order.payment_status, 'paid');
  assert.equal(order.fulfillment_status, 'available');
  assert.equal(order.paypal_capture_id, CAPTURE_ID);
  assert.equal(order.paid_at, '2026-12-01T18:50:00Z');
  assert.equal(order.seller_amount_cents, 90);
  assert.equal(order.paypal_processing_fee_cents, 33);
  assert.equal(order.paypal_net_amount_cents, 67);
});

test('capture sync self-heals when the create-time record is missing and stays idempotent', async () => {
  const { db, state } = fixture();
  await syncSandboxMarketplaceCapture(db, { userId: USER, paypalOrderId: ORDER_ID, capture: completedCapture });
  assert.equal(state.orders.length, 1);
  assert.equal(state.orders[0].payment_status, 'paid');
  await syncSandboxMarketplaceCapture(db, { userId: USER, paypalOrderId: ORDER_ID, capture: completedCapture });
  assert.equal(state.orders.length, 1);
  assert.equal(state.orders[0].payment_status, 'paid');
  assert.equal(state.orders[0].paypal_capture_id, CAPTURE_ID);
});

test('pending captures stay pending and failed captures revoke the sale', async () => {
  const { db, state } = fixture();
  await recordSandboxMarketplaceOrder(db, { userId: USER, paypalOrderId: ORDER_ID });
  await syncSandboxMarketplaceCapture(db, { userId: USER, paypalOrderId: ORDER_ID, capture: { id: CAPTURE_ID, status: 'PENDING' } });
  assert.equal(state.orders[0].payment_status, 'pending');
  assert.equal(state.orders[0].paypal_capture_id, CAPTURE_ID);
  await syncSandboxMarketplaceCapture(db, { userId: USER, paypalOrderId: ORDER_ID, capture: { id: CAPTURE_ID, status: 'DECLINED' } });
  assert.equal(state.orders[0].payment_status, 'failed');
  assert.equal(state.orders[0].fulfillment_status, 'revoked');
});

test('cancelling a sandbox checkout clears the pending marketplace order', async () => {
  const { db, state } = fixture();
  await recordSandboxMarketplaceOrder(db, { userId: USER, paypalOrderId: ORDER_ID });
  await cancelSandboxMarketplaceOrder(db, ORDER_ID);
  assert.equal(state.orders[0].payment_status, 'failed');
  assert.equal(state.orders[0].fulfillment_status, 'revoked');
});

test('a paid order is never downgraded by a later cancel or stale sync', async () => {
  const { db, state } = fixture();
  await syncSandboxMarketplaceCapture(db, { userId: USER, paypalOrderId: ORDER_ID, capture: completedCapture });
  await cancelSandboxMarketplaceOrder(db, ORDER_ID);
  assert.equal(state.orders[0].payment_status, 'paid');
  await syncSandboxMarketplaceCapture(db, { userId: USER, paypalOrderId: ORDER_ID, capture: { id: CAPTURE_ID, status: 'PENDING' } });
  assert.equal(state.orders[0].payment_status, 'paid');
});
