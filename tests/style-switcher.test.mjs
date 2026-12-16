import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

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

function readTemplate(name) {
  return readFileSync(new URL(`../src/templates/${name}`, import.meta.url), "utf8");
}

test("every template ships a Style control in .header-actions after the theme toggle", () => {
  for (const templateName of templates) {
    const template = readTemplate(templateName);
    const zone = template.slice(template.indexOf('class="header-actions"'), template.indexOf("</header>"));
    assert.ok(zone.includes("data-style-toggle"), `${templateName} header needs the Style button`);
    assert.ok(zone.includes('data-style-option="default"'), `${templateName} needs the Default option`);
    assert.ok(zone.includes('data-style-option="liquid-glass"'), `${templateName} needs the Liquid glass option`);
    assert.ok(
      zone.indexOf("data-theme-toggle") < zone.indexOf("data-style-toggle"),
      `${templateName} Style control must sit after the theme toggle`
    );
    assert.match(zone, /class="style-toggle"[^>]*type="button"/, `${templateName} Style control must be a real button`);
    assert.match(zone, /data-style-toggle[^>]*aria-haspopup="true"[^>]*aria-expanded="false"/);
    assert.match(zone, /data-style-menu[^>]*role="menu"[^>]*hidden/);
    assert.match(zone, /role="menuitemradio"[^>]*aria-checked=/, `${templateName} options must be radio menu items`);
  }
});

test("the style menu is hidden until opened", () => {
  const styles = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(styles, /\.style-menu\s*\{[^}]*display:\s*flex/, "the menu is display:flex when open");
  assert.match(styles, /\.style-menu\[hidden\]\s*\{[^}]*display:\s*none/, "display:flex overrides the UA [hidden] rule, so the hidden state needs an explicit rule");
});

test("the saved style is applied before first paint in every template", () => {
  for (const templateName of templates) {
    const template = readTemplate(templateName);
    const head = template.slice(0, template.indexOf("</head>"));
    assert.match(head, /localStorage\.getItem\("siteStyle"\)/, `${templateName} must read the saved style`);
    assert.match(head, /setAttribute\("data-style", "liquid-glass"\)/, `${templateName} must set data-style pre-paint`);
    assert.match(head, /prefers-reduced-transparency: reduce/, `${templateName} pre-paint must honour reduced transparency`);
    assert.ok(head.indexOf("siteStyle") < head.indexOf("<link"), `${templateName} style must be applied before stylesheets load`);
  }
});

