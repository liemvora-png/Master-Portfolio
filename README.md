# Liem Vora — Personal website

A minimal, responsive website with projects, accomplishments, arrangements, photography, and a service-request flow. Public pages use plain HTML/CSS with browser JavaScript for live D1 content and form controls.

## Pages

- `/` — home
- `/projects` — projects
- `accomplishments.html` — music, athletics, and coaching highlights
- `arrangements.html` — sheet music arrangements
- `/services` — photography, piano lessons, and viola lessons
- `/gallery` — R2-backed photography gallery
- `/web` — members area, reserved for approved waitlist members
- `/admin` — private visual content editor

## Cloudflare Worker setup

`wrangler.jsonc` is the deployment source of truth for the `master` Worker, static assets, D1 binding, R2 bucket, email binding, and Clerk public configuration for the admin routes.

The D1 database ID is already set in `wrangler.jsonc`. For a new database, create a D1 database named `portfolio-content`, then paste and run the complete [`migrations/0001_site_content.sql`](migrations/0001_site_content.sql) file in the D1 Console. It creates the `pages`, `blocks`, and `nav_items` tables used by the console checks below, plus `site_settings` for shared brand/footer text.

For an existing database created with the earlier seed, run [`migrations/0002_home_projects_empty_accomplishments.sql`](migrations/0002_home_projects_empty_accomplishments.sql) once. It adds the home page, moves the projects slug and navigation to `/projects`, replaces the navigation with the four default links, removes the seeded accomplishments so they can be managed in the editor, and updates the shared brand to `δ`.

To separate the lowercase delta logo from the site name in the header, run [`migrations/0003_separate_logo_and_site_name.sql`](migrations/0003_separate_logo_and_site_name.sql) once after migration 0002. It changes the default site name from `δ` to `Liem Vora`; your custom site name is preserved if you already changed it.

Run [`migrations/0004_services_gallery_bookings.sql`](migrations/0004_services_gallery_bookings.sql) after the earlier migrations. It adds the Services and Gallery pages and navigation links, default offerings and lesson windows, photo metadata, and private lesson bookings. It also creates a partial unique index preventing two non-cancelled bookings for the same date and time.

The fresh seed contains 6 pages, 2 project blocks, no accomplishment blocks, and 6 navigation links. `blocks.content` stores each item as JSON text and `blocks.type` identifies whether the item is a project, accomplishment, or arrangement. These console checks should work as written:

```sql
SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';

SELECT sql FROM sqlite_master WHERE type='table';

SELECT 'pages' AS t, COUNT(*) AS n FROM pages
UNION ALL SELECT 'blocks', COUNT(*) FROM blocks
UNION ALL SELECT 'nav_items', COUNT(*) FROM nav_items;

SELECT slug, title FROM pages;

SELECT p.slug, b.position, b.type, substr(b.content, 1, 60) AS preview
FROM blocks b JOIN pages p ON p.id = b.page_id
ORDER BY p.slug, b.position;

SELECT * FROM nav_items ORDER BY position;

SELECT b.id FROM blocks b LEFT JOIN pages p ON p.id = b.page_id WHERE p.id IS NULL;

SELECT id FROM blocks WHERE content IS NULL OR trim(content) = '';
```

The final two integrity checks should return no rows. After upgrading, confirm the `services` and `gallery` rows exist, the projects slug is `projects`, accomplishments has no blocks, and the site name is `Liem Vora`.

The `DB` binding and the Clerk variables are declared in `wrangler.jsonc`; do not also add dashboard-only copies. Set `CLERK_PUBLISHABLE_KEY` to the publishable key for the selected Clerk application, `CLERK_ISSUER` to that application's JWT issuer, `CLERK_JWKS_URL` to its JWKS endpoint, and `CLERK_ADMIN_USER_ID` to the Clerk account allowed to edit the site; `CLERK_ADMIN_USER_IDS` accepts a comma-separated list when several accounts should have access. The browser uses Clerk for sign-in and the Worker validates the Clerk JWT signature, issuer, expiry, and user ID before returning the editor or accepting writes. Never put a Clerk secret key in this repository.

