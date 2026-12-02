# EG Studio Production Website

Production repository for the live EG Studio website at [egstudio.tech](https://egstudio.tech/).

## Repository roles

- **Production:** [egstudio-v2](https://github.com/arirenee/egstudio-v2) powers the public website at egstudio.tech.
- **Historical:** [egstudio-core](https://github.com/arirenee/egstudio-core) and [egstudio-homepage](https://github.com/arirenee/egstudio-homepage) keep earlier site experiments. Their GitHub Pages sites are unpublished (a `pages-unpublished-2026-12-01` tag marks the last published commit). They are not staging for this site.
- **Archived:** [eg-studio-website](https://github.com/arirenee/eg-studio-website) is read only.

Do not treat this repository as a staging sandbox. `main` is protected: changes go through a pull request. Every merge to `main` redeploys egstudio.tech.

Website publishing scope is set by `_config.yml` (internal files are excluded from egstudio.tech; see docs/internal-files.md). Existing deployment, checkout, analytics, and intake configuration remain managed by this repository.

## Analytics / tracking

Shared script: `assets/js/eg-tracking.js` (loaded on all public pages).

- PostHog only initializes on `egstudio.tech` / `www.egstudio.tech`. GitHub Pages previews (`arirenee.github.io`), localhost and other hosts send nothing.
- Internal opt-out: open any page with `?internal=1`. This sets `localStorage.eg_internal=1` and calls `posthog.opt_out_capturing()` on every later visit in that browser. Use `?internal=0` to clear it and opt back in.
- Every `buy.stripe.com` link click fires `checkout_cta_clicked` with `page_path`, `offer: 'episode_to_shorts'`, `placement`, `sku` (from `data-sku`, if set) and `utm_source/medium/campaign`.
- Stripe links get the current page's UTM params plus `client_reference_id = <utm_source>__<utm_campaign>__<posthog distinct_id, first 12 chars>` (non `[A-Za-z0-9_-]` chars become `_`, max 200). With no UTMs it is `direct`. The link is refreshed on mousedown/touch so the distinct_id is included once PostHog has loaded. Existing link query params (e.g. prefilled_email) are kept.