test("liquid glass is one token-only override block with mandatory fallbacks", () => {
  const styles = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");

  const blocks = styles.match(/html\[data-style="liquid-glass"\]\s*\{/g) || [];
  assert.equal(blocks.length, 2, "exactly one glass block plus one @supports fallback, no per-component glass rules");
  for (const m of styles.matchAll(/html\[data-style="liquid-glass"\]\s*\{([^}]*)\}/g)) {
    for (const decl of m[1].split(";")) {
      if (decl.trim()) {
        assert.match(decl.trim(), /^--[\w-]+\s*:/, `glass override must set custom properties only, got: ${decl.trim()}`);
      }
    }
  }

  assert.match(styles, /@media \(prefers-reduced-transparency: no-preference\)\s*\{\s*\/\*|@media \(prefers-reduced-transparency: no-preference\) \{[\s\S]*?html\[data-style="liquid-glass"\]/,
    "glass block must be gated by prefers-reduced-transparency");
  assert.match(styles, /@supports not \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\)/,
    "panels must fall back to solid when backdrop-filter is unsupported");
  assert.match(styles, /backdrop-filter: var\(--panel-blur\)/, "frost must be wired through the token, not per style");
  assert.ok(/--panel-soft-bg:\s*transparent;/.test(styles), "default style keeps today's transparent cards");
});

// Behaviour: run the shipped switcher code (the marked block in site.js)
// against a minimal DOM stub and click it.
test("clicking the Style control puts data-style on the html element", async () => {
  const siteScript = readFileSync(new URL("../public/assets/site.js", import.meta.url), "utf8");
  const start = "// === site-style-switcher:start ===";
  const end = "// === site-style-switcher:end ===";
  const startAt = siteScript.indexOf(start);
  const endAt = siteScript.indexOf(end);
  assert.ok(startAt >= 0 && endAt > startAt, "site.js must contain the marked style-switcher block");
  const code = siteScript.slice(startAt, endAt);

  function makeElement(attrs = {}, dataset = {}) {
    const listeners = new Map();
    const el = {
      attrs: { ...attrs },
      dataset,
      hidden: false,
      focused: false,
      getAttribute(name) {
        return name in el.attrs ? el.attrs[name] : null;
      },
      setAttribute(name, value) {
        el.attrs[name] = String(value);
      },
      removeAttribute(name) {
        delete el.attrs[name];
      },
      focus() {
        el.focused = true;
      },
      closest() {
        return null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event = {}) {
        for (const fn of listeners.get(type) || []) fn(event);
      }
    };
    return el;
  }

  const html = makeElement();
  const toggle = makeElement({ "aria-expanded": "false" });
  const menu = makeElement({}, {});
  menu.hidden = true;
  const defaultOption = makeElement({ "aria-checked": "true" }, { styleOption: "default" });
  const glassOption = makeElement({ "aria-checked": "false" }, { styleOption: "liquid-glass" });

  const documentListeners = new Map();
  const appended = [];
  const documentStub = {
    documentElement: html,
    body: { appendChild(node) { appended.push(node); } },
    createElement: () => makeElement(),
    getElementById: () => null,
    querySelector(selector) {
      if (selector === "[data-style-toggle]") return toggle;
      if (selector === "[data-style-menu]") return menu;
      if (selector === '[data-style-option][aria-checked="true"]') return defaultOption;
      if (selector === "[data-style-option]") return defaultOption;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "[data-style-option]") return [defaultOption, glassOption];
      return [];
    },
    addEventListener(type, fn) {
      if (!documentListeners.has(type)) documentListeners.set(type, []);
      documentListeners.get(type).push(fn);
    }
  };

  const store = new Map();
  const sandbox = {
    CSS: { supports: () => true },
    btoa: (binary) => btoa(binary),
    fetch: () => Promise.resolve({
      ok: true,
      arrayBuffer: () => Promise.resolve(new Uint8Array([137, 80, 78, 71]).buffer)
    }),
    document: documentStub,
    window: {
      matchMedia: () => ({ matches: false, addEventListener() {} })
    },
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, value)
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  sandbox.initStyleSwitcher();

  // Open the menu: aria-expanded flips and the menu becomes visible.
  toggle.dispatch("click");
  assert.equal(toggle.getAttribute("aria-expanded"), "true", "the Style button announces aria-expanded");
  assert.equal(menu.hidden, false, "the menu opens");

  // Click "Liquid glass": data-style lands on <html> and persists.
  glassOption.dispatch("click");
  await new Promise((resolve) => setTimeout(resolve, 0)); // let the async defs injection settle
  assert.equal(html.getAttribute("data-style"), "liquid-glass", "clicking the option sets data-style on the html element");
  assert.equal(html.getAttribute("data-lg-refract"), "on", "supported browsers also get data-lg-refract for the SVG filter token");
  assert.equal(appended.length, 1, "the SVG filter defs are injected exactly once");
  assert.ok(appended[0].innerHTML.includes('id="lg-refract"'), "the injected defs define the lg-refract filter");
  assert.equal(store.get("siteStyle"), "liquid-glass", "the choice is stored under siteStyle for the next load");
  assert.equal(glassOption.getAttribute("aria-checked"), "true", "the active option is marked");
  assert.equal(defaultOption.getAttribute("aria-checked"), "false");
  assert.equal(toggle.getAttribute("aria-expanded"), "false", "the menu closes after choosing");
  assert.equal(menu.hidden, true);

  // Back to Default.
  toggle.dispatch("click");
  defaultOption.dispatch("click");
  assert.equal(html.getAttribute("data-style"), null, "Default removes the data-style attribute (fallback)");
  assert.equal(html.getAttribute("data-lg-refract"), null, "Default also drops the SVG filter attribute");

  // Escape closes an open menu.
  toggle.dispatch("click");
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  for (const fn of documentListeners.get("keydown") || []) fn({ key: "Escape" });
  assert.equal(toggle.getAttribute("aria-expanded"), "false", "Escape closes the menu");
});

test("reduced-transparency keeps the Default style even when glass is stored", () => {
  const siteScript = readFileSync(new URL("../public/assets/site.js", import.meta.url), "utf8");
  const code = siteScript.slice(
    siteScript.indexOf("// === site-style-switcher:start ==="),
    siteScript.indexOf("// === site-style-switcher:end ===")
  );

  const html = { attrs: {}, getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; }, setAttribute(n, v) { this.attrs[n] = String(v); }, removeAttribute(n) { delete this.attrs[n]; } };
  const sandbox = {
    document: {
      documentElement: html,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {}
    },
    window: { matchMedia: () => ({ matches: true, addEventListener() {} }) }, // prefers-reduced-transparency: reduce
    localStorage: { getItem: (k) => (k === "siteStyle" ? "liquid-glass" : null), setItem() {} }
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  sandbox.applySiteStyle("liquid-glass");
  assert.equal(html.getAttribute("data-style"), null, "stored glass must not apply while reduced transparency is on");
});

test("liquid glass ships refraction + reflection maps wired through the frost token", () => {
  for (const asset of ["lg-displacement.png", "lg-specular.png"]) {
    const bytes = readFileSync(new URL(`../public/assets/${asset}`, import.meta.url));
    assert.ok(bytes.length > 1000, `${asset} must be a real generated map`);
    assert.equal(bytes.subarray(1, 4).toString("ascii"), "PNG", `${asset} must be a PNG`);
  }

  const siteScript = readFileSync(new URL("../public/assets/site.js", import.meta.url), "utf8");
  assert.match(siteScript, /<filter id="lg-refract"/, "site.js must define the lg-refract filter");
  assert.match(siteScript, /feDisplacementMap[^>]*xChannelSelector="R" yChannelSelector="G"/, "refraction must displace by map channels");
  assert.match(siteScript, /feComposite[^>]*operator="in"/, "the specular rim must mask the saturated layer");

  const styles = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(styles, /html\[data-style="liquid-glass"\]\[data-lg-refract="on"\]\s*\{/, "the refraction token must sit behind a feature-gated attribute");
  assert.match(styles, /--panel-blur:\s*url\(#lg-refract\)/, "refraction must upgrade the same frost token, not per-component rules");
});