User IDs and the JWT issuer belong to a single Clerk application, so changing the application or its primary domain means updating all four variables together; tokens from the previous application or domain are rejected. Each rejection names the account id and issuer that were actually seen, so a rejected sign-in reports the values to put here.

The existing Cloudflare Workers Build can continue deploying from this repository with `wrangler deploy`. The asset directory is `./public`, and `run_worker_first: true` sends every request through `src/worker.js`. The Worker serves templates imported from `src/templates/`, uses D1 for content and bookings, stores gallery objects in the configured R2 bucket, and sends booking notices through the Email Service binding. The templates, Worker code, SQL, and tests are not in the public directory; `.assetsignore` also excludes `src` and other repository files.

Create an R2 bucket named `portfolio-gallery` to match the `GALLERY` binding in `wrangler.jsonc`.

Run [`migrations/0008_gallery_progressive_images.sql`](migrations/0008_gallery_progressive_images.sql) once to add low and medium image URL fields for progressive gallery loading. Existing gallery rows remain valid and automatically fall back to their original `image_url`.

For booking email, configure Cloudflare Email Service (outbound sending) in addition to any Email Routing you use for inbound mail. Onboard/verify a sender domain with Email Service, and verify the Gmail destination address as an allowed recipient. Add Worker secrets named `BOOKING_EMAIL_TO` (your verified Gmail destination) and `BOOKING_EMAIL_FROM` (an address on the verified sending domain). The destination and sender are not included in the repository, and the Gmail address is never displayed publicly. Without these values, the Worker still saves the request as pending but reports that email notification is not configured.

Tech news is stored in the D1 `news_items` table and served only through `/api/news`. The News and Home pages do not contain static article fallback content. Use the admin Tech news editor or insert/update `news_items` directly to publish or remove digest entries.

Keep the admin routes protected by Clerk regardless of the hostname used to reach the Worker. The API does not trust browser cookies or the visibility of the admin page; every admin request must include a valid Clerk bearer token.

## Members area and waitlist

`/web` is served only to approved waitlist members. The Worker verifies the visitor's Clerk session token (signature, issuer, expiry, same JWKS path as the admin routes), then looks the account up in the Clerk Backend API by `user id`, takes its primary email, and checks the matching waitlist entry: `invited` or `completed` pass, `pending` stays queued, `rejected` and missing entries are denied. Admin accounts in `CLERK_ADMIN_USER_ID(S)` always pass. The member page is never sent to an unapproved visitor; denied visitors get the gate page with sign-in and the join form.

Setup:

1. Enable the waitlist for the Clerk application in the Clerk dashboard. In dashboard-based approval mode, new sign-ups are blocked until an entry is approved, and approved members receive Clerk's invitation email.
2. Set the secret: `wrangler secret put CLERK_SECRET_KEY` (and the same for the preview environment). The secret key never goes into `wrangler.jsonc` or the repository. Without it, `/web` shows a setup notice on the gate page and joining reports the waitlist is unavailable.

Flow: a visitor joins through the form on `/web` (`POST /api/waitlist`, public), Clerk stores the email and dedupes on rejoin, the owner approves entries in the Clerk dashboard, the member signs in with the same email, and `/web` opens for that session. Approving takes effect within a minute: per-isolate decision caches expire after 60 seconds for passes and 15 seconds for denials. Clerk API failures fail closed with a retry message.

The Clerk browser SDK (`clerk-js` and `@clerk/ui`) is self-hosted from `public/assets/vendor/` rather than loaded from a CDN: visitor content blockers kill `cdn.jsdelivr.net`, and the sign-in button (hidden until the SDK boots) would never appear. Both bundles lazy-load webpack chunks resolved next to the bundle file, so `vendor/` also holds every chunk file of the pinned build (names carry a per-build hash: `*_ui_<hash>_1.46.0.js`, `*_clerk.browser_<hash>_6.48.1.js`). To update, copy the whole set from the new release (`@clerk/clerk-js` and `@clerk/ui` `dist/` files matching the new build hash — or all of them), change the two main `src` paths in `src/templates/web-gate.html` and `admin.html`, and update the version pins in `tests/header.test.mjs`. Note `wrangler dev` cannot exercise sign-in: Clerk rejects the production publishable key from a `localhost` origin.

