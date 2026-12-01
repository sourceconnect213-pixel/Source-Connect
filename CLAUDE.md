# Source Connect Global — notes for Claude sessions

Online fashion shop (Sri Lanka) with a Seller Center admin. Live: https://sourceconnectglobal.com — admin: https://sourceconnectglobal.com/admin/

## Talking to the owner
- Reply in **romanized Sinhala** (Sinhala in Latin letters), short and step by step.
- The owner wants no mistakes: verify everything (tests, screenshots, live checks) before saying it is done.
- Never ask for or repeat passwords, PINs or secret keys in chat.

## Where things are
- Work branch: `claude/supabase-vps7-hybrid` (CI: `.github/workflows/supabase.yml` runs the tests, then deploys to Cloudflare Pages project `source-connect`, which serves sourceconnectglobal.com).
  Do not touch branch `claude/meka-admin-panel-website-gu6dxg` (old GitHub Pages site).
- The repository moved to `sourceconnect213-pixel/Source-Connect`.
- Storefront: `index.html`, `js/app.js` (routes, pages), `js/motion.js`, `js/fx.js`, `css/style.css`, `css/site-glass.css`.
- Admin: `admin/index.html`, `admin/admin.js`, `admin/admin-side.js`, `admin/admin.css`, `admin/admin-glass.css`.
- Data layer: `js/supabase-backend.js` maps `SCG.api(method, path, body)` to Supabase RPCs / Edge Functions.
- Backend: Supabase project `nuqmaiybqmuvtfnjdzvn`. Schema `app` (forced RLS); `public` SECURITY DEFINER functions with
  `SET search_path = ''`, checking `app.require_perm(...)`; main admin = staff with the `owner` role (`app.is_main_admin()`).
  Migrations in `supabase/migrations/`, Edge Functions in `supabase/functions/` (admin-staff, checkout, payhere-notify, track-order, return-photo).
- Policy pages: `privacy.html`, `terms.html`, `returns.html`. SEO: `robots.txt`, `sitemap.xml`, JSON-LD + Open Graph in `index.html`, share card `assets/og-card.jpg`.
- Contact: phone +94 77 346 9895, email sourceconnect213@gmail.com, WhatsApp 94773469895.
  Bank transfer: Commercial Bank, Kandy branch, SHWGC Karunarathne, 8040069245.

## Tests (run before every push)
- `bash tools/dev/run-tests.sh` — starts the local Supabase stack (`tools/dev/stack-up.sh`, needs Docker), resets the DB,
  runs vitest (`supabase/tests`, 129 tests) then the browser E2E (`e2e/supabase-e2e.mjs`, 191 checks). The E2E expects a freshly reset DB.
- `node tools/dev/orders_shots.mjs <local anon key> <outDir>` — admin order/customer screens: screenshots + axe (needs `axe-core` installed in `e2e/`).
- `bash tools/dev/verify-live.sh` — live site files == repository files.
- Playwright: use the copy in `e2e/node_modules` (Chromium is pre-installed; do not run `playwright install`).

## Skills in this repo (`.claude/skills`)
- `ui-ux-pro-max` (design rules, palettes, UX checks; `python3 -I .claude/skills/ui-ux-pro-max/scripts/search.py ...`), `theme-factory`, `webapp-testing`.

## Design rules already in place
- Cream / off-white glass look, navy `#0b2a6f` and red `#d7141a`; lining figures for numbers; 44px touch targets; reduced-motion respected.
- Motion: add-to-cart flight, checkout truck, category orbit, ripple and card tilt (`js/fx.js`), admin login motion.

## State on 1 Dec 2026 (pick up here)
Done and live on the backend:
- Migration `20261130000001_order_admin_tools` applied to the live DB (order photos, customer order list, main-admin two-step delete of
  closed orders and customer accounts, unique tracking token and courier tracking number, retired order numbers).
- Edge Function `admin-staff` v15 (adds `customer-delete`).
- Bank details set in the live DB.

**Still to do:**
1. Deploy the website files (commit `23a306c` was pushed with `[skip ci]` so the UI would not go live before the DB change).
   Run the "Supabase hybrid" workflow on branch `claude/supabase-vps7-hybrid` (Actions → Run workflow), or push a commit.
   Then check live: Orders opens on "New orders" with a count, Accept, item photos, customer → orders, two-step delete,
   `/robots.txt` and `/sitemap.xml` serve the real files, no console errors.
2. Google Search Console: owner adds Domain property `sourceconnectglobal.com` (Cloudflare auto-verify or a TXT record), then submits `sitemap.xml`.
3. Trustpilot: owner creates a free business account for `sourceconnectglobal.com`; footer link "Review us on Trustpilot" points to
   `https://www.trustpilot.com/evaluate/sourceconnectglobal.com` (not yet checked from a session — trustpilot.com was unreachable).
4. Live has 3 old orders (2 delivered, 1 packing); to delete one it must be cancelled first (delivered → needs a refund record).

## Rules
- No pull requests unless asked. Commit trailer as the session says. No model names in commits or code.
- Do not activate live PayHere payments without the owner's written approval. Do not buy paid services.
- Do not touch the other Supabase project (hmkflbkmdhrimlkbzdsj, "Rucarft web site").
