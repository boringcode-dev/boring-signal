// Client behavior for the /briefings history page: history-aware links back
// to the feed, and in-place "View more" paging (no navigation), mirroring the
// feed's View more control.
(() => {
  // A plain feed link would push a new entry on top of /briefings, so a back
  // swipe from the feed reopens the briefings. Return through history when
  // the page was opened from the feed (restoring the feed's filters and
  // scroll); otherwise replace the briefings entry so it never sits behind
  // the feed.
  const backLinks = document.querySelectorAll(
    ".briefings-back, .briefings-header .brand-link",
  );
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

  const list = document.querySelector("[data-briefings-list]");
  const footer = document.querySelector("[data-briefings-footer]");
  const button = document.querySelector("[data-briefings-view-more]");
  const label = button?.querySelector("[data-view-more-label]");
  const body = document.querySelector(".briefings-body");
  if (!list || !footer || !button) return;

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
      const response = await fetch(`/briefings/list?offset=${offset}`, {
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        throw new Error(`fetch failed: ${response.status}`);
      }
      const payload = await response.json();
      const html = typeof payload.html === "string" ? payload.html : "";
      if (html) {
        // Server-rendered, escaped markup from the same origin.
        list.insertAdjacentHTML("beforeend", html);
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
