// Applies the stored theme before first paint so the page never flashes the
// server-rendered default. Keep this file synchronous and dependency-free.
(() => {
  const themes = ["dark", "light", "sepia", "terminal", "glacier", "ember"];

  // Show the launch veil before first paint only when running as an installed
  // app. Modern browsers report display-mode; older iOS only exposes
  // navigator.standalone.
  const standalone =
    window.matchMedia?.("(display-mode: standalone)")?.matches === true ||
    window.navigator.standalone === true;
  if (standalone) {
    document.documentElement.dataset.standalone = "true";
  }

  // The desktop shell injects #signal-desktop-chrome into the feed webview.
  // Hide the desktop app banner there, before first paint.
  const desktopApp =
    document.getElementById("signal-desktop-chrome") !== null ||
    "__TAURI_INTERNALS__" in window;
  if (desktopApp) {
    document.documentElement.dataset.desktopApp = "true";
  }

  try {
    const stored = localStorage.getItem("signal.theme");
    const preference = stored === null ? "system" : stored;
    const resolved =
      preference === "system"
        ? window.matchMedia("(prefers-color-scheme: light)").matches
          ? "light"
          : "dark"
        : themes.includes(preference)
          ? preference
          : "dark";
    document.documentElement.dataset.theme = resolved;

    const density = localStorage.getItem("signal.uiDensity");
    if (density === "compact") {
      document.documentElement.dataset.uiDensity = "compact";
    }

    const layout = localStorage.getItem("signal.uiLayout");
    if (layout === "sidebar") {
      document.documentElement.dataset.uiLayout = "sidebar";
    }

    // Applied before paint so a collapsed sidebar never flashes expanded.
    if (localStorage.getItem("signal.sidebarCollapsed") === "true") {
      document.documentElement.dataset.sidebarCollapsed = "true";
    }

    // Hide the banner after this device dismissed it, before first paint.
    if (
      !desktopApp &&
      localStorage.getItem("signal.desktopBannerDismissed") === "true"
    ) {
      document.documentElement.dataset.desktopBannerDismissed = "true";
    }
  } catch {
    // localStorage can be unavailable in private or restricted contexts.
  }
})();
