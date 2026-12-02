// Members page web access: the form points the frame at /web/proxy, which
// only answers for allowlisted sites. The server gates the frame itself, so
// a signed-out or unapproved visitor sees the gate page inside it.
(() => {
  const form = document.querySelector("#browse-form");
  const frame = document.querySelector("#web-frame");
  const status = document.querySelector("#browse-status");
  if (!form || !frame || !status) return;

  let expectedSrc = null;

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const raw = String(new FormData(form).get("url") || "").trim();
    let target = null;
    try {
      target = new URL(raw);
    } catch {
      // Bad address: the status line says so, nothing loads.
    }
    if (!target || (target.protocol !== "https:" && target.protocol !== "http:")) {
      status.dataset.state = "error";
      status.textContent = "Enter the full address, https:// and all.";
      return;
    }
    status.dataset.state = "pending";
    status.textContent = "Opening…";
    expectedSrc = `/web/proxy?url=${encodeURIComponent(target.href)}`;
    frame.hidden = false;
    frame.src = expectedSrc;
  });

  frame.addEventListener("load", () => {
    // Only the first load of the submitted address counts; in-frame link
    // navigation after that stays quiet.
    if (!expectedSrc || frame.src !== new URL(expectedSrc, location.href).href) return;
    expectedSrc = null;
    status.dataset.state = "success";
    status.textContent = "Opened. If the frame shows a notice instead, that site is not on the allowlist.";
  });
})();
