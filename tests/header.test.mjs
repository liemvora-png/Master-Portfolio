import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { createWorker } from "../src/worker-handler.js";

const templates = [
  "home.html",
  "projects.html",
  "accomplishments.html",
  "arrangements.html",
  "services.html",
  "gallery.html",
  "browse.html",
  "web.html",
  "web-gate.html",
  "admin.html"
];

test("every page uses the same header navigation order and keeps Admin in the footer", () => {
  let expectedNavigation;

  for (const templateName of templates) {
    const template = readFileSync(new URL(`../src/templates/${templateName}`, import.meta.url), "utf8");
    const navigation = template.match(/<nav class="site-nav"[^>]*>([\s\S]*?)<\/nav>/);
    assert.ok(navigation, `${templateName} should have the shared navigation`);

    const links = [...navigation[1].matchAll(/<a href="([^"]+)"/g)].map(([, href]) => href);
    if (expectedNavigation) assert.deepEqual(links, expectedNavigation, `${templateName} navigation order`);
    else expectedNavigation = links;
    assert.ok(!links.includes("/"), `${templateName} navigation should not contain a Home link`);
    assert.doesNotMatch(navigation[1], />Home<\/a>/, `${templateName} navigation should not contain a Home link`);
    assert.ok(!links.includes("/browse"), `${templateName} navigation should not contain Web access`);

    const header = template.match(/<header class="site-header">[\s\S]*?<\/header>/);
    assert.ok(header, `${templateName} should have the shared header`);
    assert.doesNotMatch(header[0], /admin-entry-button/, `${templateName} header should not contain Admin`);
    const footer = template.match(/<footer class="site-footer">[\s\S]*?<\/footer>/);
    assert.ok(footer, `${templateName} should have the shared footer`);
    assert.match(footer[0], /<a href="\/browse"/, `${templateName} footer should include Web access`);
    assert.match(footer[0], /<a class="admin-entry-button" href="\/admin"/, `${templateName} footer should include Admin`);
    if (templateName === "admin.html") {
      assert.match(footer[0], /<a class="admin-entry-button" href="\/admin" aria-current="page"/, "admin footer link should mark the current page");
    }
    assert.match(template, /<button class="menu-toggle"/, `${templateName} should include the always-visible menu button`);
    assert.match(template, /aria-controls="site-navigation"/);
  }
});

test("the wordmark is the home link and marks the current page on home", () => {
  const home = readFileSync(new URL("../src/templates/home.html", import.meta.url), "utf8");
  const other = readFileSync(new URL("../src/templates/projects.html", import.meta.url), "utf8");
  assert.match(home, /<a class="wordmark" href="\/" aria-label="Liem Vora home" aria-current="page">/);
  assert.match(other, /<a class="wordmark" href="\/" aria-label="Liem Vora home">/);
});

test("public pages lead with the title and ship no kicker line", () => {
  for (const templateName of ["projects.html", "accomplishments.html", "arrangements.html", "services.html", "gallery.html", "admin.html"]) {
    const template = readFileSync(new URL(`../src/templates/${templateName}`, import.meta.url), "utf8");
    assert.doesNotMatch(template, /class="eyebrow"/, `${templateName} should not ship an eyebrow kicker`);
    assert.match(template, /class="intro"[^>]*>\s*<h1/, `${templateName} should open its intro with the title`);
  }
});

