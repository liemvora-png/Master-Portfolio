// Members page web access: the form points the frame at /web/proxy, which
// refuses blocklisted and unsafe targets. The server gates the frame itself,
// so a signed-out or unapproved visitor sees the gate page inside it.
// The address box fills in the https scheme when it is missing and offers
// the most recent matching page from this browser's history.
(() => {
  const form = document.querySelector("#browse-form");
  const input = document.querySelector("#browse-url");
  const frame = document.querySelector("#web-frame");
  const status = document.querySelector("#browse-status");
  const suggestions = document.querySelector("#browse-history");
  if (!form || !input || !frame || !status || !suggestions) return;

  const HISTORY_KEY = "web-access-history";
  const HISTORY_CAP = 15;
  // Pages point the frame at their own proxy: /web/proxy is gated,
  // /browse/proxy is public. Fallback keeps old markup working.
  const PROXY_BASE = document.body.dataset.proxyBase || "/web/proxy";
  let expectedSrc = null;

  function readHistory() {
    try {
      const stored = JSON.parse(localStorage.getItem(HISTORY_KEY));
      return Array.isArray(stored) ? stored.filter((item) => typeof item === "string") : [];
    } catch {
      return [];
    }
  }

  function remember(target) {
    const seen = readHistory().filter((item) => item !== target);
    seen.unshift(target);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(seen.slice(0, HISTORY_CAP)));
    } catch {
      // Private mode or full storage: the datalist just stays short.
    }
    renderSuggestions();
  }

  // Members type addresses, not URIs: fill in the scheme the browser needs.
  function normalize(raw) {
    const value = String(raw || "").trim();
    if (!value) return "";
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value;
    if (value.startsWith("//")) return `https:${value}`;
    return `https://${value}`;
  }

  // A "closest path" is a previous page this input resembles: the stored URL
  // begins with what is typed, or the typed text (scheme-less included)
  // matches somewhere inside it. Most recent first.
  function matchingEntries(current) {
    const history = readHistory();
    const typed = String(current || "").trim().toLowerCase();
    if (!typed) return history.slice(0, 10);
    const bare = typed.replace(/^https?:\/\//, "");
    return history.filter((entry) => {
      const full = entry.toLowerCase();
      return full.startsWith(typed)
        || full.replace(/^https:\/\//, "").startsWith(bare)
        || full.includes(bare);
    }).slice(0, 10);
  }

  function renderSuggestions(current) {
    suggestions.textContent = "";
    for (const entry of matchingEntries(current)) {
      const option = document.createElement("option");
      option.value = entry;
      suggestions.appendChild(option);
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const candidate = normalize(input.value);
    let target = null;
    try {
      target = new URL(candidate);
    } catch {
      // Bad address: the status line says so, nothing loads.
    }
    const protocolOk = target && (target.protocol === "https:" || target.protocol === "http:");
    const hostOk = target && target.hostname.includes(".");
    if (!target || !protocolOk || !hostOk) {
      status.dataset.state = "error";
      status.textContent = "Type a full address or domain, like wikipedia.org/wiki/Pong.";
      return;
    }
    const href = target.href;
    status.dataset.state = "pending";
    status.textContent = "Opening...";
    expectedSrc = `${PROXY_BASE}?url=${encodeURIComponent(href)}`;
    frame.hidden = false;
    frame.src = expectedSrc;
    remember(href);
  });

  input.addEventListener("input", () => renderSuggestions(input.value));
  input.addEventListener("focus", () => renderSuggestions(input.value));

  frame.addEventListener("load", () => {
    // Only the first load of the submitted address counts; in-frame link
    // navigation after that stays quiet.
    if (!expectedSrc || frame.src !== new URL(expectedSrc, location.href).href) return;
    expectedSrc = null;
    status.dataset.state = "success";
    status.textContent = "Opened. If the frame shows a notice instead, that site is blocked here.";
  });

  renderSuggestions("");
})();
