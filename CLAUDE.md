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
  runs vitest (`supabase/tests`, 141 tests) then the browser E2E (`e2e/supabase-e2e.mjs`, 208 checks). The E2E expects a freshly reset DB.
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

Deployed and checked on 1 Dec 2026: website files live == repository, `/robots.txt` and `/sitemap.xml` serve the real files,
no console errors on the shop or the admin login (the logged-in Orders screens were not checked from a session).

"Contact seller" products (1 Dec 2026): migration `20261201000001_contact_seller` applied to the live DB. Admin product form has a
"Contact seller" switch (price optional); the shop shows "Contact seller" + WhatsApp / call instead of the price and cart, and the
server refuses them in quotes and checkout. Tests: `supabase/tests/contact-seller.test.ts`, E2E section 6g.
Phone fix (1 Dec 2026): the WhatsApp / Call buttons of a contact-seller product wrap on a phone (`.buy-row.ask`); E2E checks 390px.
Ad videos (1 Dec 2026): English + Sinhala 9:16 ads made from the real product photos, voiceover and music from ElevenLabs
(voices "Laurel" EN and "Achin - Sri Lanka" SI, model eleven_v4; spell phone numbers as words or they are read as amounts).
Higgsfield had only 1.32 credits (a video needs 5+), so it was not used.
Site images (9 Dec 2026): `assets/site/cat-<slug>.webp` (12 categories) and `col-<slug>.webp` (7 collections), product-only
studio pictures on transparent backgrounds made with ElevenLabs (Seedream 5.5, 1:1, 1K, transparent), trimmed to 640 px WebP.
The live categories / collections and the card banners Factory Prices, Winter Drop, Time to Shine point to them (image_url).
More site images (11 Dec 2026, same style): country cards use `assets/site/from-<code>.webp` (cn, us, au, gb, ae, jp, lk; landmark
miniatures, `fromPic()` in `js/app.js`, unknown codes keep only the badge) and the 5 import steps use `assets/site/step-1..5.webp`.
Admin login background (11 Dec 2026): planes, a cargo ship, delivery trucks and bikes move along the routes (SVG `<defs>` in
`admin/index.html`, colours as fill attributes because page CSS does not reach `<use>` copies). They are moved by `admin/login-fx.js`
(requestAnimationFrame along the lane paths; SVG SMIL looked frozen on the owner's phone). The vehicles are realistic side-view pictures
(`assets/site/fx-plane|ship|truck|bike.webp`, ElevenLabs Seedream 5.5, transparent). They always drive at full speed, also with reduced motion
(many Windows PCs): the owner wants them moving everywhere and asked for no pause button.
Maintenance mode (14 Dec 2026): migration `20261214000001_maintenance_mode` applied to the live DB. Admin, Store Settings, panel
"Website open / closed" (needs settings.write) calls `admin_set_maintenance(p_on, p_message)`; the flag is `app.site_content` key `maintenance`.
While closed the shop shows only a "We'll be back soon" page (`closedPage()` in `js/api.js`, CSS `.closed-page`; the admin's preview iframe
still shows the shop), `quote_cart` and `place_order` refuse (hint `conflict`); `place_order`'s body now lives in `app.place_order_open`.
Public `site_status()` returns the flag; a closed page re-checks every minute and reloads when reopened. Tests: `supabase/tests/maintenance.test.ts`, E2E 6h.
Product photos are never AI-made: they stay the owner's real photos.
Local test note: in a fresh container run `npm ci` in `supabase/tests`, `e2e` and `vps/worker` first; the E2E only passes after
vitest (as `run-tests.sh` does), not straight after a bare `db reset`.

**Still to do:**
2. Google Search Console: the HTML-file verification `google14ad7712a7221b6e.html` is live at the site root (13 Dec 2026, served with 200
   via `deploy/_redirects`; keep it, removing it un-verifies the site). Verified; `sitemap.xml` submitted 13 Dec 2026
   (first showed "Couldn't fetch", but URL Inspection live test of the sitemap said "URL is available to Google": wait for Google to re-read).
3. Trustpilot: owner creates a free business account for `sourceconnectglobal.com`; footer link "Review us on Trustpilot" points to
   `https://www.trustpilot.com/evaluate/sourceconnectglobal.com` (not yet checked from a session — trustpilot.com was unreachable).
4. Live has 3 old orders (2 delivered, 1 packing); to delete one it must be cancelled first (delivered → needs a refund record).

## Rules
- No pull requests unless asked. Commit trailer as the session says. No model names in commits or code.
- Do not activate live PayHere payments without the owner's written approval. Do not buy paid services.
- Do not touch the other Supabase project (hmkflbkmdhrimlkbzdsj, "Rucarft web site").
