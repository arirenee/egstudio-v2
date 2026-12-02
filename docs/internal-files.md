# Internal files in this public repository

GitHub Pages builds this repository into egstudio.tech. `_config.yml` excludes the files below so they are not
served on the website. They remain visible in the public GitHub repository and its history; none contains a secret
value (Phase 2 audit, Dec 1, 2026). If any must become private, copy it to the EG Studio operations Google Drive
and remove it here in a reviewed PR.

| Path | What it is | Served on egstudio.tech after `_config.yml` |
|---|---|---|
| AGENTS.md | Instructions for coding agents | No |
| README.md | Repository notes | No |
| docs/conversion-readiness/** | Internal conversion review, issue register, test logs | No |
| docs/offer-identifiers.md, docs/internal-files.md, docs/phase3-merge-deploy-runbook.md | Internal operations notes | No |
| research/OFFER_RESEARCH_BRIEF.md | Internal offer research | No |
| qa/*.py | Browser and copy QA scripts used by CI | No |
| tests/** | Unit and mocked integration tests | No |
| supabase/functions/**, supabase/migrations/** | Backend source (deployed separately to Supabase) | No |
| pinterest-diagnostic.html | Internal Pinterest tag diagnostic page | No |
| .github/** | Workflows (never served by Pages) | No |
