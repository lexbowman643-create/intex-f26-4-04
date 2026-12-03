# Targeted QA remediation — December 3, 2026

This addendum supersedes the earlier unconditional-sounding “no unresolved defect” wording. Application changes are prepared on `fix/targeted-qa-final`; merge and deployment require approval. No production records, normalization data, credentials, permissions, or AWS settings were changed in this remediation session.

## Performance

The existing images remain the source artwork. Bundled responsive WebP variants replace oversized PNG/JPEG transfers, with AVIF plus WebP fallback for the hero. Mobile hero source selection accounts for `object-fit: cover` height so the image is not enlarged from a tiny landscape thumbnail. The hero has high fetch priority; secondary images are lazy and low priority. WOFF2 retains the same fonts and licenses. Text assets and public HTML negotiate gzip. Content-hashed images receive one-year immutable caching; mutable assets revalidate with weak ETags, including conditional 304 responses. Public HTML keeps its existing no-store behavior where dynamically rendered.

Controlled before/after: isolated Express/PGlite servers, identical 390×844 viewport, cache disabled, service workers blocked, 500 kbps up/down, 400 ms latency, CPU slowdown 4×, three sequential cold runs per version. No production writes or external providers. These are lab measurements, not field percentiles. The pre-fix hosted observation was 98.580 s LCP; the controlled baseline reproduced it.

| Metric | Before, runs 1 / 2 / 3 | Final candidate, runs 1 / 2 / 3 |
| --- | --- | --- |
| LCP (s) | 98.396 / 98.364 / 98.376 | 7.336 / 7.288 / 7.324 |
| FCP (s) | 3.236 / 3.216 / 3.172 | 1.740 / 1.708 / 1.748 |
| Resource transfer, excluding document | approximately 6.1 MB | 425,218 bytes each |
| CLS | 0.00153 each | 0.00153 each |

Median LCP improved about **92.6%**. Initial text appears at approximately 1.7 s; hero completion still takes approximately 7.3 s on this deliberately constrained profile. This is not a claim of sub-2.5-second LCP. Contact and Donate were not given new repeated performance measurements because the critical defect was Home; the shared fonts/assets improve their payload too. Hosted after-deployment measurement remains pending.

The first candidate measured 9.208 / 9.524 / 9.620 s LCP and 667,195 bytes; font compression, AVIF, and text compression produced the final values above. Original evidence is retained separately, not overwritten.

## Accessibility and responsive design

Gold changed from `#c6a15d` to `#d4af6a`, preserving the palette while resolving the six identified text-contrast failures. Compact map inset title becomes “Temotu”; the caption retains its geographic explanation. Inset text scaling is bounded; compact inset scale annotations are omitted and the main scale has one label, preventing collisions.

Final axe-core 4.10.3 scan: zero automated WCAG 2 A/AA and 2.1 AA violations on nine primary pages. Layout checks at 320, 390, 768 and 1440 px: no document overflow or offscreen map labels. Saved screenshots were visually inspected; lazy images were also scrolled into view and decoded. The incomplete SVG/image contrast checks and screen-reader acceptance remain manual, not silently treated as passes.

## Photo integration

Based on photo commit `6a498f4ee7f249b5a583bfe2ab7057b9250012a3`; its app and sync files were not edited here. The separate main deployment run `47086057373` succeeded during this work. Publicly served `app.js` and `sync.js` match that commit ignoring checkout line endings. This was an independent existing deployment, not initiated by this remediation session.

Chromium and WebKit photo regression passed: picker attributes for camera versus gallery, visible previews/counts/removal, cancellation, offline persistence, upload states, errors/retry and byte-exact resumed upload. Native iOS/Android chooser behavior, permissions, cold offline launch across OS termination, and physical background synchronization still need a device. Browser emulation cannot certify these.

## Content cleanup

Authenticated read-only inspection identified exactly one unintended published story: **content item 1**, slug `test-web-address`, title **Test Content**. The existing editor has a **Take off the public site** button (`POST /admin/content/1/unpublish`) which preserves versions and records an audit event. Approval is required before using it. No records have been deleted or unpublished here.

Three legitimate bundled stories and the managed Home/About sections are preserved. Other QA stories visible in the content list were already unpublished or consent-withdrawn. No evidence justified deleting demo businesses/projects. They remain intact.

## Classification and provider separation

Rules now recognize broader education/basic-needs/employment vocabulary, ignore explicitly rejected interests, preserve ambiguous pillars for review, infer intent only when the form type is unspecified, and parse giving amounts numerically. Short acknowledgements, research links, or a scam topic alone no longer prove spam. Promotional-topic plus promotional-language evidence is required. This remains a heuristic: negation, adversarial spam and multi-intent language cannot be exhaustively understood.

| Set | Exact all-fields match | Type | Pillar | Value | Spam |
| --- | --- | --- | --- | --- | --- |
| Original 30, before | 23/30 | 29/30 | 26/30 | 29/30 | 28/30 |
| Original 30, after | 30/30 | 30/30 | 30/30 | 30/30 | 30/30 |
| Independent 24, after | 24/24 | 24/24 | 24/24 | 24/24 | 24/24 |

