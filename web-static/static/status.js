// Client behavior for the /status page: a history-aware link back to the
// feed. Mirrors the notifications page so /status never sits behind the feed.
(() => {
  // A plain feed link would push a new entry on top of /status, so a back
  // swipe from the feed reopens the page. Return through history when the
  // page was opened from the feed (restoring the feed's filters and scroll);
  // otherwise replace the status entry so it never sits behind the feed.
  const backLinks = document.querySelectorAll(".status-back");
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

  // Feed sites may not serve /favicon.ico; step through the conventional
  // paths and fall back to the bundled RSS glyph (mirrors app.js).
  const FAVICON_PATHS = ["/favicon.ico", "/favicon.png", "/favicon.svg"];
  document.addEventListener(
    "error",
    (event) => {
      const image = event.target;
      if (!(image instanceof HTMLImageElement)) return;
      if (!image.classList.contains("source-icon-image")) return;
      try {
        const url = new URL(image.src);
        if (url.origin !== window.location.origin) {
          const index = FAVICON_PATHS.indexOf(url.pathname);
          const next = index >= 0 ? FAVICON_PATHS[index + 1] : undefined;
          if (next) {
            image.src = `${url.origin}${next}`;
            return;
          }
        }
      } catch {
        // Fall through to the bundled glyph.
      }
      if (image.dataset.iconFallback === "true") return;
      image.dataset.iconFallback = "true";
      image.src = "/static/source-icons/rss.svg";
    },
    true,
  );
})();
