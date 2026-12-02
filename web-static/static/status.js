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
})();
