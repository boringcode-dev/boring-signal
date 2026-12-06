// Client behavior for the /notifications page: history-aware links back to
// the feed, in-place "View more" paging (no navigation), and recording the
// newest seen notification so the header dot clears (app.js syncs that
// timestamp across devices).
(() => {
  // Trusted Types policy for the server-rendered fragment appended below.
  // app.js loads on this page too and already owns the "signal" policy, so
  // this file uses its own CSP-allowlisted name instead of colliding with it.
  const trustedTypesPolicy = (() => {
    try {
      const factory = window.trustedTypes;
      if (typeof factory?.createPolicy !== "function") return null;
      return factory.createPolicy("signal-notifications", {
        createHTML: (html) => html,
      });
    } catch {
      return null;
    }
  })();
  const trustedHtml = (html) =>
    trustedTypesPolicy ? trustedTypesPolicy.createHTML(html) : html;

  // A plain feed link would push a new entry on top of /notifications, so a
  // back swipe from the feed reopens the list. Return through history when
  // the page was opened from the feed (restoring the feed's filters and
  // scroll); otherwise replace the notifications entry so it never sits
  // behind the feed.
  const backLinks = document.querySelectorAll(".notifications-back");
  const referrer = (() => {
    try {
      return new URL(document.referrer);
    } catch {
      return null;
    }
  })();
  const cameFromFeed =
    referrer !== null &&
    referrer.origin === window.location.origin &&
    referrer.pathname === "/";
  backLinks.forEach((link) => {
    link.addEventListener("click", (event) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      event.preventDefault();
      if (cameFromFeed && history.length > 1) {
        history.back();
      } else {
        window.location.replace(link.href);
      }
    });
  });

  // Opening the page counts as reading what it shows: advance the local
  // timestamp to the newest entry. app.js picks it up for the header dot and
  // pushes it through the sync blob on the next visit to the feed.
  const newestEntry = document.querySelector(
    ".notifications-list .briefing-entry[data-created-at]",
  );
  const newestCreatedAt = newestEntry?.dataset.createdAt || "";
  if (newestCreatedAt) {
    const storageKey = "signal.notificationsSeenAt";
    try {
      const seenAt = localStorage.getItem(storageKey) || "";
      const seenMs = Date.parse(seenAt);
      const newestMs = Date.parse(newestCreatedAt);
      if (
        !Number.isNaN(newestMs) &&
        (Number.isNaN(seenMs) || newestMs > seenMs)
      ) {
        localStorage.setItem(storageKey, newestCreatedAt);
      }
    } catch {
      // Storage being unavailable only means the header dot stays lit.
    }
  }

  // A dropdown item deep-links to one entry. Native <details> does not open
  // for an anchor target, so open it here and scroll once it is expanded.
  if (window.location.hash.startsWith("#briefing-")) {
    const target = document.getElementById(window.location.hash.slice(1));
    if (target instanceof HTMLDetailsElement) {
      for (const entry of document.querySelectorAll(".briefing-entry[open]")) {
        if (entry !== target) entry.open = false;
      }
      target.open = true;
      requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
    }
  }

  const list = document.querySelector("[data-notifications-list]");
  const footer = document.querySelector("[data-notifications-footer]");
  const button = document.querySelector("[data-notifications-view-more]");
  const label = button?.querySelector("[data-view-more-label]");
  const body = document.querySelector(".notifications-body");
  if (!list || !footer || !button) return;

  const type = button.dataset.type || "briefing";
  let offset = Number.parseInt(button.dataset.offset || "0", 10) || 0;
  let loading = false;

  const stop = () => {
    footer.classList.add("is-hidden");
    body?.classList.remove("has-more");
  };

  button.addEventListener("click", async () => {
    if (loading) return;
    loading = true;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    if (label) label.textContent = "Loading…";
    try {
      const response = await fetch(
        `/notifications/list?offset=${offset}&type=${encodeURIComponent(type)}`,
        { headers: { Accept: "application/json" } },
      );
      if (!response.ok) {
        throw new Error(`fetch failed: ${response.status}`);
      }
      const payload = await response.json();
      const html = typeof payload.html === "string" ? payload.html : "";
      if (html) {
        // Server-rendered, escaped markup from the same origin.
        list.insertAdjacentHTML("beforeend", trustedHtml(html));
      }
      offset += Number(payload.count) || 0;
      button.dataset.offset = String(offset);
      if (payload.hasOlder === true) {
        button.disabled = false;
        button.removeAttribute("aria-busy");
        if (label) label.textContent = "View more";
      } else {
        stop();
      }
    } catch {
      // Leave the button in place so the click can be retried.
      button.disabled = false;
      button.removeAttribute("aria-busy");
      if (label) label.textContent = "Try again";
    } finally {
      loading = false;
    }
  });
})();
