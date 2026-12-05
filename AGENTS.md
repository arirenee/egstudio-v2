# EG Studio repository instructions for agents

## Mission
This repository is the production website for EG Studio at egstudio.tech (GitHub Pages from `main`).
Every merge to `main` redeploys the live site. Never commit to `main` directly; work on a branch and open a PR.

## Current offer and delivery (source of truth: the live system)
- One live offer: the Agency Clip Pack, $199 one time, five finished vertical videos from one recording up to 60 minutes.
- Human moment selection, checked captions, supplied brand styling, five hook or title suggestions, one consolidated revision round.
- Delivery happens in a private EG Studio Google Drive project workspace created per order and shared only with the
  buyer's Google account ("01 Recording and branding" in, "02 Finished clips" out). It is not an agency-owned folder.
- Each paid order gets an order reference `EG-YYYYMMDD-XXXXXX` (Pacific date of payment).
- Delivery clock: starts at the later of "all required materials received" and "required NDA signed"; the due time is
  three calendar days later at the same Pacific clock time. It never starts at payment. Revisions: one calendar day after
  consolidated feedback. All operational times are America/Los_Angeles.
- No subscription, no mandatory sales call, no contact with agency end clients.
- Customer facing copy uses no hyphens or dashes (the order reference format is the only exception).

Retired offers: the $300 3-Clip Starter and the $1,500 15-video Sprint. They are not sold and not fulfilled
automatically. Backend code still recognizes their identifiers only so a stray payment is recorded and ops is alerted.
Offer identifiers (`episode_to_shorts`, `episode`) are documented in docs/offer-identifiers.md.

## Commercial priority
The primary goal is a paying customer and a repeatable profitable offer. Revenue/customer evidence outranks internal preference.

When evaluating offers, prioritize:
1. Evidence that buyers already pay for the service.
2. Clear, easy-to-buy packaging.
3. Competitive entry price or better value per deliverable.
4. Healthy fulfillment economics.
5. Fast turnaround and low operational complexity.
6. Strong fit with a no-call/self-serve buying flow.
7. Ability to launch with EG Studio's existing editing capability.

## Research rules
For competitor, pricing, offer, review, or market research:
- Use current public web evidence.
- Record source URLs and observation date.
- Label material statements as Fact, Hypothesis, or Unknown.
- Never invent prices, customers, sales volume, testimonials, guarantees, review sentiment, turnaround, or company performance.
- Distinguish direct evidence from inference.
- Use multiple sources when a claim materially affects the recommendation.
- Prefer competitors with visible offers, pricing, purchase flows, reviews, or substantial customer proof.
- Look for customer complaints and buying friction, especially forced sales calls, hidden pricing, unclear scope, slow turnaround, revision limits, cancellation friction, and inconsistent quality.
- Do not copy proprietary copy, branding, layout, illustrations, or creative assets verbatim. Extract business-model patterns and improve them for EG Studio.

## Offer research output
When asked to research new offers, compare at least:
- Target buyer
- Customer job-to-be-done
- Deliverables
- Entry price
- Effective price per deliverable where calculable
- Subscription vs one-time
- Turnaround
- Revisions
- Source-footage limits
- Onboarding requirements
- Call required vs self-serve
- Refund/cancellation terms
- Guarantees/risk reversal
- Proof/trust signals
- Upsells
- Customer complaint signals
- Operational complexity
- Likely margin pressure
- Source URLs
- Fact / Hypothesis / Unknown status

Finish research with:
1. The strongest market pattern.
2. The biggest exploitable customer-friction gap.
3. Three concrete EG Studio offer candidates.
4. A scored comparison of those three.
5. One recommended offer to test first.
6. The exact evidence that would falsify the recommendation.

## Change-control rules
Research first. Do not edit the customer-facing website merely because an idea sounds better.

Unless Edward explicitly approves implementation:
- Do not modify HTML/CSS/JS, checkout links, pricing, Stripe, onboarding, analytics, legal pages, DNS, or deployment settings.
- Do not merge, deploy Supabase functions, or change Supabase secrets.
- Do not disable the live checkout or the active Stripe Payment Link.
- Do not claim a test has passed unless it was actually run.

For any approved implementation:
- Work on a branch and open a PR against `main`; never push to `main`.
- Preserve existing working functionality unless the approved change requires otherwise.
- Run the tests (`node --test tests/*.test.ts`, `node --experimental-transform-types tests/agency-onboarding.mjs`,
  `node tests/agency-intake.mjs`, `node --experimental-transform-types tests/job-clock.mjs`, `node tests/order-recording.mjs`,
  `python qa/sitewide_copy_qa.py`) and include results, rollback and deploy steps in the PR.

## Decision standard
Do not recommend a major pivot from one anecdote. Prefer converging evidence from competitor packaging, public pricing, reviews/customer complaints, search demand, and EG Studio's fulfillment economics.

When evidence is weak, say Unknown and propose the cheapest test that can produce customer evidence.