test("desktop breakpoint exposes full navigation and hides the burger", () => {
  const styles = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  const script = readFileSync(new URL("../public/assets/site.js", import.meta.url), "utf8");

  assert.match(styles, /@media \(min-width: 1100px\)[\s\S]*\.menu-toggle\s*\{\s*display:\s*none;/);
  assert.match(styles, /@media \(min-width: 1100px\)[\s\S]*\.site-header > \.site-nav[\s\S]*display:\s*flex/);
  assert.match(script, /min-width: 1100px/);
});

test("burger button keeps identical dimensions and never recolors", () => {
  const styles = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");

  assert.match(
    styles,
    /\.menu-toggle\s*\{[^}]*width:\s*40px;[^}]*height:\s*40px;/,
    "the burger button should declare an explicit square box matching the theme-toggle's 40px size"
  );
  assert.ok(
    !/\.menu-toggle(?::hover|:active)[^{]*\{/.test(styles),
    "the burger button should not recolor on hover or press"
  );
  assert.ok(
    (styles.match(/\.menu-toggle-line\s*\{[^}]*height:/g) || []).length === 1,
    "there should be exactly one burger line size rule so all lines share the same weight"
  );
});

test("home page welcomes visitors and displays its managed update time", () => {
  const home = readFileSync(new URL("../src/templates/home.html", import.meta.url), "utf8");
  const siteScript = readFileSync(new URL("../public/assets/site.js", import.meta.url), "utf8");
  const handler = readFileSync(new URL("../src/worker-handler.js", import.meta.url), "utf8");

  // The masthead note was removed; the intro now ends with the programme masthead.
  assert.doesNotMatch(home, /class="masthead-note"/);
  assert.match(home, /class="programme-masthead"/);
  // The stamp ships a server-rendered real default, never a stuck loading string.
  assert.match(home, /<time id="home-last-updated">__HOME_ISSUED__<\/time>/);
  assert.match(handler, /__HOME_ISSUED__/);
  assert.match(handler, /awaiting programme data/);
  // The stamp is the later of the last admin edit and the newest notice.
  assert.match(siteScript, /applyHomeStamp\(\)/);
  assert.match(siteScript, /dayLabel = "today"/);
  assert.match(siteScript, /dayLabel = "yesterday"/);
});

test("pages outside managed content keep live chrome without throwing", () => {
  const siteScript = readFileSync(new URL("../public/assets/site.js", import.meta.url), "utf8");
  // The members gate and member pages ship data-page="web", which the content
  // API does not manage; site.js must update chrome and return, not throw.
  assert.doesNotMatch(siteScript, /No managed content found/, "unmanaged pages must not error in loadManagedContent");
  assert.match(siteScript, /if \(!page\) \{[\s\S]*?applySharedChrome\(content\);[\s\S]*?return;/, "unmanaged pages still get shared chrome");
});

test("navigation is reachable in the shipped markup; only JS adds menu state", () => {
  for (const templateName of templates) {
    const template = readFileSync(new URL(`../src/templates/${templateName}`, import.meta.url), "utf8");
    assert.doesNotMatch(template, /<nav class="site-nav"[^>]*inert/, `${templateName} nav must not ship inert`);
    assert.doesNotMatch(template, /<nav class="site-nav"[^>]*aria-hidden/, `${templateName} nav must not ship aria-hidden`);
  }
});

test("home fold starts folded and only ever adds information", () => {
  const home = readFileSync(new URL("../src/templates/home.html", import.meta.url), "utf8");
  const homeScript = readFileSync(new URL("../public/assets/home.js", import.meta.url), "utf8");

  // The markup ships the full programme (no-JS sees all); JS folds at load and
  // the control then only ever adds (world states: "Full programme" / "At a glance").
  assert.match(home, /data-works-fold aria-expanded="false" aria-controls="works-list">Full programme<\/button>/);
  assert.match(home, /<ul class="works-list" id="works-list" data-fold="full">/);
  assert.match(homeScript, /localStorage\.getItem\("works-fold"\) !== "full"/);
  assert.match(homeScript, /glance \? "Full programme" : "At a glance"/);
  assert.doesNotMatch(homeScript, /foldBtn\.setAttribute\("aria-label"/, "the fold's accessible name must contain its visible text (WCAG 2.5.3)");
});

test("programme entries are flat running-order rows, not cards", () => {
  const styles = readFileSync(new URL("../public/assets/home.css", import.meta.url), "utf8");

  // DESIGN.md: three-column folio/name/arrow rows, hairline separators,
  // 1.2rem rhythm, the stamp the only shadow; no tilt, no lift, no card chrome.
  assert.match(styles, /\.programme-entry\s*\{[^}]*grid-template-columns:\s*3\.4rem minmax\(0, 1fr\) auto;/, "entries are the documented three-column rows");
  assert.match(styles, /\.programme-entry\s*\{[^}]*border-bottom:\s*1px solid var\(--line\);/, "rows separated by hairlines");
  assert.match(styles, /\.programme-entry\s*\{[^}]*padding-block:\s*1\.2rem;/, "entry-row rhythm is 1.2rem");
  assert.doesNotMatch(styles, /--tilt-x|--tilt-y|perspective\(|rotateX\(|scale\(1\.012\)/, "no tilt or card lift survives");
  assert.doesNotMatch(styles, /\.programme-entry\s*\{[^}]*(?:box-shadow|backdrop-filter|border-top:\s*3px)/, "entry rows carry no elevation, blur, or top border");
  // Hover vocabulary: name olive, hairline underline thickens to 2px.
  assert.match(styles, /\.entry-name\s*\{[^}]*text-decoration-thickness:\s*1px;/, "name sits underlined in a hairline");
  assert.match(styles, /\.entry-name:hover\s*\{[^}]*text-decoration-thickness:\s*2px;/, "hover thickens the underline");
  // Reveal still drives translate: a transform-based reveal would outrank rules.
  assert.match(styles, /\[data-reveal\]\s*\{[^}]*translate:/, "reveal must drive translate");
});

test("running-order entries name real artifacts and home uses one bounded news call", () => {
  const home = readFileSync(new URL("../src/templates/home.html", import.meta.url), "utf8");
  const siteScript = readFileSync(new URL("../public/assets/site.js", import.meta.url), "utf8");
  const homeScript = readFileSync(new URL("../public/assets/home.js", import.meta.url), "utf8");

  for (const key of ["projects", "arrangements", "gallery", "accomplishments"]) {
    assert.ok(home.includes(`data-entry-artifact="${key}"`), `home should carry an artifact slot for ${key}`);
  }
  assert.match(siteScript, /\/api\/news\?limit=\$\{HOME_NEWS_LIMIT\}/);
  assert.doesNotMatch(siteScript, /\/api\/news\?limit=1&offset=/, "no serial news waterfall");
  assert.doesNotMatch(homeScript, /fetch\("\/api\/news"/, "home.js must not fetch news a second time");
});

test("mobile chrome keeps 44px touch targets", () => {
  const styles = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  const mobile = styles.match(/@media \(max-width: 700px\)[\s\S]*?\.intro/);
  assert.ok(mobile, "mobile block should exist");
  assert.match(mobile[0], /\.menu-toggle\s*\{[^}]*width:\s*44px;/);
  assert.match(mobile[0], /\.theme-toggle\s*\{[^}]*min-height:\s*44px;/);
});

test("admin page passes the Clerk key to the browser SDK", () => {
  const admin = readFileSync(new URL("../src/templates/admin.html", import.meta.url), "utf8");
  assert.match(admin, /defer[\s\S]*crossorigin="anonymous"/);
  assert.match(admin, /data-clerk-publishable-key="__CLERK_PUBLISHABLE_KEY_ATTR__"/);
  assert.match(admin, /src="\/assets\/vendor\/clerk-6\.48\.1\.js"/);
  assert.match(admin, /src="\/assets\/vendor\/clerk-ui-1\.46\.0\.js"/);
  // The gate must load Clerk from this origin, not a CDN: visitor content
  // blockers kill cdn.jsdelivr.net and the hidden-until-loaded sign-in button
  // never appears. Self-hosted scripts dodge that.
  const webGate = readFileSync(new URL("../src/templates/web-gate.html", import.meta.url), "utf8");
  assert.doesNotMatch(admin, /cdn\.jsdelivr\.net/);
  assert.doesNotMatch(webGate, /cdn\.jsdelivr\.net/);
  assert.match(webGate, /id="clerk-js-script"[\s\S]*data-clerk-publishable-key="__CLERK_PUBLISHABLE_KEY_ATTR__"/);
});

test("members address box completes from browsing history", () => {
  const web = readFileSync(new URL("../src/templates/web.html", import.meta.url), "utf8");
  const browse = readFileSync(new URL("../public/assets/web-browse.js", import.meta.url), "utf8");
  // Datalist wiring: free-text input (type="url" would reject scheme-less
  // typing) bound to a history-fed datalist.
  assert.match(web, /id="browse-url"[^>]*list="browse-history"/);
  assert.match(web, /<datalist id="browse-history">/);
  assert.match(browse, /"web-access-history"/);
  assert.match(browse, /localStorage\.setItem\(HISTORY_KEY/);
  // Missing scheme is filled in client-side too, matching the server rule.
  assert.ok(browse.includes("return `https://${value}`;"));
  // Plain words search the web; both sides must agree on the engine.
  assert.match(browse, /https:\/\/www\.bing\.com\/search\?q=/);
  assert.ok(browse.includes("searchQuery("));
  // Each page points its frame at its own proxy: gated /web/proxy vs the
  // public /browse/proxy. The shared script must not hardcode one of them.
  assert.match(web, /data-proxy-base="\/web\/proxy"/);
  const browsePage = readFileSync(new URL("../src/templates/browse.html", import.meta.url), "utf8");
  assert.match(browsePage, /data-proxy-base="\/browse\/proxy"/);
  assert.match(browse, /dataset\.proxyBase/);
  // Proxied pages run in an opaque sandbox: never allow-same-origin, or the
  // embedded document could read this site's session cookies.
  for (const [name, page] of [["web.html", web], ["browse.html", browsePage]]) {
    assert.match(page, /id="web-frame"[^>]*sandbox="allow-scripts allow-forms allow-modals"/, `${name} iframe must be sandboxed`);
    assert.doesNotMatch(page, /sandbox="[^"]*allow-same-origin/, `${name} iframe must never allow same-origin`);
  }
});

test("vendored Clerk bundles ship their lazy webpack chunks", () => {
  // Both browser bundles resolve chunk URLs relative to their own script
  // path; every chunk name is <name>_<tag>_<hash>_<version>.js. If an update
  // changes the hash, the chunk files must be re-copied with it — this test
  // catches a vendored bundle whose chunks went missing or stale.
  const dir = new URL("../public/assets/vendor/", import.meta.url);
  const entries = new Set(readdirSync(dir));
  for (const [bundleFile, tag, probe] of [
    ["clerk-ui-1.46.0.js", "_ui_", "framework"],
    ["clerk-6.48.1.js", "_clerk.browser_", "vendors"]
  ]) {
    const bundle = readFileSync(new URL(bundleFile, dir), "utf8");
    const hash = bundle.match(/h=\(\)=>"([0-9a-f]{6,})"/)?.[1];
    assert.ok(hash, `${bundleFile} should expose its chunk hash`);
    // Chunk names are built as name + tag + hash.slice(0,6) + "_<version>.js".
    const version = bundle.match(/slice\(0,6\)\+"_([0-9.]+)\.js"/)?.[1];
    assert.ok(version, `${bundleFile} should encode its version in chunk names`);
    const chunk = `${probe}${tag}${hash.slice(0, 6)}_${version}.js`;
    assert.ok(entries.has(chunk), `${chunk} must be vendored next to ${bundleFile}`);
  }
});

test("wordmark is never underlined, Full programme is accent-filled, and footer reads DESIGNED WITH AI", () => {
  const styles = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  const homeStyles = readFileSync(new URL("../public/assets/home.css", import.meta.url), "utf8");

  assert.doesNotMatch(styles, /\.wordmark\[aria-current="page"\]\s*\{[^}]*text-decoration:\s*underline/);
  assert.match(homeStyles, /body\[data-page="home"\] \.works-fold\s*\{[^}]*background:\s*var\(--olive\);[^}]*color:\s*var\(--on-accent\);/s);

  for (const templateName of templates) {
    const html = readFileSync(new URL(`../src/templates/${templateName}`, import.meta.url), "utf8");
    assert.match(html, /DESIGNED WITH AI/, `${templateName} footer should read DESIGNED WITH AI`);
    assert.doesNotMatch(html, /MADE WITH CARE/, `${templateName} footer should not still read MADE WITH CARE`);
  }
  const newsHtml = readFileSync(new URL("../public/news/index.html", import.meta.url), "utf8");
  assert.match(newsHtml, /DESIGNED WITH AI/);
  assert.doesNotMatch(newsHtml, /MADE WITH CARE/);
});

test("every worker response carries the reviewed security header baseline", async () => {
  const worker = createWorker({});
  const res = await worker.fetch(new Request("http://localhost/api/missing"), {}, {});
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(res.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
  assert.equal(res.headers.get("X-Frame-Options"), "SAMEORIGIN");
  assert.equal(res.headers.get("Permissions-Policy"), "camera=(), microphone=(), geolocation=(), payment=()");
  assert.match(res.headers.get("Strict-Transport-Security"), /max-age=31536000/);
});

test("html pages ship CSP in report-only mode before enforcement", async () => {
  const worker = createWorker({ home: "<html>home __HOME_ISSUED__</html>" });
  const res = await worker.fetch(new Request("http://localhost/"), {}, {});
  const csp = res.headers.get("Content-Security-Policy-Report-Only");
  assert.ok(csp, "html responses must carry the report-only CSP");
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'self'/);
  assert.match(csp, /connect-src[^;]*clerk\.liemvora\.cc/);
  assert.equal(res.headers.get("Content-Security-Policy"), null, "enforcement stays off until the review completes");
});

test("reduced motion cuts motion but keeps non-motion feedback", () => {
  const styles = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.doesNotMatch(styles, /transition-duration:\s*0\.01ms !important/, "no blanket transition kill: it erases color/focus feedback");
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?animation-duration:\s*0\.01ms !important/, "animations are still cut");
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?scroll-behavior:\s*auto !important/);
});

test("theme toggle returns to the system theme by clearing the override", () => {
  const script = readFileSync(new URL("../public/assets/site.js", import.meta.url), "utf8");
  assert.match(script, /localStorage\.removeItem\("theme"\)/, "choosing the OS scheme clears the stored override");
  assert.doesNotMatch(script, /siteStyle|initStyleSwitcher/, "the removed style switcher must not linger");
});

test("first gallery image is eager while the rest stay lazy", () => {
  const script = readFileSync(new URL("../public/assets/gallery.js", import.meta.url), "utf8");
  assert.match(script, /index === 0[\s\S]{0,160}loading = "eager"/, "the first image must not wait behind the lazy queue");
  assert.match(script, /image\.loading = "lazy"/, "below-the-fold images stay lazy");
});

test("booking form errors are wired to the controls", () => {
  const script = readFileSync(new URL("../public/assets/services.js", import.meta.url), "utf8");
  assert.match(script, /setAttribute\("aria-invalid", "true"\)/);
  assert.match(script, /setAttribute\("aria-describedby", status\.id\)/);
  assert.match(script, /removeAttribute\("aria-invalid"\)/, "editing a field clears the error association");
});


