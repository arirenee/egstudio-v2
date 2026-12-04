# Offer identifiers (internal)

There is one live offer: the **Agency Clip Pack** ($199, five finished short videos).
Several older identifiers still appear in code and data. They are kept because Stripe, the database and
existing records depend on them. They are not customer facing and must not be shown as product names.

| Where | Identifier | Means | Why it is kept |
|---|---|---|---|
| Stripe Payment Link metadata | `offer=episode_to_shorts` | Agency Clip Pack | Set on the live Payment Link (plink_1UNN…). Changing it is a Stripe account change and would break matching. |
| `public.orders.offer`, `intake_submissions.offer`, `client_onboarding_jobs.package` | `episode` | Agency Clip Pack | Check constraints and existing rows use it. |
| intake `expected_sku` / GET `sku` | `episode` | Agency Clip Pack | payment-confirmed.html sends and checks it. |
| client-onboarding `PACKAGES.episode.name` | `Agency Clip Pack` | Agency Clip Pack | Feeds the Notion Package select and job title. Old Notion rows keep the option `Episode-to-Shorts`. |
| Notion Package option | `Episode-to-Shorts` | Agency Clip Pack (rows created before Phase 3) | Historical rows; do not rename the option. |
| metadata `starter`, `paid_test`; sku `test` | 3-Clip Starter | RETIRED | Recorded for reconciliation only. No workspace, Notion job or customer email. Ops is alerted. |
| metadata `sprint`; sku `sprint` | 15-video Sprint | RETIRED | Same as above. |

Order reference: `EG-YYYYMMDD-XXXXXX` (Pacific date of the verified payment, six characters from
`0123456789ABCDEFGHJKMNPQRSTVWXYZ`). Assigned once per paid Stripe session by client-onboarding, stored in
`client_onboarding_jobs.order_reference` and the Notion `Order reference` property, never regenerated.
Stripe `client_reference_id` is not used for it (that field carries attribution).