### Web access (page viewer)

The viewer lives on the public site: `/browse` carries an address box that opens pages in a frame (`GET /browse/proxy?url=https://…`), and the members page repeats the tool gated behind sign-in (`GET /web/proxy`). The box accepts plain addresses — `wikipedia.org/wiki/Pong` gets the `https://` scheme filled in — and plain words that are not an address (`cat pictures`, a name, a question) become a web search: the result page is proxied into the frame and its result links keep navigating inside it. As the visitor types, previously opened pages and searches are suggested from that browser's history. The Worker fetches the target with cookies and auth headers stripped at both ends, drops headers that block framing (`X-Frame-Options`, CSP) and upstream `Set-Cookie`s, injects a `<base>` so images and styles load from the source site, and a click-handler so links keep navigating through the proxy inside the frame. Responses are `no-store` and `noindex`.

Because `/browse/proxy` is public, any visitor can route an https request through liemvora.cc. That is the accepted trade of putting the tool on the open site: the hard refusals below stay in force, and `WEB_PROXY_BLOCKLIST` is the brake if a site is ever abused — add its domain and it (plus subdomains) is refused at every entry point. Proxied documents load in a sandboxed opaque origin (iframe `sandbox` plus a matching CSP header, never `allow-same-origin`): a hostile page can run its scripts, but it can never read the site's session, cookies, or admin APIs — and upstream `Refresh:` redirects and host headers are stripped so nothing inside a frame can leave the proxy's validation.

Any https site can be read unless the owner blocks it: `WEB_PROXY_BLOCKLIST` in `wrangler.jsonc` (comma-separated; an entry blocks itself and its subdomains; empty or unset blocks nothing extra). Each redirect hop is re-checked against the same rules. Some refusals are hard-coded regardless of the list: https only, no ports, no credentials in the URL, no IP addresses, and no `localhost`/`.local`/`.internal` hosts.

Known limits, by design: it is a reading proxy. Sites that require login, run heavy client-side JavaScript, or rely on `fetch`/XHR to their own API will render partially or not at all; upstream `meta` refresh pages are neutralized. The proxy fetches as the Worker, not as the visitor, so source-side geolocation and rate limits see Cloudflare (Wikimedia in particular bot-blocks Cloudflare egress from time to time). Searches run through Bing's plain-HTML results page; a search engine may answer with a bot-check page instead of results.

## Editing content

Open `/admin` and sign in with the configured Clerk admin user. The labeled editor manages site branding, navigation, page copy, projects, accomplishments, arrangements, services, lesson availability, gallery photos, and booking requests. Arrangement entries can include an optional date. Lesson availability is entered as weekly windows or date-specific overrides; each appointment reserves one 60-minute slot. Requests remain pending until manually confirmed. Optional service prices are shown only when set. Gallery uploads accept JPEG, PNG, WebP, AVIF, and GIF up to 90 MB each; photos up to 20 MB upload at full quality, photos over 20 MB are resized to 2560 px WebP in the browser before upload, and alt text is required.

For Clerk application-domain redirects, use `https://www.liemvora.cc/admin` for sign-in and sign-up, and `https://www.liemvora.cc/` after sign-out. Keep sign-up restricted to the intended admin account.

Page copy is stored in `pages`, listed content in ordered `blocks`, navigation in `nav_items`, and shared brand/footer text in `site_settings`. The service manager edits `services`, `availability`, `photo_gallery`, and private `lesson_bookings`. Booking request data is never returned by public APIs.

Changes in D1 become the source for the public pages on their next load. If the API is temporarily unavailable, the existing HTML copy remains visible and the page displays a small notice.
