# Liem Vora: Personal Website

A small, responsive site for projects, accomplishments, arrangements, photography, and service requests.

## Pages

- `/`: Home
- `/projects`: Projects
- `accomplishments.html`: Music, athletics, and coaching
- `arrangements.html`: Sheet music arrangements
- `/services`: Photography, piano lessons, viola lessons
- `/gallery`: Photography gallery (R2)
- `/web`: Members area (approved waitlist only)
- `/admin`: Private content editor

## Stack

- Cloudflare Worker (`master`), with static assets from `./public`
- D1 database `portfolio-content` for content, bookings, and news
- R2 bucket `portfolio-gallery` for photos
- Cloudflare Email Service for booking notices
- Clerk for sign-in and admin access

`wrangler.jsonc` is the source of truth for bindings and config.

## Database Setup

- New database: run `migrations/0001_site_content.sql` in the D1 Console.
- Existing database: run migrations 0002, 0003, 0004, and 0008 in order, once each.
- Migration 0002 adds Home, moves Projects to `/projects`, and sets the default links.
- Migration 0003 splits the `δ` logo from the site name, `Liem Vora`.
- Migration 0004 adds Services, Gallery, bookings, and a unique index that blocks double-booked times.
- Migration 0008 adds progressive gallery image fields.

After upgrading, check that:

- `services` and `gallery` rows exist.
- The Projects slug is `projects`.
- Accomplishments has no blocks.
- The site name is `Liem Vora`.

### Integrity Checks

Run these in the D1 Console. The last two should return no rows.

```sql
SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';
SELECT 'pages' AS t, COUNT(*) AS n FROM pages
UNION ALL SELECT 'blocks', COUNT(*) FROM blocks
UNION ALL SELECT 'nav_items', COUNT(*) FROM nav_items;
SELECT slug, title FROM pages;
SELECT * FROM nav_items ORDER BY position;
SELECT b.id FROM blocks b LEFT JOIN pages p ON p.id = b.page_id WHERE p.id IS NULL;
SELECT id FROM blocks WHERE content IS NULL OR trim(content) = '';
```

## Configuration

Set these in `wrangler.jsonc`, not as dashboard copies:

- `CLERK_PUBLISHABLE_KEY`: Publishable key for the Clerk app
- `CLERK_ISSUER`: JWT issuer for that app
- `CLERK_JWKS_URL`: JWKS endpoint for that app
- `CLERK_ADMIN_USER_ID` or `CLERK_ADMIN_USER_IDS`: Admin accounts (comma-separated for several)

Changing the Clerk app or domain means updating all four together. Never commit a Clerk secret key.

### Worker Secrets

- `BOOKING_EMAIL_TO`: Verified destination address
- `BOOKING_EMAIL_FROM`: Address on the verified sending domain

The Clerk browser SDK (`clerk-js` and `@clerk/ui`) is self-hosted from `public/assets/vendor/` rather than loaded from a CDN: visitor content blockers kill `cdn.jsdelivr.net`, and the sign-in button (hidden until the SDK boots) would never appear. Both bundles lazy-load webpack chunks resolved next to the bundle file, so `vendor/` also holds every chunk file of the pinned build (names carry a per-build hash: `*_ui_<hash>_1.46.0.js`, `*_clerk.browser_<hash>_6.48.1.js`). To update, copy the whole set from the new release (`@clerk/clerk-js` and `@clerk/ui` `dist/` files matching the new build hash — or all of them), change the two main `src` paths in `src/templates/web-gate.html` and `admin.html`, and update the version pins in `tests/header.test.mjs`. Note `wrangler dev` cannot exercise sign-in: Clerk rejects the production publishable key from a `localhost` origin.
Without these, bookings still save as pending, but no email goes out.

## Deploying

- The Cloudflare Workers Build deploys with `wrangler deploy`.
- `run_worker_first: true` routes every request through `src/worker.js`.
- Templates, Worker code, SQL, and tests stay out of `public/` (see `.assetsignore`).

Because `/browse/proxy` is public, any visitor can route an https request through liemvora.cc. That is the accepted trade of putting the tool on the open site: the hard refusals below stay in force, and `WEB_PROXY_BLOCKLIST` is the brake if a site is ever abused — add its domain and it (plus subdomains) is refused at every entry point. Proxied documents load in a sandboxed opaque origin (iframe `sandbox` plus a matching CSP header, never `allow-same-origin`): a hostile page can run its scripts, but it can never read the site's session, cookies, or admin APIs — and upstream `Refresh:` redirects and host headers are stripped so nothing inside a frame can leave the proxy's validation.
## Members Area and Waitlist

- Only approved waitlist members see `/web`. Admin accounts always pass.
- Visitors join through the form (`POST /api/waitlist`). Clerk stores the entry.
- Approve entries in the Clerk dashboard. Access takes effect within about a minute.
- Set the secret with `wrangler secret put CLERK_SECRET_KEY`, for production and preview.
- Enable the waitlist in Clerk, with approval mode on.
- Clerk browser files live in `public/assets/vendor/`. To update them, replace both files and update the two `src` paths and the test.
- `wrangler dev` can't test sign-in, because Clerk rejects localhost.

## Web Page Viewer

- `/browse` and `/web/proxy` open pages in a frame.
- Plain words become a web search.
- The Worker strips cookies and auth headers, and removes framing blocks.
- Block domains with `WEB_PROXY_BLOCKLIST` in `wrangler.jsonc`.
- Built-in refusals: HTTPS only, no ports, no credentials, no IP addresses, no localhost or `.local` or `.internal` hosts.
- Known limits: login-only sites and heavy JavaScript pages may not render.

## Editing Content

- Sign in at `/admin` with an admin Clerk account.
- Edit branding, navigation, pages, projects, accomplishments, arrangements, services, availability, gallery, bookings, and news.
- Lesson slots are 60 minutes. Bookings stay pending until you confirm them.
- Gallery uploads take JPEG, PNG, WebP, AVIF, or GIF, up to 90 MB. Alt text is required.
- Photos over 20 MB are resized to 2560 px WebP in the browser.
- Clerk redirects: use `https://www.liemvora.cc/admin` for sign-in and sign-up, and `https://www.liemvora.cc/` after sign-out.
- Keep sign-up limited to your admin account.

## Tech News

- Stored in the D1 `news_items` table, served at `/api/news`.
- Edit it in the admin Tech news editor, or insert rows directly.
- The News and Home pages have no static fallback content.
