# Phase 3 merge and deploy runbook (one batched founder approval)

Prepared Dec 1, 2026 (PT). Nothing below has been run. Live checkout and the Stripe Payment Link stay active the whole time;
no Stripe account setting and no Supabase secret is changed. Supabase project `yrqpwpfpoplruqcaerdt`.

Baseline deployed versions (Dec 1, 2026): client-onboarding v17 (verify_jwt false), intake v26 (verify_jwt true),
stripe-order-webhook v15 (verify_jwt false), stripe-order-scan v11 (verify_jwt false). These are the rollback targets.

PRs: #71 publish scope + AGENTS.md, #69 order reference / job clock / email / legacy, #70 brief validation (replaces #68).

## 0. Pre checks (read only, 5 minutes)
1. `supabase secrets list --project-ref yrqpwpfpoplruqcaerdt` and confirm `SEND_PROJECT_BRIEF_EMAIL` is present.
   After #69 the duplicate email sends only if its value is exactly `true`; today it is `false` (the Oct 20 live order
   stayed `confirmation_status=pending`). Do not change it.
2. Confirm no order is mid flight: `select stripe_session_id,status from client_onboarding_jobs where status in ('pending','processing');` returns 0 rows.
3. PRs #69, #70, #71 are mergeable and their tests are listed in each PR.

## 1. Merge #71 (publish scope), first
Why first: later merges add docs and backend files that should not be served on egstudio.tech.
- Mark ready, merge (squash or merge commit, not rebase of others' history). Pages rebuilds automatically.
- Verify (2 to 5 minutes later): `https://egstudio.tech/` 200; `/payment-confirmed.html` 200; `/terms.html` 200;
  `/AGENTS.md`, `/README.md`, `/supabase/functions/intake/index.ts`, `/docs/conversion-readiness/README.md`,
  `/pinterest-diagnostic.html` return 404. Buy button still links to `buy.stripe.com/00wdR27qNc6IfXJ7419EI0f`.
- Rollback: revert the merge commit on main (PR), Pages republishes.

## 2. Apply the migration
`supabase/migrations/20261201_order_reference_delivery_clock.sql` (additive). SQL editor or `supabase db push`.
- Verify: `select column_name from information_schema.columns where table_name='client_onboarding_jobs' and column_name in ('order_reference','paid_at','welcome_message_id');` returns 3 rows;
  `select pg_get_constraintdef(oid) from pg_constraint where conname='client_onboarding_jobs_status_check';` includes `legacy_no_fulfillment`.
- Rollback: the commented block at the end of the migration (functions must be rolled back first).

## 3. Merge #69 and deploy its functions together (same sitting)
Merging changes no live behavior by itself (Pages serves no backend file after step 1). Then deploy from `main`:
```
supabase functions deploy client-onboarding   --project-ref yrqpwpfpoplruqcaerdt --no-verify-jwt
supabase functions deploy stripe-order-webhook --project-ref yrqpwpfpoplruqcaerdt --no-verify-jwt
supabase functions deploy stripe-order-scan   --project-ref yrqpwpfpoplruqcaerdt --no-verify-jwt
supabase functions deploy job-clock           --project-ref yrqpwpfpoplruqcaerdt --no-verify-jwt
```
(client-onboarding and job-clock import `supabase/functions/_shared/`; the CLI bundles it.)
- Verify:
  - Stripe Dashboard test mode: one test checkout on the test Payment Link (or `stripe trigger checkout.session.completed` with `metadata.offer=episode_to_shorts`).
  - `select order_reference, status, welcome_message_id from client_onboarding_jobs order by created_at desc limit 1;` shows `EG-YYYYMMDD-XXXXXX`, `complete`, a Resend id.
  - ops@egstudio.tech receives exactly one `[TEST] Your Agency Clip Pack order EG-…: private project link`; no second "Payment received" email.
  - Notion EG Client Jobs: new Test row with Order reference, Package `Agency Clip Pack`, Due date empty.
  - Drive: workspace `TEST - <name> | Agency Clip Pack | EG-…` with the two subfolders and the brief doc.
  - Resend the same Stripe event from the Dashboard: no new folder, row or email; same reference.
- Rollback: redeploy the baseline versions (Dashboard > Edge Functions > version history, or deploy from the commit before the merge). Revert the merge commit.

## 4. Schedule job-clock
SQL (uses the existing Vault secret `eg_scan_token`; no new secret):
```sql
select cron.schedule('eg-job-clock', '*/15 * * * *', $$
  select net.http_post(
    url := 'https://yrqpwpfpoplruqcaerdt.supabase.co/functions/v1/job-clock',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type','application/json',
      'x-eg-scan-token', (select decrypted_secret from vault.decrypted_secrets where name = 'eg_scan_token')),
    timeout_milliseconds := 15000) $$);
```
- Verify first with a dry run (writes nothing): the same `net.http_post` once with body `'{"dry_run":true}'::jsonb`, then
  `select status_code, content from net._http_response order by created desc limit 1;` shows `dry_run:true` and the planned changes.
  Then on the test Notion row set Materials received to a date WITH a time and confirm, after the next run, Delivery clock start = that time and Due date = 3 calendar days later (Pacific).
- Rollback: `select cron.unschedule('eg-job-clock');` (Notion values already written stay; edit by hand if needed).

## 5. Merge #70 and deploy intake together
Website change (confirmation page). Deploy intake immediately after the merge so page and function match:
```
supabase functions deploy intake --project-ref yrqpwpfpoplruqcaerdt
```
- Verify: open `https://egstudio.tech/payment-confirmed.html?session_id=<test session from step 3>`; the order reference shows; submitting without agency name, audience, style or branding is blocked; a complete brief saves (`select project_name, left(avoid_notes,200) from intake_submissions order by created_at desc limit 1;`) and ops gets one intake notification.
- Rollback: revert the merge commit and redeploy intake v26.
- Then close #68 with a link to #70 (its branch is kept).

## 6. Later cleanup (separate approval, after one live order goes through)
Remove the disabled `sendConfirmation` path from stripe-order-webhook and stripe-order-scan, keeping order recording.
Optional: enable the proposed CI checks by moving `docs/ci-proposed/*.yml` into `.github/workflows/` (needs a token with workflow scope or the GitHub web editor).
