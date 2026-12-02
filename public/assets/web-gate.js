// Gate page behavior: Clerk sign-in and waitlist join. The server already
// decided access; this script only offers sign-in and the join form.
(() => {
  const signInButton = document.querySelector("#web-sign-in");
  const form = document.querySelector("#waitlist-form");
  const waitlistStatus = document.querySelector("#waitlist-status");
  const clerkScript = document.querySelector('script[src*="@clerk/clerk-js@"]');
  const DEFAULT_CLERK_PUBLISHABLE_KEY = "pk_live_Y2xlcmsubGllbXZvcmEuY2Mk";

  function waitForClerk() {
    return new Promise((resolve, reject) => {
      const deadline = Date.now() + 10000;
      const check = () => {
        if (window.Clerk) return resolve(window.Clerk);
        if (Date.now() >= deadline) return reject(new Error("Clerk failed to load."));
        window.setTimeout(check, 50);
      };
      check();
    });
  }

  async function loadClerk() {
    const publishableKey = clerkScript?.dataset.clerkPublishableKey || DEFAULT_CLERK_PUBLISHABLE_KEY;
    const clerk = await waitForClerk();
    await clerk.load({
      publishableKey,
      ui: { ClerkUI: window.__internal_ClerkUICtor }
    });
    return clerk;
  }

  loadClerk().then((clerk) => {
    // Signed in but the server still shows the gate: the waitlist entry is
    // the gate, and its state is already in the status line above.
    if (clerk.user) return;
    signInButton.hidden = false;
    signInButton.addEventListener("click", () => clerk.openSignIn({
      fallbackRedirectUrl: "/web"
    }));
  }).catch(() => {
    // No sign-in available; the waitlist form below still works.
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = new FormData(form).get("email");
    const submit = form.querySelector("button[type=submit]");
    submit.disabled = true;
    waitlistStatus.dataset.state = "pending";
    waitlistStatus.textContent = "Sending…";
    try {
      const response = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email })
      });
      const body = await response.json().catch(() => null);
      if (response.ok) {
        waitlistStatus.dataset.state = "success";
        waitlistStatus.textContent = body?.status === "completed"
          ? "That email is already approved. Sign in above to open the page."
          : "You're on the list. Watch your inbox for the approval email.";
        form.reset();
      } else {
        waitlistStatus.dataset.state = "error";
        waitlistStatus.textContent = body?.error || "The waitlist is unavailable right now. Try again later.";
      }
    } catch {
      waitlistStatus.dataset.state = "error";
      waitlistStatus.textContent = "The waitlist is unavailable right now. Try again later.";
    } finally {
      submit.disabled = false;
    }
  });
})();