All quality results above are **rules only**, with zero external calls. The independent set covers plural vocabulary, missing/short messages, multiple pillars, explicit category preservation, research links, promotional spam, inference ambiguity and amount ranges. An initial multi-pillar edge-case failure was resolved by retaining uncertainty rather than choosing a pillar based on keyword counts; the expected label was not weakened. These are authored diagnostic cases, not an independently adjudicated production benchmark.

Provider output must now satisfy the category/pillar/value/boolean schema; invalid output is labeled rules fallback. Provider exceptions no longer print arbitrary error text. Transport/schema tests use mocked responses and do not count as live provider accuracy.

`node scripts/evaluate-triage.mjs --output=...` evaluates the committed 54 fictional cases offline without a database. Live mode additionally requires `--provider --approved-external` and a credential in the process environment, only after human approval. It allows only official Gemini/Anthropic HTTPS hosts, caps calls at the case count, records numeric usage, separates provider from fallback metrics, and stops on the first fallback/configuration failure. It does not read `.env` or create application records.

Hosted Settings says “Gemini connected”; that means configuration is present, not that a response succeeded. The repository default is `gemini-3.5-flash`; the deployed model override and current Developer API availability/pricing still need verification before a paid run. Do not silently switch models. The provider sees only categorical facts derived locally, preserving the existing privacy boundary.

Cost planning: fallback has no provider token charge. Formula: `(input_tokens × input_rate + billed_output_tokens × output_rate) / 1,000,000`, including thinking tokens where billed. At the illustrative Google Cloud standard Gemini 3.5 Flash rates of $1.50 input / $9.00 output per million tokens, 250 input plus 200 billed output tokens costs about $0.00218 per classification ($2.18/1,000; $0.118 for 54). At 2,348 output tokens, the same input assumption gives approximately $1.16 for 54. These are planning examples, **not verified billing for this Developer API account**. Verify exact model/tier before approval; actual usage and charge remain unmeasured. Sources checked December 3: [Google Cloud pricing](https://cloud.google.com/model-garden/pricing) and [Developer API pricing](https://aistudio.google.com/docs/pricing).

## Security and hosted acceptance

Read-only AWS console: RDS `intex-db` publicly accessible, inbound `0.0.0.0/0` plus application security group; automated backups enabled with one-day retention. No restore was performed. Existing sanitized handoff evidence identifies TCP 5432. Hosted sign-in and staff pages still show MFA testing bypass. App code defaults to full MFA when the setting is absent/off and invalidates bypass-created sessions when it is disabled.

Current tracked text files and focused repository-history searches found no matches for the scanned Google/AWS/Stripe/private-key credential formats. This is not proof that the previously exposed Gemini credential was rotated, or that all possible secret formats were scanned. The supplied handoff still requires key rotation and removal of obsolete Facebook environment variables. Facebook login code is absent; legitimate share links remain. No key values were printed or committed.

Prior verified grants show application `audit_log` SELECT/INSERT only; the owner can mutate it. Current role attributes, sequence/default grants and live permissions remain unverified. A read-only SQL review is supplied separately; no permission or schema change was made.

Using the existing authenticated admin session, Dashboard, Inquiries, Field entries, Site content, University projects, Donations and Settings rendered. These are read-only page checks, not write/persistence certification. Settings reports Stripe TEST mode and an email sender. Newsletter fails explicitly because `newsletter_issues` is missing; this confirms the older schema discrepancy. Do not run the whole schema blindly or alter the normalization workstream. A separately reviewed, approved schema reconciliation is needed if hosted newsletter acceptance is required.

## Tests and release status

- 23 targeted integration/unit checks passed, including existing auth/MFA/security checks and new asset/cache and classifier regressions.
- 5 media/asset checks passed, including four Chromium/WebKit browser checks (documentary plus photo workflows) and asset/cache validation. The asset check is shared with the 23-check run; **27 distinct checks**, not 28. An additional 17 CRM-email/newsletter regression checks passed, bringing the targeted total to **44 distinct checks**.
- Two old expectations were updated for intentional behavior: lazy video thumbnail and WOFF2 content type. The tests still verify load/decoding, CSP and valid font responses.
- No whole local suite was rerun; CI may run its required complete suite on the review branch.
- The runtime bundle validated successfully with 160 files. Runtime packaging must include `image-manifest.json`, optimized assets and WOFF2/AVIF support. No new runtime npm dependency or database migration is required.
- Merge/deployment and production changes remain gated on user approval. After deployment, verify the exact version, both `/health` hosts, new asset hashes/cache headers, public layouts and a cold performance sample.

## Approval-dependent and physical tasks

See `acceptance-approval-plan.md` for the exact content action, provider evaluation budget, test recipient/account requirements, safe MFA transition, staged RDS/credential changes and deployment sequence. Keep these distinct from already-passed isolated tests. Human content/privacy acceptance, physical device behavior and a real backup restore remain unresolved.
