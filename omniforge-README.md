# Omniforge — StarRise AI Hub

Omniforge is the StarRise AI Hub: Fam Entertainment's AI services for creators,
sold as subscriptions on starrisebyfament.com. It replaces the Wix hub
(`streetsoul8316.wixsite.com/my-site`), which Zo decided not to pay to upgrade
(Dec 1, 2026). The Wix plans page carried over: Starter $9.99/mo, Creator
$19.99/mo, Pro $39.99/mo, buyer-can-cancel, no free trial. Annual prices
($99 / $199 / $399, about two months free) were approved by Zo on Nov 27, 2026
but could not be added on Wix (one price per plan) — the StarRise page offers
them with a monthly/annual toggle.

## What exists now (built locally, awaiting Zo's approval to deploy)

- `ai-hub.html` — hub landing page: tool grid with plan-gating preview,
  two browser-only preview demos (Hook Spark, Promo Caption Writer),
  pricing with monthly/annual toggle, plan comparison, FAQ, and
  launch-gated Subscribe buttons.
- Nav links from `index.html` and `ecosystem.html`.

## Launch gate (payments)

Subscribe buttons are wired to the same PayPal platform-status gate as
`css/payments.js` (`paypal-platform-status`). While the platform is not
live, buttons explain that subscriptions open at launch and take **no
payment**. When StarRise's PayPal Connected Path approval completes and
payments go live, the buttons call the subscription function below and
redirect to PayPal's approval page.

## Server work needed at launch

1. Create PayPal billing plans (Subscriptions API) under the Connected
   Path app for: starter monthly/annual, creator monthly/annual,
   pro monthly/annual. Store the PayPal plan IDs server-side.
2. Add Supabase Edge Function `paypal-live-create-subscription`:
   - Require a signed-in (non-anonymous) StarRise user.
   - Accept `{ plan_id: 'starter'|'creator'|'pro', billing: 'monthly'|'annual' }`.
   - Create the PayPal subscription; return
     `{ environment: 'live', subscription_id, approval_url }`.
   - Reject when platform status is not live (mirror the existing
     marketplace/service handlers in `supabase/functions/_shared/`).
3. Add return handling for subscriptions (extend
   `paypal-checkout-return.html` kinds or add a dedicated return page)
   that verifies the subscription with PayPal server-side before
   granting access — never trust the browser redirect alone.
4. Add an `omniforge_subscriptions` table (user_id, plan_id, billing,
   paypal_subscription_id, status, current_period_end, builds_used,
   builds_period_start) plus a PayPal webhook handler for
   BILLING.SUBSCRIPTION.* events (activated, cancelled, suspended,
   payment failed) to keep entitlements current.
5. Replace the preview gating in `ai-hub.html` with real entitlement
   reads (signed-in user's plan + remaining builds), and meter builds
   server-side per generation.

## Tool build order (after payments)

Already live on StarRise and linked from the hub: Creator Studio rooms
(Song, Beat, Audio, Art, Story, Stage), Studio Pro, Vocal Pro.
Needs building: AI generation backend (Song Spark, Beat Builder AI,
Cover Art generation, Promo Writer full version, Release Planner,
Audience Coach, Collab Match, Mastering Assist feedback). The two
preview demos on the hub page are browser-only tastes, clearly labeled,
and are not the paid AI tools.

## Tier mapping

| Tool | Free | Starter $9.99 | Creator $19.99 | Pro $39.99 |
| --- | --- | --- | --- | --- |
| AI builds / month | 3 previews | 10 | 40 | 150 |
| Song Spark | Preview | ✓ | ✓ | ✓ |
| Promo Writer | Preview | ✓ | ✓ | ✓ |
| Cover Art Studio | — | ✓ | ✓ | ✓ |
| Story & Stage Coach | — | ✓ | ✓ | ✓ |
| Beat Builder AI | — | — | ✓ | ✓ |
| Vocal Coach | — | — | ✓ | ✓ |
| Release Planner | — | — | ✓ | ✓ |
| Mastering Assist | — | — | — | ✓ |
| Audience Coach | — | — | — | ✓ |
| Collab Match | — | — | — | ✓ |
| Support | Community | Getting-started help | Standard | Priority |
