// "View more" for the /briefings history page: appends the next page in
// place (no navigation), mirroring the feed's View more control.
(() => {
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
