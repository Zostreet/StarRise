-- Backfill marketplace ledger rows for completed PayPal sandbox captures.
--
-- Root cause (found Dec 1, 2026): the $1 checklist sandbox checkout
-- (paypal-sandbox-create-order / paypal-sandbox-capture-order) recorded
-- purchases only in paypal_sandbox_orders. Seller Orders, Seller
-- Earnings, and Transactions read marketplace_orders, so completed
-- sandbox captures were invisible there. The Edge Functions now mirror
-- every sandbox purchase into marketplace_orders (see
-- supabase/functions/_shared/sandbox-ledger.ts); this migration backfills
-- captures that completed before that fix. Idempotent: safe to re-run.
--
-- Sandbox rows are marked paypal_environment='sandbox' and
-- payment_provider='paypal_sandbox' with the same 10% partner-fee split
-- as live marketplace orders. Live handlers ignore them (all live
-- lookups filter payment_provider='paypal_live').

-- One non-public sandbox test item per sandbox-order user, so seller
-- pages can show a title. marketplace.html lists only status='active',
-- so draft test items never appear for sale.
insert into public.marketplace_items (seller_id, title, description, category, price_cents, status)
select distinct
  s.user_id,
  'StarRise PayPal Sandbox Test Purchase',
  'Internal $1.00 PayPal sandbox checkout test. Not a real product and never listed for sale.',
  'Other',
  100,
  'draft'
from public.paypal_sandbox_orders s
where not exists (
  select 1
  from public.marketplace_items i
  where i.seller_id = s.user_id
    and i.title = 'StarRise PayPal Sandbox Test Purchase'
    and i.status = 'draft'
);

-- Marketplace order + earnings visibility for each completed capture
-- that does not have a ledger row yet. Buyer and seller are both the
-- admin who ran the test (the PayPal payer is a sandbox test account;
-- the payee is the platform sandbox business account).
insert into public.marketplace_orders (
  id,
  buyer_id,
  seller_id,
  item_id,
  amount_cents,
  platform_fee_cents,
  seller_amount_cents,
  paypal_order_id,
  paypal_capture_id,
  paypal_environment,
  payment_provider,
  payment_status,
  fulfillment_status,
  paid_at,
  created_at,
  updated_at
)
select
  gen_random_uuid(),
  s.user_id,
  s.user_id,
  i.id,
  s.amount_cents,
  round(s.amount_cents / 10.0)::integer,
  s.amount_cents - round(s.amount_cents / 10.0)::integer,
  s.paypal_order_id,
  s.paypal_capture_id,
  'sandbox',
  'paypal_sandbox',
  'paid',
  'available',
  s.captured_at,
  s.created_at,
  now()
from public.paypal_sandbox_orders s
join public.marketplace_items i
  on i.seller_id = s.user_id
 and i.title = 'StarRise PayPal Sandbox Test Purchase'
 and i.status = 'draft'
where s.status = 'COMPLETED'
  and s.paypal_capture_id is not null
  and not exists (
    select 1
    from public.marketplace_orders m
    where m.paypal_order_id = s.paypal_order_id
      and m.payment_provider = 'paypal_sandbox'
  );
