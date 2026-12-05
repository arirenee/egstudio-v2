-- Phase 3: order reference, delivery evidence, retired offer status. Additive only; no existing row is modified.
-- NOT APPLIED. Apply only as step 1 of docs/phase3-merge-deploy-runbook.md, before deploying client-onboarding.
alter table public.client_onboarding_jobs
  add column if not exists order_reference text,
  add column if not exists paid_at timestamptz,            -- Stripe event.created of the paid event
  add column if not exists welcome_message_id text;        -- Resend message id of the welcome email (delivery evidence)

create unique index if not exists client_onboarding_jobs_order_reference_key
  on public.client_onboarding_jobs (order_reference) where order_reference is not null;

alter table public.client_onboarding_jobs drop constraint if exists client_onboarding_jobs_order_reference_format;
alter table public.client_onboarding_jobs
  add constraint client_onboarding_jobs_order_reference_format
  check (order_reference is null or order_reference ~ '^EG-[0-9]{8}-[0-9A-HJKMNP-TV-Z]{6}$');

-- Retired offers (3-Clip Starter, Sprint) are recorded but never fulfilled automatically.
alter table public.client_onboarding_jobs drop constraint if exists client_onboarding_jobs_status_check;
alter table public.client_onboarding_jobs add constraint client_onboarding_jobs_status_check
  check (status = any (array['pending','processing','complete','failed','access_failed','legacy_no_fulfillment']));

-- Rollback (drops only the new objects; existing data untouched). Run only after rolling back the function:
-- alter table public.client_onboarding_jobs drop constraint if exists client_onboarding_jobs_status_check;
-- alter table public.client_onboarding_jobs add constraint client_onboarding_jobs_status_check
--   check (status = any (array['pending','processing','complete','failed','access_failed']));  -- fails if legacy rows exist; set them to 'failed' first
-- alter table public.client_onboarding_jobs drop constraint if exists client_onboarding_jobs_order_reference_format;
-- drop index if exists public.client_onboarding_jobs_order_reference_key;
-- Columns order_reference, paid_at, welcome_message_id may be left in place (harmless) to keep the references issued.
