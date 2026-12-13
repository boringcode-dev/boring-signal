(() => {
  const root = document.documentElement;
  // Trusted Types: one policy for every HTML string this file sends to a DOM
  // injection sink. Each such string is assembled from escaped fields (see the
  // comments at the call sites); routing them through a policy keeps the
  // reader compatible with require-trusted-types-for 'script', which is
  // report-only today (docs/RUNBOOK.md). The "signal" policy name is
  // allowlisted by the CSP.
  const trustedTypesPolicy = (() => {
    try {
      if (typeof window.trustedTypes?.createPolicy !== "function") return null;
      // Every page loads app.js before any other script, so it owns the
      // "signal" policy; notifications.js uses its own allowlisted name.
      return window.trustedTypes.createPolicy("signal", {
        createHTML: (html) => html,
        createScriptURL: (url) => url,
      });
    } catch {
      return null;
    }
  })();
  const trustedHtml = (html) =>
    trustedTypesPolicy ? trustedTypesPolicy.createHTML(html) : html;
  const trustedScriptUrl = (url) =>
    trustedTypesPolicy ? trustedTypesPolicy.createScriptURL(url) : url;
  // Server-provided nonce for the style elements Mermaid injects at runtime.
  // An older cached shell without the attribute simply renders without a
  // nonce (the CSP allows it while report-only).
  const cspNonce = root.dataset.cspNonce || "";
  // The server embeds the current source registry (built-ins plus
  // user-added feeds) on <body data-source-registry>, so the filter bar and
  // the Settings source toggles cover custom feeds without a second request.
  const builtInSourceKeys = ["hackernews", "github", "huggingface"];
  const sourceLabels = {
    hackernews: "Hacker News",
    github: "GitHub Trending",
    huggingface: "Hugging Face Trending Papers",
  };
  const sourceIconPaths = {
    hackernews: "/static/source-icons/hackernews.svg",
    github: "/static/source-icons/github.svg",
    huggingface: "/static/source-icons/huggingface.svg",
  };
  const sourceRegistryEntries = loadSourceRegistryEntries();
  let customSourceEntries = sourceRegistryEntries.filter(
    (entry) => !builtInSourceKeys.includes(entry.key),
  );
  const categoryRegistry = loadCategoryRegistry();
  applyCustomSourceEntries();

  function applyCustomSourceEntries() {
    for (const key of Object.keys(sourceLabels)) {
      if (!builtInSourceKeys.includes(key)) delete sourceLabels[key];
    }
    for (const key of Object.keys(sourceIconPaths)) {
      if (!builtInSourceKeys.includes(key)) delete sourceIconPaths[key];
    }
    for (const entry of customSourceEntries) {
      sourceLabels[entry.key] = entry.label;
      sourceIconPaths[entry.key] =
        typeof entry.iconPath === "string" && entry.iconPath
          ? entry.iconPath
          : "/static/source-icons/rss.svg";
    }
  }

  function loadSourceRegistryEntries() {
    try {
      const parsed = JSON.parse(document.body?.dataset.sourceRegistry || "[]");
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (entry) =>
          entry &&
          typeof entry.key === "string" &&
          typeof entry.label === "string",
      );
    } catch {
      return [];
    }
  }

  function loadCategoryRegistry() {
    try {
      const parsed = JSON.parse(
        document.body?.dataset.categoryRegistry || "[]",
      );
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(
          (entry) =>
            entry &&
            Number.isInteger(entry.id) &&
            typeof entry.name === "string" &&
            Array.isArray(entry.sourceKeys),
        )
        .map((entry) => ({
          id: entry.id,
          name: entry.name,
          sourceKeys: entry.sourceKeys.filter(
            (key) => typeof key === "string",
          ),
        }));
    } catch {
      return [];
    }
  }

  function availableSourceKeys() {
    return [
      ...builtInSourceKeys,
      ...customSourceEntries.map((entry) => entry.key),
    ];
  }
  const filterNav = document.querySelector("[data-filter-nav]");
  const sidebarNav = document.querySelector("[data-sidebar-nav]");
  let sidebarSavedLink = null;
  const filterCluster = document.querySelector(".filter-cluster");
  const filterOverflowButton = document.createElement("button");
  filterOverflowButton.className = "filter-overflow";
  filterOverflowButton.type = "button";
  filterOverflowButton.setAttribute("aria-label", "More filters");
  filterOverflowButton.setAttribute("title", "More filters");
  filterOverflowButton.setAttribute("aria-haspopup", "menu");
  filterOverflowButton.setAttribute("aria-expanded", "false");
  filterOverflowButton.innerHTML = trustedHtml(
    '<svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/></svg>',
  );
  const filterMenu = document.createElement("div");
  filterMenu.className = "filter-menu is-hidden";
  filterMenu.setAttribute("role", "menu");
  filterMenu.setAttribute("aria-label", "More source filters");
  const filterMenuList = document.createElement("div");
  filterMenuList.className = "filter-menu-list";
  filterMenu.appendChild(filterMenuList);
  if (filterCluster && filterNav) {
    // The trigger is a row item, not a right-pinned control: keeping it in
    // the nav makes it flow directly after the last visible chip.
    filterNav.append(filterOverflowButton);
    filterCluster.append(filterMenu);
  }
  // Keep the observer referenced for the life of the page: an unowned
  // ResizeObserver can be collected, which would leave the chip fit stale
  // after the search form resizes the bar.
  const filterOverflowObserver =
    "ResizeObserver" in window
      ? new ResizeObserver(updateFilterOverflow)
      : null;
  const controlsRow = document.querySelector("[data-controls-row]");
  const configOpenButton = document.querySelector("[data-source-config-open]");
  const configDialog = document.querySelector("[data-source-config-dialog]");
  const desktopBannerClose = document.querySelector("[data-desktop-banner-close]");
  const configCloseButtons = Array.from(
    document.querySelectorAll(
      "[data-source-config-close], [data-source-config-cancel]",
    ),
  );
  const configSaveButton = document.querySelector("[data-source-config-save]");
  const interestSelect = document.querySelector("[data-interest-select]");
  const interestField = document.querySelector("[data-interest-field]");
  const interestValues = document.querySelector("[data-interest-values]");
  const interestPlaceholder = document.querySelector(
    "[data-interest-placeholder]",
  );
  const interestToggle = document.querySelector("[data-interest-toggle]");
  const interestMenu = document.querySelector("[data-interest-menu]");
  const sourceOptionsContainer = document.querySelector(
    "[data-source-options]",
  );
  const sourceFilterEmpty = document.querySelector(
    "[data-source-filter-empty]",
  );
  const configTabs = Array.from(
    document.querySelectorAll("[data-config-tab]"),
  );
  const densityOptions = Array.from(
    document.querySelectorAll("[data-density-option]"),
  );
  const layoutOptions = Array.from(
    document.querySelectorAll("[data-layout-option]"),
  );
  const themeOptions = Array.from(
    document.querySelectorAll("[data-theme-option]"),
  );
  const aiPersonalizationToggle = document.querySelector(
    "[data-ai-personalization-toggle]",
  );
  const interestsInput = document.querySelector("[data-interests-input]");
  const articlePreviewToggle = document.querySelector(
    "[data-article-preview-toggle]",
  );
  const mermaidToggle = document.querySelector("[data-mermaid-toggle]");
  const momentumSortToggle = document.querySelector(
    "[data-momentum-sort-toggle]",
  );
  const bookmarksToggle = document.querySelector("[data-bookmarks-toggle]");
  const notificationsRoot = document.querySelector("[data-notifications]");
  const notificationsButton = document.querySelector(
    "[data-notifications-button]",
  );
  const notificationsDot = document.querySelector("[data-notification-dot]");
  const notificationsMenu = document.querySelector("[data-notifications-menu]");
  const notificationsList = document.querySelector(
    "[data-notifications-menu-list]",
  );
  const notificationsStatus = document.querySelector(
    "[data-notifications-status]",
  );
  const notificationsMore = document.querySelector("[data-notifications-more]");
  const syncKeyInput = document.querySelector("[data-sync-key-input]");
  const syncOffActions = document.querySelector("[data-sync-actions-off]");
  const syncOnActions = document.querySelector("[data-sync-actions-on]");
  const syncCopyKeyButton = document.querySelector("[data-sync-copy]");
  const syncPasteKeyButton = document.querySelector("[data-sync-paste]");
  const syncGenerateKeyButton = document.querySelector("[data-sync-generate]");
  const syncApplyKeyButton = document.querySelector("[data-sync-apply]");
  const syncStopButton = document.querySelector("[data-sync-stop]");
  const syncStopCancelButton = document.querySelector("[data-sync-stop-cancel]");
  const syncStopConfirmButton = document.querySelector(
    "[data-sync-stop-confirm]",
  );
  const syncConfirmActions = document.querySelector(
    "[data-sync-actions-confirm]",
  );
  const syncStatusIcon = document.querySelector("[data-sync-status-icon]");
  const syncStatusText = document.querySelector("[data-sync-status-text]");
  const exportButton = document.querySelector("[data-export-button]");
  const importButton = document.querySelector("[data-import-button]");
  const importInput = document.querySelector("[data-import-input]");
  const pageBody = document.querySelector("[data-page-body]");
  const previewPanel = document.querySelector("[data-preview-panel]");
  const previewHeader = previewPanel?.querySelector(".preview-panel-header");
  const previewCloseButton = document.querySelector("[data-preview-close]");
  const previewScroll = document.querySelector("[data-preview-scroll]");
  const previewTitle = document.querySelector("[data-preview-title]");
  const previewByline = document.querySelector("[data-preview-byline]");
  const previewReadingMeta = document.querySelector(
    "[data-preview-reading-meta]",
  );
  const previewStatus = document.querySelector("[data-preview-status]");
  const previewContent = document.querySelector("[data-preview-content]");
  const previewSummary = document.querySelector("[data-preview-summary]");
  const previewSummaryContent = document.querySelector(
    "[data-preview-summary-content]",
  );
  const previewSummarizeButton = document.querySelector(
    "[data-preview-summarize]",
  );
  const previewRelated = document.querySelector("[data-preview-related]");
  const previewRelatedList = document.querySelector(
    "[data-preview-related-list]",
  );
  const previewOverflowButton = document.querySelector(
    "[data-preview-overflow]",
  );
  const previewActionsDialog = document.querySelector(
    "[data-preview-actions-dialog]",
  );
  const previewActionsTitle = document.querySelector(
    "[data-preview-actions-title]",
  );
  const previewActionsCloseButton = document.querySelector(
    "[data-preview-actions-close]",
  );
  const previewActionsSourceIcon = document.querySelector(
    "[data-preview-actions-source-icon]",
  );
  const previewActionsSourceLabel = document.querySelector(
    "[data-preview-actions-source-label]",
  );
  const previewMenuCommentsLink = document.querySelector(
    "[data-preview-menu-comments]",
  );
  const previewMenuShareButton = document.querySelector(
    "[data-preview-menu-share]",
  );
  const previewMenuOpenLink = document.querySelector("[data-preview-menu-open]");
  const previewMenuDownloadButton = document.querySelector(
    "[data-preview-menu-download]",
  );
  const previewOfflineBadge = document.querySelector(
    "[data-preview-offline-badge]",
  );
  const cardActionsDialog = document.querySelector(
    "[data-card-actions-dialog]",
  );
  const cardActionsTitle = document.querySelector("[data-card-actions-title]");
  const cardActionsSourceIcon = document.querySelector(
    "[data-card-actions-source-icon]",
  );
  const cardActionsSourceLabel = document.querySelector(
    "[data-card-actions-source-label]",
  );
  const cardActionsCloseButton = document.querySelector(
    "[data-card-actions-close]",
  );
  const cardMenuShareButton = document.querySelector("[data-card-menu-share]");
  const cardMenuCommentsLink = document.querySelector(
    "[data-card-menu-comments]",
  );
  const cardMenuOpenLink = document.querySelector("[data-card-menu-open]");
  const cardMenuDownloadButton = document.querySelector(
    "[data-card-menu-download]",
  );
  const previewSourceIcon = document.querySelector("[data-preview-source-icon]");
  const previewSourceLabel = document.querySelector(
    "[data-preview-source-label]",
  );
  const previewMeta = document.querySelector("[data-preview-meta]");
  const previewPrevButton = document.querySelector("[data-preview-prev]");
  const previewNextButton = document.querySelector("[data-preview-next]");
  const previewActionsContainer = document.querySelector(
    ".preview-panel-actions",
  );
  const previewFooter = document.querySelector(".preview-panel-footer");
  const previewBookmarkButton = document.querySelector(
    "[data-preview-bookmark]",
  );
  const actionTooltip = document.querySelector("[data-action-tooltip]");
  let actionTooltipAnchor = null;

  const hideActionTooltip = () => {
    if (!actionTooltip || actionTooltip.classList.contains("is-hidden")) return;
    actionTooltip.classList.add("is-hidden");
    actionTooltipAnchor = null;
  };

  const showActionTooltip = (anchor) => {
    if (!actionTooltip || !anchor) return;
    actionTooltipAnchor = anchor;
    actionTooltip.classList.remove("is-hidden");
    const gap = 8;
    const rect = anchor.getBoundingClientRect();
    const size = actionTooltip.getBoundingClientRect();
    const fitsBelow =
      rect.bottom + gap + size.height <= window.innerHeight - gap;
    const top = Math.min(
      Math.max(gap, fitsBelow ? rect.bottom + gap : rect.top - size.height - gap),
      window.innerHeight - size.height - gap,
    );
    const left = Math.min(
      Math.max(gap, rect.left + rect.width / 2 - size.width / 2),
      window.innerWidth - size.width - gap,
    );
    actionTooltip.style.top = `${top}px`;
    actionTooltip.style.left = `${left}px`;
  };

  const toggleActionTooltip = (anchor) => {
    if (
      actionTooltipAnchor === anchor &&
      !actionTooltip?.classList.contains("is-hidden")
    ) {
      hideActionTooltip();
    } else {
      showActionTooltip(anchor);
    }
  };
  const personalizedIndicator = document.querySelector(
    "[data-personalized-indicator]",
  );
  const connectionIndicator = document.querySelector(
    "[data-connection-indicator]",
  );
  const cardsGrid = document.querySelector("[data-card-grid]");
  const emptyState = document.querySelector("[data-empty-state]");
  const footerActions = document.querySelector("[data-footer-actions]");
  const feedStatus = document.querySelector("[data-feed-status]");
  const bootVeil = document.querySelector("[data-boot-veil]");
  const viewMoreButton = document.querySelector("[data-view-more]");
  const viewMoreLabel = document.querySelector("[data-view-more-label]");
  const searchToggle = document.querySelector("[data-search-toggle]");
  const sidebarSearchButton = document.querySelector(
    "[data-sidebar-search-toggle]",
  );
  const searchForm = document.querySelector("[data-search-form]");
  const searchInput = document.querySelector("[data-search-input]");
  const searchSourceInput = document.querySelector("[data-search-source]");
  const refreshButton = document.querySelector("[data-refresh-button]");
  const installButton = document.querySelector("[data-install-button]");
  const installDialog = document.querySelector("[data-install-dialog]");
  const installDialogCloseButtons = Array.from(
    document.querySelectorAll("[data-install-dialog-close]"),
  );
  const installConfirmButton = document.querySelector(
    "[data-install-dialog-confirm]",
  );
  const installDialogHideButton = document.querySelector(
    "[data-install-dialog-hide]",
  );
  const installSteps = document.querySelector("[data-install-steps]");
  const installScreenshotMobile = document.querySelector(
    "[data-install-screenshot-mobile]",
  );
  const installScreenshotTablet = document.querySelector(
    "[data-install-screenshot-tablet]",
  );
  const installScreenshotDesktop = document.querySelector(
    "[data-install-screenshot-desktop]",
  );
  const toast = document.querySelector("[data-toast]");
  const updateButton = document.querySelector("[data-update-button]");
  const pageHeader = document.querySelector(".page-header");
  const feedColumn = document.querySelector(".feed-column");
  const shortcutsDialog = document.querySelector("[data-shortcuts-dialog]");
  const shortcutsCloseButtons = Array.from(
    document.querySelectorAll("[data-shortcuts-close]"),
  );
  const shortcutsOpenButtons = Array.from(
    document.querySelectorAll("[data-shortcuts-open]"),
  );
  const shortcutsSettingsButton = document.querySelector(
    "[data-shortcuts-open-settings]",
  );
  const shortcutsToggle = document.querySelector(
    "[data-keyboard-shortcuts-toggle]",
  );
  const shortcutsDisabledNote = document.querySelector(
    "[data-shortcuts-disabled-note]",
  );
  const shortcutKeyLabels = Array.from(
    document.querySelectorAll("[data-shortcut-key]"),
  );
  const shortcutInputs = Array.from(
    document.querySelectorAll("[data-shortcut-input]"),
  );
  const pageSize = Number(cardsGrid?.dataset.pageSize || 12);
  const searchDebounceMs = 1100;
  const reducedMotionMedia = window.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  );
  const STORAGE_PREFIX = "signal.";

  const sourceConfigStorageKey = `${STORAGE_PREFIX}sources`;
  const densityConfigStorageKey = `${STORAGE_PREFIX}uiDensity`;
  const layoutConfigStorageKey = `${STORAGE_PREFIX}uiLayout`;
  const visitedLinksStorageKey = `${STORAGE_PREFIX}visited`;
  const visitedLinksLimit = 500;
  const bookmarksStorageKey = `${STORAGE_PREFIX}bookmarks`;
  const bookmarksEnabledStorageKey = `${STORAGE_PREFIX}bookmarksEnabled`;
  const notificationsSeenAtStorageKey = `${STORAGE_PREFIX}notificationsSeenAt`;
  const bookmarksLimit = 500;
  const themeStorageKey = `${STORAGE_PREFIX}theme`;
  const themePreferences = [
    "system",
    "dark",
    "light",
    "sepia",
    "terminal",
    "glacier",
    "ember",
  ];
  const interestsStorageKey = `${STORAGE_PREFIX}interests`;
  const feedInterestsStorageKey = `${STORAGE_PREFIX}feedInterests`;
  const aiPersonalizationStorageKey = `${STORAGE_PREFIX}aiPersonalizationEnabled`;
  const articlePreviewStorageKey = `${STORAGE_PREFIX}articlePreviewEnabled`;
  const mermaidStorageKey = `${STORAGE_PREFIX}mermaidEnabled`;
  const momentumSortStorageKey = `${STORAGE_PREFIX}momentumSortEnabled`;
  const interestsMaxLength = 300;
  const defaultInterests =
    "startups, engineering, open-source, Artificial Intelligence (AI), Machine Learning (ML)";
  const installPromptHiddenStorageKey = `${STORAGE_PREFIX}installPromptHidden`;
  const desktopBannerDismissedStorageKey = `${STORAGE_PREFIX}desktopBannerDismissed`;
  const syncKeyStorageKey = `${STORAGE_PREFIX}syncKey`;
  const syncLastAtStorageKey = `${STORAGE_PREFIX}syncLastAt`;
  const syncTombstonesStorageKey = `${STORAGE_PREFIX}removedBookmarks`;
  // Read-later archive (issue #48): when sync is off, archives are scoped to
  // a locally generated key so the saved bodies stay personal to this device.
  const archiveKeyStorageKey = `${STORAGE_PREFIX}archiveKey`;
  const pendingArchiveDeletesStorageKey = `${STORAGE_PREFIX}pendingArchiveDeletes`;
  const pendingArchiveSavesStorageKey = `${STORAGE_PREFIX}pendingArchiveSaves`;
  const syncKeyPattern = /^[A-Za-z0-9_-]{32,128}$/;
  const syncDebounceMs = 1500;
  const syncPullIntervalMs = 30 * 1000;
  const syncTombstonesLimit = 200;
  const syncExportFormat = "signal-export";
  const syncExportVersion = 1;
  const loadedAppVersion = document.body.dataset.appVersion || "";
  const updateCheckIntervalMs = 15 * 60 * 1000;
  const shortcutsStorageKey = `${STORAGE_PREFIX}shortcuts`;
  const shortcutActions = ["next", "prev", "open", "save"];
  const defaultShortcutKeys = {
    next: "j",
    prev: "k",
    open: "o",
    save: "s",
  };
  const shortcutActionLabels = {
    next: "next article",
    prev: "previous article",
    open: "open article",
    save: "save article",
  };

  const initialView = new URL(window.location.href).searchParams.get("view");
  let activeFilter =
    initialView === "saved"
      ? "saved"
      : cardsGrid?.dataset.currentSource || "all";
  let momentumSortEnabled = loadMomentumSortEnabled();
  let activeSort = momentumSortEnabled ? "momentum" : "date";
  let selectedSources = loadSelectedSources();
  let feedInterests = loadFeedInterests();
  let draftFeedInterests = feedInterests.slice();
  let uiDensity = loadUIDensity();
  let uiLayout = loadUILayout();
  let themePreference = loadThemePreference();
  let visitedLinks = loadVisitedLinks();
  let bookmarks = loadBookmarks();
  let bookmarksEnabled = loadBookmarksEnabled();
  let interests = loadInterests();
  let aiPersonalizationEnabled = interests !== "" && loadAiPersonalizationEnabled();
  let articlePreviewEnabled = loadArticlePreviewEnabled();
  let mermaidEnabled = loadMermaidEnabled();
  let shortcutPreferences = loadShortcutPreferences();
  let currentPreviewBlocks = [];
  let currentPreviewPayload = null;
  let archiveKeyCache = loadArchiveKey();
  let pendingArchiveDeletes = loadPendingArchiveDeletes();
  let pendingArchiveSaves = loadPendingArchiveSaves();
  let archiveDeleteFlushInFlight = false;
  let archiveSaveFlushInFlight = false;
  let savedArchiveQuery = null;
  let savedArchiveMatches = null;
  let savedSearchSequence = 0;
  let savedSearchFailedQuery = null;
  let personalizedActive = false;
  let notificationsLoaded = false;
  let notificationsLoading = false;
  let notificationsItems = [];
  let notificationsLatestAt = "";
  let notificationsRenderedSignature = null;
  let notificationsSeenAt = loadNotificationsSeenAt();
  let notificationsFetchedAt = 0;
  let installPromptHidden = loadInstallPromptHidden();
  // Anonymous multi-device sync (issue #46). "applyingSyncState" suppresses
  // the dirty/push hooks while merged state is written back to localStorage,
  // so applying a pull never echoes straight back as a push.
  let syncKey = loadSyncKey();
  let syncTombstones = loadSyncTombstones();
  let applyingSyncState = false;
  let localStateUpdatedAt = "";
  let localPreferencesUpdatedAt = "";
  // Bumped by every local change so a sync response computed before that
  // change is never applied over it (and the change is pushed next).
  let localChangeCount = 0;
  let syncDirty = false;
  let syncInFlight = false;
  let syncPendingPush = false;
  let syncPushTimer = null;
  let lastSyncAttemptAt = 0;
  let activeQuery = (searchInput?.value || "").trim();
  let searchOpen = Boolean(activeQuery);
  let loadedCount = cardsGrid
    ? cardsGrid.querySelectorAll(".item-card").length
    : 0;
  let hasNext = cardsGrid?.dataset.hasNext === "true";
  let previewAutoLoadingMore = false;
  let previewChromeHidden = false;
  let previewLastScrollTop = 0;
  let previewScrollDirection = 0;
  let previewScrollTravel = 0;
  let previewScrollFrame = 0;
  let searchTimer = null;
  let ignoreNextEmptySearchInput = false;
  let requestSequence = 0;
  let refreshInFlight = false;
  let feedLoading = false;
  let feedLoadingMode = "";
  let skeletonTimer = null;
  let skeletonActive = false;
  let skeletonMode = "";
  let previousGridHtml = "";
  let activeToastKind = "";
  let browserOnline = navigator.onLine;
  let offlineViewUnavailable = false;
  let reconnectRefetchInFlight = false;
  let deferredInstallPrompt = null;
  let previewRequestSequence = 0;
  let previewAbortController = null;
  let relatedAbortController = null;
  let currentPreviewItem = null;
  let previewReturnFocus = null;
  let activeCardIndex = 0;
  let currentCardActionData = null;
  let currentCardActionButton = null;

  function emptyMessageForState({ source, query }) {
    if (offlineViewUnavailable) {
      return "Offline and no cached items are available for this view yet.";
    }
    if (source === "saved") {
      return query
        ? "No saved articles match your search."
        : "No saved articles yet. Tap the bookmark icon on any card to save it for later.";
    }
    if (query) {
      if (source && source !== "all") {
        return `No matches found in ${sourceLabels[source] || "this source"}. Try a different query.`;
      }
      return "No matches found. Try a different query.";
    }
    if (source && source !== "all") {
      return `No items found in ${sourceLabels[source] || "this source"} right now.`;
    }
    return "No items yet. The scheduler will populate the feed automatically.";
  }

  const bookmarkIcons = `<svg class="bookmark-icon bookmark-icon--outline" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5h10A1.5 1.5 0 0 1 18.5 6v14l-6.5-4-6.5 4V6A1.5 1.5 0 0 1 7 4.5Z" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.8"/></svg><svg class="bookmark-icon bookmark-icon--filled" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5h10A1.5 1.5 0 0 1 18.5 6v14l-6.5-4-6.5 4V6A1.5 1.5 0 0 1 7 4.5Z" fill="currentColor"/></svg>`;
  const moreIcon = `<svg class="item-action-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/></svg>`;
  // Mirrors core/render.ts so cards rendered from the API or saved bookmarks
  // carry the same offline badge as the server-rendered ones.
  const offlineBadgeIcon = `<svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 18.2h15" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"/><path d="M8.3 11.4l2.6 2.6 4.8-5.1" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/></svg>`;

  const clusterSourceLabels = {
    hackernews: "Hacker News",
    github: "GitHub",
    huggingface: "Hugging Face",
  };
  const clusterSourceLabel = (source) =>
    clusterSourceLabels[source] || source || "";

  const clusterToggleTitle = (alsoOn, count) => {
    const sources = alsoOn.map(clusterSourceLabel).join(", ");
    const noun = count === 1 ? "duplicate" : "duplicates";
    return sources !== ""
      ? `Also on ${sources}. Show ${count} ${noun}`
      : `Show ${count} ${noun}`;
  };

  const clusterChipTemplate = (source) => {
    return `<span class="item-cluster-chip" title="Also on ${escapeAttr(clusterSourceLabel(source))}"><img class="source-icon-image source-icon-image--chip source-icon-image--${escapeAttr(source || "")}" src="${escapeAttr(sourceIconPaths[source] || "")}" alt="" aria-hidden="true" /></span>`;
  };

  const duplicateTemplate = (duplicate) => {
    return `<li class="item-duplicate" data-source="${escapeAttr(duplicate.source || "")}">
              <img class="source-icon-image source-icon-image--duplicate source-icon-image--${escapeAttr(duplicate.source || "")}" src="${escapeAttr(sourceIconPaths[duplicate.source] || "")}" alt="" aria-hidden="true" />
              <a class="item-duplicate-title" href="${escapeAttr(duplicate.url || "#")}" target="_blank" rel="noreferrer">${escapeHtml(duplicate.title || "")}</a>
              <span class="item-duplicate-host">${escapeHtml(duplicate.host || "")}</span>
            </li>`;
  };

  const signedCount = (value) => (value > 0 ? `+${value}` : String(value));

  const momentumBadgeTemplate = (momentum) => {
    if (!momentum) return "";
    const visible = [];
    const titleParts = [];
    if (momentum.d24 != null) {
      visible.push(`${signedCount(momentum.d24)}/24h`);
      titleParts.push(`${signedCount(momentum.d24)} in 24h`);
    }
    if (momentum.d7d != null) {
      visible.push(`${signedCount(momentum.d7d)}/7d`);
      titleParts.push(`${signedCount(momentum.d7d)} in 7d`);
    }
    if (visible.length === 0) return "";
    const title = `Star momentum: ${titleParts.join(", ")}`;
    return `<span class="item-momentum" title="${escapeAttr(title)}">Δ ${escapeAttr(visible.join(" · "))}</span>`;
  };

  const cardTemplate = (item) => {
    const duplicates = Array.isArray(item.duplicates) ? item.duplicates : [];
    const alsoOn = Array.isArray(item.also_on) ? item.also_on : [];
    const momentumBadge = momentumBadgeTemplate(item.momentum);
    const clusterTitle = clusterToggleTitle(alsoOn, duplicates.length);
    const clusterToggle =
      duplicates.length > 0
        ? `<button class="item-cluster-toggle" type="button" data-duplicates-toggle aria-expanded="false" aria-controls="cluster-duplicates-${escapeAttr(item.index ?? "")}" aria-label="${escapeAttr(clusterTitle)}" title="${escapeAttr(clusterTitle)}"><span class="item-cluster-prefix">${alsoOn.length > 0 ? "Also on" : "Duplicates"}</span>${alsoOn.map(clusterChipTemplate).join("")}<span class="item-cluster-count" data-duplicates-toggle-label>+${duplicates.length}</span></button>`
        : "";
    const clusterPanel =
      duplicates.length > 0
        ? `
      <ul class="item-duplicates is-hidden" id="cluster-duplicates-${escapeAttr(item.index ?? "")}" data-cluster-duplicates>
        ${duplicates.map(duplicateTemplate).join("\n        ")}
      </ul>`
        : "";
    return `
    <article class="item-card" data-source="${escapeHtml(item.source || "")}" data-comments-url="${escapeAttr(item.comments_url || "")}">
      <h2 class="item-title">
        <span class="item-index">${escapeHtml(item.index ?? "")}.</span>
        <a href="${escapeAttr(item.url || "#")}" target="_blank" rel="noreferrer">${escapeHtml(item.title || "")}</a>
      </h2>
      ${item.brief ? `<p class="item-brief"${item.brief_prefix ? ` data-brief-prefix="${escapeAttr(item.brief_prefix)}"` : ""}${item.brief_suffix ? ` data-brief-suffix="${escapeAttr(item.brief_suffix)}"` : ""}${item.brief_date_iso ? ` data-brief-date-iso="${escapeAttr(item.brief_date_iso)}" data-brief-date-kind="${escapeAttr(item.brief_date_kind || "")}"` : ""}><span class="item-brief-text">${escapeHtml(item.brief)}</span></p>` : ""}
      <p class="item-host"><img class="source-icon-image source-icon-image--host source-icon-image--${escapeAttr(item.source || "")}" src="${escapeAttr(sourceIconPaths[item.source] || "")}" alt="" aria-hidden="true" /><span class="item-host-text">${escapeHtml(item.host || hostLabel(item.url || ""))}</span>${momentumBadge}${clusterToggle}<span class="item-actions"><button class="item-action item-offline-badge is-hidden" type="button" data-offline-badge aria-label="Available offline" aria-describedby="offline-available-tooltip" title="Available offline">${offlineBadgeIcon}</button><button class="item-bookmark" type="button" data-bookmark-toggle aria-label="Save for later" title="Save for later" aria-pressed="false">${bookmarkIcons}</button><button class="item-action item-action--more" type="button" data-card-more aria-label="More article actions" title="More article actions" aria-haspopup="dialog" aria-expanded="false" aria-controls="card-actions-dialog">${moreIcon}</button></span></p>${clusterPanel}
    </article>
  `;
  };

  const skeletonCardTemplate = `
    <article class="item-card item-card--skeleton" data-skeleton aria-hidden="true">
      <h2 class="item-title">
        <span class="skeleton-line skeleton-line--index"></span>
        <span class="skeleton-stack">
          <span class="skeleton-line skeleton-line--title"></span>
          <span class="skeleton-line skeleton-line--title-short"></span>
        </span>
      </h2>
      <div class="item-brief skeleton-brief">
        <span class="skeleton-line skeleton-line--brief"></span>
        <span class="skeleton-line skeleton-line--brief-short"></span>
        <span class="skeleton-line skeleton-line--brief-tiny"></span>
      </div>
      <p class="item-host skeleton-host">
        <span class="skeleton-dot"></span>
        <span class="skeleton-line skeleton-line--host"></span>
      </p>
    </article>`;

  const skeletonMarkup = (count) =>
    Array.from({ length: count }, () => skeletonCardTemplate).join("");

  const previewSkeletonMarkup = `
    <div class="preview-skeleton" data-preview-skeleton aria-hidden="true">
      <span class="skeleton-line skeleton-line--preview-heading"></span>
      <div class="preview-skeleton-meta">
        <span class="skeleton-line skeleton-line--preview-meta"></span>
        <span class="skeleton-line skeleton-line--preview-meta-short"></span>
      </div>
      <span class="skeleton-line skeleton-line--preview-body"></span>
      <span class="skeleton-line skeleton-line--preview-body"></span>
      <span class="skeleton-line skeleton-line--preview-body-short"></span>
      <span class="skeleton-line preview-skeleton-figure"></span>
      <span class="skeleton-line skeleton-line--preview-body"></span>
      <span class="skeleton-line skeleton-line--preview-body-short"></span>
    </div>`;

  const browserLocales =
    Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages
      : [navigator.language || "en-US"];

  function formatLocalizedBriefDate(dateISO, dateKind) {
    if (!dateISO || !dateKind) return "";
    const parsed = new Date(dateISO);
    if (Number.isNaN(parsed.getTime())) return "";
    const label =
      dateKind === "published"
        ? "Published"
        : dateKind === "fetched"
          ? "Fetched"
          : "";
    if (!label) return "";
    const formattedDate = new Intl.DateTimeFormat(browserLocales, {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }).format(parsed);
    return `${label} ${formattedDate}`;
  }

  function composeBriefText({ prefix, dateISO, dateKind, suffix }) {
    const prefixParts = [];
    if (prefix) {
      prefixParts.push(prefix);
    }
    const localizedDate = formatLocalizedBriefDate(dateISO, dateKind);
    if (localizedDate) {
      prefixParts.push(localizedDate);
    }
    const leading = prefixParts.join(" · ");
    if (suffix) {
      return leading ? `${leading} - ${suffix}` : suffix;
    }
    return leading;
  }

  function localizeBriefDates(scope = document) {
    scope.querySelectorAll?.(".item-brief").forEach((brief) => {
      const dateISO = brief.dataset.briefDateIso || "";
      const dateKind = brief.dataset.briefDateKind || "";
      if (!dateISO || !dateKind) return;
      const prefix = brief.dataset.briefPrefix || "";
      const suffix = brief.dataset.briefSuffix || "";
      const localized = composeBriefText({
        prefix,
        dateISO,
        dateKind,
        suffix,
      });
      if (!localized) return;
      const textNode = brief.querySelector(".item-brief-text");
      if (textNode) {
        textNode.textContent = localized;
      } else {
        brief.textContent = localized;
      }
    });
  }

  function normalizeSelectedSources(rawValue) {
    const values = Array.isArray(rawValue) ? rawValue : [];
    const available = availableSourceKeys();
    const seen = new Set();
    return values.filter((value) => {
      if (!available.includes(value) || seen.has(value)) return false;
      seen.add(value);
      return true;
    });
  }

  function normalizeFeedInterests(rawValue) {
    const values = Array.isArray(rawValue) ? rawValue : [];
    const available = new Set(categoryRegistry.map((category) => category.id));
    const seen = new Set();
    const out = [];
    for (const value of values) {
      if (!Number.isInteger(value) || seen.has(value)) continue;
      // A failed category read embeds no registry; keep stored ids so the
      // next successful load does not silently clear the user's interests.
      if (available.size > 0 && !available.has(value)) continue;
      seen.add(value);
      out.push(value);
    }
    return out;
  }

  function loadFeedInterests() {
    try {
      return normalizeFeedInterests(
        JSON.parse(localStorage.getItem(feedInterestsStorageKey) || "null"),
      );
    } catch {
      return [];
    }
  }

  function persistFeedInterests() {
    localStorage.setItem(
      feedInterestsStorageKey,
      JSON.stringify(feedInterests),
    );
    markPreferencesChanged();
  }

  function normalizeUIDensity(rawValue) {
    return rawValue === "compact" ? "compact" : "current";
  }

  function normalizeUILayout(rawValue) {
    return rawValue === "sidebar" ? "sidebar" : "top";
  }

  function normalizeVisitedHref(rawValue) {
    const value = String(rawValue || "").trim();
    if (!value) return "";
    try {
      return new URL(value, window.location.origin).toString();
    } catch {
      return value;
    }
  }

  function normalizeVisitedList(rawValues, limit = visitedLinksLimit) {
    const values = Array.isArray(rawValues) ? rawValues : [];
    const seen = new Set();
    const out = [];
    for (const value of values) {
      const href = normalizeVisitedHref(value);
      if (!href || seen.has(href)) continue;
      seen.add(href);
      out.push(href);
    }
    return out.slice(-limit);
  }

  function loadVisitedLinks() {
    try {
      const parsed = JSON.parse(
        localStorage.getItem(visitedLinksStorageKey) || "null",
      );
      const values = Array.isArray(parsed) ? parsed : [];
      const seen = new Set();
      return values
        .map((value) => normalizeVisitedHref(value))
        .filter((value) => {
          if (!value || seen.has(value)) return false;
          seen.add(value);
          return true;
        })
        .slice(-visitedLinksLimit);
    } catch {
      return [];
    }
  }

  function persistVisitedLinks() {
    localStorage.setItem(
      visitedLinksStorageKey,
      JSON.stringify(visitedLinks.slice(-visitedLinksLimit)),
    );
    markLocalStateChanged();
  }

  function applyVisitedLinkState() {
    if (!cardsGrid) return;
    const visitedSet = new Set(visitedLinks);
    cardsGrid.querySelectorAll(".item-title a").forEach((link) => {
      const normalized = normalizeVisitedHref(link.href);
      link.classList.toggle(
        "is-visited",
        normalized !== "" && visitedSet.has(normalized),
      );
    });
  }

  function rememberVisitedLink(rawHref) {
    const href = normalizeVisitedHref(rawHref);
    if (!href) return;
    const next = visitedLinks.filter((value) => value !== href);
    next.push(href);
    visitedLinks = next.slice(-visitedLinksLimit);
    persistVisitedLinks();
    applyVisitedLinkState();
  }

  function normalizeBookmark(raw) {
    if (!raw || typeof raw !== "object") return null;
    const url = normalizeVisitedHref(raw.url);
    const title = typeof raw.title === "string" ? raw.title.trim() : "";
    if (!url || !title) return null;
    return {
      url,
      title,
      source: typeof raw.source === "string" ? raw.source : "",
      commentsUrl:
        typeof raw.commentsUrl === "string" && isHttpUrl(raw.commentsUrl)
          ? normalizeVisitedHref(raw.commentsUrl)
          : "",
      brief: typeof raw.brief === "string" ? raw.brief.trim() : "",
      host: typeof raw.host === "string" ? raw.host.trim() : "",
      savedAt:
        typeof raw.savedAt === "string"
          ? raw.savedAt
          : new Date(0).toISOString(),
    };
  }

  function loadBookmarks() {
    try {
      const parsed = JSON.parse(
        localStorage.getItem(bookmarksStorageKey) || "null",
      );
      if (!Array.isArray(parsed)) return [];
      const seen = new Set();
      return parsed
        .map(normalizeBookmark)
        .filter((bookmark) => {
          if (!bookmark || seen.has(bookmark.url)) return false;
          seen.add(bookmark.url);
          return true;
        })
        .slice(-bookmarksLimit);
    } catch {
      return [];
    }
  }

  function persistBookmarks() {
    localStorage.setItem(
      bookmarksStorageKey,
      JSON.stringify(bookmarks.slice(-bookmarksLimit)),
    );
    markLocalStateChanged();
  }

  function loadBookmarksEnabled() {
    try {
      return localStorage.getItem(bookmarksEnabledStorageKey) === "true";
    } catch {
      return false;
    }
  }

  function persistBookmarksEnabled(next) {
    localStorage.setItem(bookmarksEnabledStorageKey, next ? "true" : "false");
    markPreferencesChanged();
  }

  function loadNotificationsSeenAt() {
    try {
      return localStorage.getItem(notificationsSeenAtStorageKey) || "";
    } catch {
      return "";
    }
  }

  // Read state syncs by taking the newest timestamp, so opening the menu on
  // one device clears the dot everywhere without letting an older device
  // roll it back.
  function persistNotificationsSeenAt(value) {
    if (!value) return;
    const nextMs = Date.parse(value);
    const currentMs = Date.parse(notificationsSeenAt);
    if (
      Number.isNaN(nextMs) ||
      (!Number.isNaN(currentMs) && nextMs <= currentMs)
    ) {
      return;
    }
    notificationsSeenAt = value;
    try {
      localStorage.setItem(notificationsSeenAtStorageKey, value);
    } catch {
      // A full or unavailable localStorage just means the dot reappears.
    }
    markLocalStateChanged();
  }

  function isBookmarked(rawUrl) {
    const url = normalizeVisitedHref(rawUrl);
    if (!url) return false;
    return bookmarks.some((bookmark) => bookmark.url === url);
  }

  function cardDataFromCard(card) {
    const link = card?.querySelector(".item-title a");
    if (!link) return null;
    const url = normalizeVisitedHref(link.getAttribute("href") || "");
    const title = (link.textContent || "").trim();
    if (!url || !title) return null;
    const brief = (card.querySelector(".item-brief-text")?.textContent || "").trim();
    const separatorIndex = brief.indexOf(" - ");
    return {
      url,
      title,
      source: card.dataset.source || "",
      commentsUrl: card.dataset.commentsUrl || "",
      brief,
      briefMeta:
        separatorIndex >= 0
          ? brief.slice(0, separatorIndex).trim()
          : brief,
      host: (card.querySelector(".item-host-text")?.textContent || "").trim(),
    };
  }

  function bookmarkDataFromCard(card) {
    const data = cardDataFromCard(card);
    return data
      ? {
          url: data.url,
          title: data.title,
          source: data.source,
          commentsUrl: data.commentsUrl,
          brief: data.brief,
          host: data.host,
          savedAt: new Date().toISOString(),
        }
      : null;
  }

  function toggleBookmark(data) {
    if (!bookmarksEnabled) return false;
    const url = normalizeVisitedHref(data?.url);
    if (!url) return false;
    const index = bookmarks.findIndex((bookmark) => bookmark.url === url);
    let saved;
    if (index >= 0) {
      const removed = bookmarks[index];
      bookmarks.splice(index, 1);
      // Tombstone so the removal beats an older copy of this bookmark on
      // another device during the next merge.
      rememberBookmarkRemoval(url, removed?.savedAt);
      saved = false;
    } else {
      forgetBookmarkRemoval(url);
      bookmarks.push({
        ...data,
        url,
        savedAt: data.savedAt || new Date().toISOString(),
      });
      if (bookmarks.length > bookmarksLimit) {
        bookmarks = bookmarks.slice(-bookmarksLimit);
      }
      saved = true;
    }
    persistBookmarks();
    applyBookmarkState();
    renderFilters();
    if (activeFilter === "saved") {
      renderSavedFeed({ query: activeQuery });
    }
    return saved;
  }

  function toggleBookmarkFromCard(card) {
    const data = bookmarkDataFromCard(card);
    if (!data) return;
    const wasSaved = isBookmarked(data.url);
    const saved = toggleBookmark(data);
    showToast(saved ? "Saved for later" : "Removed from saved");
    if (saved && !wasSaved) void archiveSavedArticle(data, { announce: true });
    if (!saved && wasSaved) void deleteArchivedArticle(data.url);
  }

  // ---------------------------------------------------------------------
  // Read-later archive (issue #48)
  //
  // Saving a bookmark archives its extracted preview blocks in D1, scoped to
  // the sync key (or a locally generated archive key while sync is off), so
  // the saved body is never public and opens without a connection. Opening a
  // saved article reads the archive before the live preview; the service
  // worker caches those payloads. Removing the bookmark removes the archive.
  // ---------------------------------------------------------------------

  function loadArchiveKey() {
    try {
      const stored = (localStorage.getItem(archiveKeyStorageKey) || "").trim();
      return syncKeyPattern.test(stored) ? stored : "";
    } catch {
      return "";
    }
  }

  function persistArchiveKey(next) {
    try {
      if (next) {
        localStorage.setItem(archiveKeyStorageKey, next);
      } else {
        localStorage.removeItem(archiveKeyStorageKey);
      }
    } catch {
      // Storage unavailable: the archive key stays in memory for this page.
    }
  }

  function savedArchiveKey() {
    if (isValidSyncKey(syncKey)) return syncKey;
    if (isValidSyncKey(archiveKeyCache)) return archiveKeyCache;
    archiveKeyCache = generateSyncKey();
    persistArchiveKey(archiveKeyCache);
    return archiveKeyCache;
  }

  function savedRequestHeaders(extra = {}) {
    return {
      Accept: "application/json",
      "X-Sync-Key": savedArchiveKey(),
      ...extra,
    };
  }

  function fetchSavedArchive(rawUrl, signal) {
    return fetch(`/api/saved?url=${encodeURIComponent(rawUrl)}`, {
      headers: savedRequestHeaders(),
      signal,
    });
  }

  // Which saved articles have a server-side archive. The list endpoint is
  // cached by the service worker, so the badge survives an offline reload.
  const archivedUrls = new Set();
  let archivedUrlsRequestId = 0;

  function isArchivedOffline(rawUrl) {
    const url = normalizeVisitedHref(rawUrl || "");
    return url !== "" && archivedUrls.has(url);
  }

  function applyOfflineState() {
    if (cardsGrid) {
      cardsGrid.querySelectorAll(".item-card").forEach((card) => {
        const link = card.querySelector(".item-title a");
        const badge = card.querySelector("[data-offline-badge]");
        if (!link || !badge) return;
        badge.classList.toggle(
          "is-hidden",
          !articlePreviewEnabled ||
            !bookmarksEnabled ||
            !isArchivedOffline(link.getAttribute("href") || ""),
        );
      });
    }
    if (previewOfflineBadge) {
      previewOfflineBadge.classList.toggle(
        "is-hidden",
        !articlePreviewEnabled ||
          !bookmarksEnabled ||
          !currentPreviewItem ||
          !isArchivedOffline(currentPreviewItem.url),
      );
    }
    if (actionTooltipAnchor?.classList.contains("is-hidden")) {
      hideActionTooltip();
    }
  }

  function markArchivedOffline(rawUrl) {
    const url = normalizeVisitedHref(rawUrl || "");
    if (url === "") return;
    archivedUrls.add(url);
    applyOfflineState();
  }

  function unmarkArchivedOffline(rawUrl) {
    const url = normalizeVisitedHref(rawUrl || "");
    if (url === "") return;
    archivedUrls.delete(url);
    applyOfflineState();
  }

  async function refreshArchivedUrls() {
    if (!bookmarksEnabled || !articlePreviewEnabled) {
      archivedUrls.clear();
      applyOfflineState();
      return;
    }
    const requestId = ++archivedUrlsRequestId;
    try {
      const response = await fetch("/api/saved", {
        headers: savedRequestHeaders(),
      });
      if (!response.ok) return;
      const payload = await response.json();
      if (requestId !== archivedUrlsRequestId) return;
      if (payload?.offline === true && payload?.cache_miss === true) return;
      archivedUrls.clear();
      const items = Array.isArray(payload?.items) ? payload.items : [];
      items.forEach((item) => {
        const url = normalizeVisitedHref(item?.url || "");
        if (url !== "") archivedUrls.add(url);
      });
      applyOfflineState();
    } catch {
      // Keep the last known set; the download state is best-effort.
    }
  }

  function loadPendingArchiveUrls(storageKey) {
    try {
      const parsed = JSON.parse(localStorage.getItem(storageKey) || "null");
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map((value) => normalizeVisitedHref(value))
        .filter(Boolean)
        .slice(-100);
    } catch {
      return [];
    }
  }

  function persistPendingArchiveUrls(storageKey, urls) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(urls));
    } catch {
      // A full localStorage just means the retry is lost with the page.
    }
  }

  function loadPendingArchiveDeletes() {
    return loadPendingArchiveUrls(pendingArchiveDeletesStorageKey);
  }

  function persistPendingArchiveDeletes() {
    persistPendingArchiveUrls(
      pendingArchiveDeletesStorageKey,
      pendingArchiveDeletes,
    );
  }

  function loadPendingArchiveSaves() {
    return loadPendingArchiveUrls(pendingArchiveSavesStorageKey);
  }

  function persistPendingArchiveSaves() {
    persistPendingArchiveUrls(pendingArchiveSavesStorageKey, pendingArchiveSaves);
  }

  function queueArchiveDelete(url) {
    if (pendingArchiveDeletes.includes(url)) return;
    pendingArchiveDeletes = [...pendingArchiveDeletes, url].slice(-100);
    persistPendingArchiveDeletes();
  }

  function queueArchiveSave(url) {
    if (pendingArchiveSaves.includes(url)) return;
    pendingArchiveSaves = [...pendingArchiveSaves, url].slice(-100);
    persistPendingArchiveSaves();
  }

  function removePendingArchiveSave(url) {
    if (!pendingArchiveSaves.includes(url)) return;
    pendingArchiveSaves = pendingArchiveSaves.filter((value) => value !== url);
    persistPendingArchiveSaves();
  }

  // Offline bookmark removals cannot reach D1 immediately; the URL stays
  // queued and is deleted on the next online transition or page load. The
  // queue is persisted after each success rather than emptied up front, so a
  // crash mid-flush retries the remaining deletes instead of losing them.
  async function flushPendingArchiveDeletes() {
    if (
      !browserOnline ||
      archiveDeleteFlushInFlight ||
      pendingArchiveDeletes.length === 0
    ) {
      return;
    }
    archiveDeleteFlushInFlight = true;
    try {
      for (const url of [...pendingArchiveDeletes]) {
        try {
          const response = await fetch(
            `/api/saved?url=${encodeURIComponent(url)}`,
            {
              method: "DELETE",
              headers: savedRequestHeaders(),
              cache: "no-store",
            },
          );
          if (response.ok || response.status === 404) {
            pendingArchiveDeletes = pendingArchiveDeletes.filter(
              (value) => value !== url,
            );
            persistPendingArchiveDeletes();
          }
        } catch {
          // Keep it queued; the next online transition retries.
        }
      }
    } finally {
      archiveDeleteFlushInFlight = false;
    }
  }

  // Archived saves that failed transiently (offline, 5xx, 429) are retried
  // on the next online transition or page load, and the last failure offers
  // a Retry action in its toast.
  async function flushPendingArchiveSaves() {
    if (
      !browserOnline ||
      !articlePreviewEnabled ||
      archiveSaveFlushInFlight ||
      pendingArchiveSaves.length === 0
    ) {
      return;
    }
    archiveSaveFlushInFlight = true;
    try {
      for (const url of [...pendingArchiveSaves]) {
        const bookmark = bookmarks.find((entry) => entry.url === url);
        if (!bookmark) {
          removePendingArchiveSave(url);
          continue;
        }
        await archiveSavedArticle(bookmark);
        if (!isBookmarked(url)) removePendingArchiveSave(url);
      }
    } finally {
      archiveSaveFlushInFlight = false;
    }
  }

  function forgetSavedCache(url = "") {
    try {
      const message = url
        ? { type: "saved-forget", url }
        : { type: "saved-forget-all" };
      navigator.serviceWorker?.controller?.postMessage(message);
    } catch {
      // No service worker (insecure context): network-first requests remain.
    }
  }

  // A sync-key change swaps the archive namespace, so every cached payload
  // belongs to a key this device can no longer read.
  function resetSavedArchiveState() {
    savedArchiveQuery = null;
    savedArchiveMatches = null;
    savedSearchFailedQuery = null;
    forgetSavedCache();
    archivedUrls.clear();
    void refreshArchivedUrls();
  }

  async function deleteArchivedArticle(rawUrl) {
    const url = normalizeVisitedHref(rawUrl);
    if (!url) return;
    savedArchiveQuery = null;
    savedArchiveMatches = null;
    removePendingArchiveSave(url);
    unmarkArchivedOffline(url);
    forgetSavedCache(url);
    queueArchiveDelete(url);
    await flushPendingArchiveDeletes();
  }

  // When the preview is already open, its fetched blocks are archived
  // as-is instead of asking /api/preview for the same article again.
  function previewPayloadForArchive(url) {
    return currentPreviewPayload &&
      normalizeVisitedHref(currentPreviewPayload.url) === url &&
      Array.isArray(currentPreviewPayload.blocks) &&
      currentPreviewPayload.blocks.length > 0
      ? currentPreviewPayload
      : null;
  }

  async function retrySavedArchive(rawUrl) {
    const url = normalizeVisitedHref(rawUrl);
    if (!url) return;
    const bookmark = bookmarks.find((entry) => entry.url === url);
    if (!bookmark) {
      removePendingArchiveSave(url);
      return;
    }
    await archiveSavedArticle(bookmark, { announce: true });
  }

  // Stores one article's archive. The URL is queued before the request so a
  // tab close mid-write is retried later; it leaves the queue only after a
  // success or a permanent rejection. `announce` surfaces a non-blocking
  // failure toast (with Retry for transient failures) instead of failing
  // silently behind the "Saved for later" toast.
  async function archiveSavedArticle(bookmark, { announce = false } = {}) {
    const url = normalizeVisitedHref(bookmark?.url);
    if (!url) return false;
    if (!articlePreviewEnabled) return false;
    if (!isBookmarked(url)) {
      removePendingArchiveSave(url);
      return false;
    }
    queueArchiveSave(url);

    const fail = ({ retry, message }) => {
      if (!retry) removePendingArchiveSave(url);
      if (announce) {
        showToast(
          message,
          "error",
          retry
            ? {
                actionLabel: "Retry",
                onAction: () => void retrySavedArchive(url),
              }
            : {},
        );
      }
      return false;
    };

    try {
      let payload = previewPayloadForArchive(url);
      if (!payload) {
        if (!browserOnline) {
          return fail({
            retry: true,
            message:
              "Saved - the offline copy will download when you're back online.",
          });
        }
        const previewResponse = await fetchPreviewWithRetry(url);
        if (!previewResponse.ok) {
          const permanent =
            previewResponse.status === 404 || previewResponse.status === 422;
          return fail({
            retry: !permanent,
            message: permanent
              ? "Saved, but this article can't be archived for offline reading."
              : "Saved, but the offline copy failed.",
          });
        }
        payload = await previewResponse.json();
      }
      if (
        !payload ||
        !Array.isArray(payload.blocks) ||
        payload.blocks.length === 0
      ) {
        return fail({
          retry: false,
          message:
            "Saved, but this article can't be archived for offline reading.",
        });
      }
      // A quick save-then-remove can finish its delete before this fetch
      // returns; never write an archive for an article that is no longer
      // bookmarked, and clean up if the removal lands mid-write.
      if (!isBookmarked(url)) {
        removePendingArchiveSave(url);
        return false;
      }
      const response = await fetch("/api/saved", {
        method: "PUT",
        headers: savedRequestHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          url,
          title: payload.title || bookmark.title || "",
          site_name: payload.site_name || "",
          byline: payload.byline ?? null,
          published_at: payload.published_at ?? null,
          reading_minutes: payload.reading_minutes ?? null,
          blocks: payload.blocks,
        }),
      });
      if (!response.ok) {
        const permanent = response.status < 500 && response.status !== 429;
        return fail({
          retry: !permanent,
          message: permanent
            ? "Saved, but this article can't be archived for offline reading."
            : "Saved, but the offline copy failed.",
        });
      }
      if (!isBookmarked(url)) {
        void deleteArchivedArticle(url);
        return false;
      }
      removePendingArchiveSave(url);
      savedArchiveQuery = null;
      savedArchiveMatches = null;
      markArchivedOffline(url);
      // Warm the service worker cache so the archived copy opens offline
      // even if the reader never opens the article before losing the network.
      try {
        await fetchSavedArchive(url);
      } catch {
        // The archive is stored server-side; caching is best effort.
      }
      return true;
    } catch {
      return fail({
        retry: true,
        message: "Saved, but the offline copy failed.",
      });
    }
  }

  async function downloadArticleForOffline(bookmark) {
    const archived = await archiveSavedArticle(bookmark);
    showToast(
      archived ? "Downloaded for offline" : "Could not download this article",
      archived ? undefined : "error",
      archived
        ? {}
        : {
            actionLabel: "Retry",
            onAction: () => void retrySavedArchive(bookmark.url),
          },
    );
  }

  // Full-text search over this key's archived blocks. Local title/brief
  // matching renders immediately; the server result adds bookmarks whose
  // saved body matches but whose snapshot text does not. A failed archive
  // search is surfaced once per query instead of silently showing fewer
  // matches than exist.
  function reportSavedSearchUnavailable(query) {
    if (savedSearchFailedQuery === query) return;
    savedSearchFailedQuery = query;
    showToast(
      "Saved search is unavailable - showing title matches only",
      "error",
    );
  }

  async function refreshSavedArchiveSearch(query) {
    if (!browserOnline) {
      reportSavedSearchUnavailable(query);
      return;
    }
    const requestId = ++savedSearchSequence;
    try {
      const response = await fetch(
        `/api/saved?q=${encodeURIComponent(query)}`,
        { headers: savedRequestHeaders() },
      );
      if (!response.ok) {
        reportSavedSearchUnavailable(query);
        return;
      }
      const payload = await response.json();
      if (requestId !== savedSearchSequence) return;
      savedSearchFailedQuery = null;
      savedArchiveQuery = query;
      savedArchiveMatches = new Set(
        (Array.isArray(payload.items) ? payload.items : [])
          .map((item) => normalizeVisitedHref(item?.url))
          .filter(Boolean),
      );
      if (activeFilter === "saved" && activeQuery === query) {
        renderSavedFeed({ query });
      }
    } catch {
      reportSavedSearchUnavailable(query);
    }
  }

  function savedMatchesQuery(bookmark, query) {
    const terms = query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (terms.length === 0) return true;
    const haystack = [
      bookmark.title,
      bookmark.brief,
      bookmark.host,
      sourceLabels[bookmark.source] || bookmark.source,
      bookmark.url,
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  }

  function applyBookmarkState() {
    if (cardsGrid) {
      cardsGrid.querySelectorAll(".item-card").forEach((card) => {
        const link = card.querySelector(".item-title a");
        const button = card.querySelector("[data-bookmark-toggle]");
        if (!link || !button) return;
        const saved = isBookmarked(link.getAttribute("href") || "");
        button.classList.toggle("is-hidden", !bookmarksEnabled);
        button.classList.toggle("is-saved", saved);
        button.setAttribute("aria-pressed", String(saved));
        const label = saved ? "Remove from saved" : "Save for later";
        button.setAttribute("aria-label", label);
        button.setAttribute("title", label);
      });
    }
    const previewSaved = currentPreviewItem
      ? isBookmarked(currentPreviewItem.url)
      : false;
    const previewBookmarkLabel = previewSaved
      ? "Remove from saved"
      : "Save for later";
    if (previewBookmarkButton) {
      previewBookmarkButton.classList.toggle("is-hidden", !bookmarksEnabled);
      previewBookmarkButton.classList.toggle("is-saved", previewSaved);
      previewBookmarkButton.setAttribute("aria-pressed", String(previewSaved));
      previewBookmarkButton.setAttribute("aria-label", previewBookmarkLabel);
      previewBookmarkButton.setAttribute("title", previewBookmarkLabel);
      previewBookmarkButton.disabled = !currentPreviewItem;
    }
    applyOfflineState();
  }

  function previewCardIndex() {
    if (!currentPreviewItem || !cardsGrid) return -1;
    const cards = Array.from(cardsGrid.querySelectorAll(".item-card"));
    const activeIndex = cards.findIndex((card) =>
      card.classList.contains("is-previewing"),
    );
    if (activeIndex >= 0) return activeIndex;
    return cards.findIndex((card) => {
      const link = card.querySelector(".item-title a");
      return (
        link &&
        normalizeVisitedHref(link.getAttribute("href") || "") ===
          currentPreviewItem.url
      );
    });
  }

  // Skip duplicate or unusable cards so a click always moves the preview to
  // a different article, even when appended pages overlap the current list.
  function previewTargetIndex(direction) {
    if (!currentPreviewItem || !cardsGrid) return -1;
    const cards = Array.from(cardsGrid.querySelectorAll(".item-card"));
    const index = previewCardIndex();
    if (index < 0) return -1;
    for (
      let target = index + direction;
      target >= 0 && target < cards.length;
      target += direction
    ) {
      const data = cardDataFromCard(cards[target]);
      if (data && data.url !== currentPreviewItem.url) return target;
    }
    return -1;
  }

  function applyPreviewActiveCardState() {
    if (!cardsGrid) return;
    const activeUrl = currentPreviewItem?.url || "";
    cardsGrid.querySelectorAll(".item-card").forEach((card) => {
      const link = card.querySelector(".item-title a");
      const isActive =
        activeUrl !== "" &&
        link &&
        normalizeVisitedHref(link.getAttribute("href") || "") === activeUrl;
      card.classList.toggle("is-previewing", Boolean(isActive));
    });
    applyCardTabStops();
  }

  function updatePreviewNavigation() {
    const currentIndex = previewCardIndex();
    if (previewPrevButton) {
      previewPrevButton.disabled = previewTargetIndex(-1) < 0;
    }
    if (previewNextButton) {
      const hasNextCard = previewTargetIndex(1) >= 0;
      previewNextButton.disabled =
        currentIndex < 0 || (!hasNextCard && !hasNext);
    }
  }

  function openPreviewAtIndex(targetIndex) {
    if (!cardsGrid) return;
    const cards = Array.from(cardsGrid.querySelectorAll(".item-card"));
    const targetCard = cards[targetIndex];
    const data = cardDataFromCard(targetCard);
    if (!data) return;
    rememberVisitedLink(data.url);
    openArticlePreview(data, { trigger: targetCard });
    targetCard.scrollIntoView({ block: "nearest" });
  }

  async function loadMoreForPreview() {
    if (previewAutoLoadingMore || feedLoading || !hasNext) return;
    previewAutoLoadingMore = true;
    try {
      await fetchItems({
        source: activeFilter,
        query: activeQuery,
        offset: loadedCount,
        append: true,
        loadingMessage: "Loading more items…",
      });
      const targetIndex = previewTargetIndex(1);
      if (targetIndex >= 0) openPreviewAtIndex(targetIndex);
    } catch {
      showToast("Failed to load more items", "error");
    } finally {
      previewAutoLoadingMore = false;
      updatePreviewNavigation();
    }
  }

  function navigatePreview(direction) {
    if (!currentPreviewItem || !cardsGrid) return;
    const targetIndex = previewTargetIndex(direction);
    if (targetIndex >= 0) {
      openPreviewAtIndex(targetIndex);
      return;
    }
    if (direction === 1 && hasNext) {
      void loadMoreForPreview();
    }
  }

  /** Fresh browsers start with the built-in feeds selected; custom feeds
   * (`feed:` keys) stay out of the bar until the user enables them in
   * Settings → Sources. */
  function defaultSelectedSourceKeys() {
    return availableSourceKeys().filter((key) => !key.startsWith("feed:"));
  }

  function loadSelectedSources() {
    try {
      const parsed = JSON.parse(
        localStorage.getItem(sourceConfigStorageKey) || "null",
      );
      const normalized = normalizeSelectedSources(parsed);
      if (normalized.length > 0) return normalized;
    } catch {
      // Fall through to the defaults.
    }
    return defaultSelectedSourceKeys();
  }

  function loadUIDensity() {
    try {
      return normalizeUIDensity(
        localStorage.getItem(densityConfigStorageKey) || "current",
      );
    } catch {
      return "current";
    }
  }

  function loadUILayout() {
    try {
      return normalizeUILayout(
        localStorage.getItem(layoutConfigStorageKey) || "top",
      );
    } catch {
      return "top";
    }
  }

  function normalizeThemePreference(rawValue) {
    return themePreferences.includes(rawValue) ? rawValue : "system";
  }

  function resolveTheme(preference) {
    if (preference !== "system") return preference;
    return window.matchMedia?.("(prefers-color-scheme: light)")?.matches
      ? "light"
      : "dark";
  }

  function loadThemePreference() {
    try {
      return normalizeThemePreference(localStorage.getItem(themeStorageKey));
    } catch {
      return "system";
    }
  }

  function persistSelectedSources() {
    localStorage.setItem(
      sourceConfigStorageKey,
      JSON.stringify(selectedSources),
    );
    markPreferencesChanged();
  }

  function persistUIDensity() {
    localStorage.setItem(densityConfigStorageKey, uiDensity);
    markPreferencesChanged();
  }

  function persistUILayout() {
    localStorage.setItem(layoutConfigStorageKey, uiLayout);
    markPreferencesChanged();
  }

  function loadInterests() {
    try {
      const stored = localStorage.getItem(interestsStorageKey);
      return stored === null ? defaultInterests : stored.trim();
    } catch {
      return defaultInterests;
    }
  }

  function persistInterests(next) {
    localStorage.setItem(interestsStorageKey, next);
    markPreferencesChanged();
  }

  function loadAiPersonalizationEnabled() {
    try {
      return localStorage.getItem(aiPersonalizationStorageKey) === "true";
    } catch {
      return false;
    }
  }

  function persistAiPersonalizationEnabled(next) {
    localStorage.setItem(aiPersonalizationStorageKey, next ? "true" : "false");
    markPreferencesChanged();
  }

  function loadArticlePreviewEnabled() {
    try {
      return localStorage.getItem(articlePreviewStorageKey) === "true";
    } catch {
      return false;
    }
  }

  function persistArticlePreviewEnabled(next) {
    localStorage.setItem(articlePreviewStorageKey, next ? "true" : "false");
    markPreferencesChanged();
  }

  function loadMermaidEnabled() {
    try {
      return localStorage.getItem(mermaidStorageKey) === "true";
    } catch {
      return false;
    }
  }

  function persistMermaidEnabled(next) {
    localStorage.setItem(mermaidStorageKey, next ? "true" : "false");
    markPreferencesChanged();
  }

  function loadMomentumSortEnabled() {
    try {
      return localStorage.getItem(momentumSortStorageKey) === "true";
    } catch {
      return false;
    }
  }

  function persistMomentumSortEnabled(next) {
    localStorage.setItem(momentumSortStorageKey, next ? "true" : "false");
    markPreferencesChanged();
  }

  // Single-character shortcuts (WCAG 2.1.4). Slash and question mark are
  // fixed; the four article keys are remappable and the whole set can be
  // turned off, both persisted in localStorage.
  function isValidShortcutKey(value) {
    return (
      typeof value === "string" &&
      value.length === 1 &&
      !/\s/.test(value) &&
      value !== "/" &&
      value !== "?"
    );
  }

  function loadShortcutPreferences() {
    const fallback = { enabled: true, keys: { ...defaultShortcutKeys } };
    try {
      const parsed = JSON.parse(
        localStorage.getItem(shortcutsStorageKey) || "null",
      );
      if (!parsed || typeof parsed !== "object") return fallback;
      const keys = {};
      const seen = new Set();
      for (const action of shortcutActions) {
        const key = parsed.keys?.[action];
        if (!isValidShortcutKey(key) || seen.has(key.toLowerCase())) {
          return fallback;
        }
        seen.add(key.toLowerCase());
        keys[action] = key;
      }
      return { enabled: parsed.enabled !== false, keys };
    } catch {
      return fallback;
    }
  }

  function persistShortcutPreferences() {
    // Device-local by design: keyboard preferences are not part of the sync
    // or export schema, so they never mark the synced state dirty.
    localStorage.setItem(
      shortcutsStorageKey,
      JSON.stringify(shortcutPreferences),
    );
  }

  function syncShortcutControls() {
    if (shortcutsToggle) {
      shortcutsToggle.checked = shortcutPreferences.enabled;
    }
    if (shortcutsDisabledNote) {
      shortcutsDisabledNote.classList.toggle(
        "is-hidden",
        shortcutPreferences.enabled,
      );
    }
    shortcutInputs.forEach((input) => {
      const action = input.dataset.shortcutInput;
      if (action && shortcutPreferences.keys[action]) {
        input.value = shortcutPreferences.keys[action];
      }
    });
    shortcutKeyLabels.forEach((label) => {
      const action = label.dataset.shortcutKey;
      if (action === "search") {
        label.textContent = "/";
      } else if (action && shortcutPreferences.keys[action]) {
        label.textContent = shortcutPreferences.keys[action];
      }
    });
  }

  function applyShortcutPreferences(next, { persist = true } = {}) {
    shortcutPreferences = next;
    if (persist) {
      persistShortcutPreferences();
    }
    syncShortcutControls();
  }

  function loadInstallPromptHidden() {
    try {
      return localStorage.getItem(installPromptHiddenStorageKey) === "true";
    } catch {
      return false;
    }
  }

  function persistInstallPromptHidden() {
    localStorage.setItem(installPromptHiddenStorageKey, "true");
  }

  function syncThemeOptions() {
    themeOptions.forEach((option) => {
      option.checked = option.value === themePreference;
    });
  }

  function currentThemeSelection() {
    return (
      themeOptions.find((option) => option.checked)?.value || themePreference
    );
  }

  function syncDialogOpenState(isOpen) {
    root.classList.toggle("is-dialog-open", isOpen);
    document.body.classList.toggle("is-dialog-open", isOpen);
  }

  function applyUIDensity(nextDensity, { persist = true } = {}) {
    uiDensity = normalizeUIDensity(nextDensity);
    if (uiDensity === "current") {
      root.removeAttribute("data-ui-density");
    } else {
      root.dataset.uiDensity = uiDensity;
    }
    if (persist) {
      persistUIDensity();
    }
  }

  const sidebarLayoutMedia = window.matchMedia?.(
    "(min-width: 901px) and (orientation: landscape)",
  );

  // Phones in landscape (and narrow landscape windows) keep the feed column
  // beside the preview. That split only fits beside the collapsed rail, so an
  // expanded sidebar collapses while an article is open.
  const compactLandscapePreviewMedia = window.matchMedia?.(
    "(min-width: 901px) and (orientation: landscape) and (max-height: 520px), " +
      "(min-width: 901px) and (orientation: landscape) and (max-width: 1000px)",
  );

  function layoutUsesSidebar() {
    return uiLayout === "sidebar" && sidebarLayoutMedia?.matches === true;
  }

  function applyUILayout(nextLayout, { persist = true } = {}) {
    uiLayout = normalizeUILayout(nextLayout);
    if (uiLayout === "sidebar") {
      root.dataset.uiLayout = "sidebar";
    } else {
      root.removeAttribute("data-ui-layout");
    }
    renderSearch();
    updateFilterOverflow();
    syncSidebarHeaderTools();
    if (layoutUsesSidebar()) {
      if (sidebarActionsOpen()) positionSidebarActionsPointer();
    } else {
      setSidebarActionsOpen(false);
    }
    if (persist) {
      persistUILayout();
    }
  }

  // Sidebar collapse (icon rail). Device-local like the keyboard shortcuts;
  // theme-init.js applies the stored state before paint.
  const sidebarCollapsedStorageKey = `${STORAGE_PREFIX}sidebarCollapsed`;
  // Set when opening a preview auto-collapsed the sidebar; the close path
  // restores the expanded layout without persisting the temporary state.
  let sidebarCollapsedForPreview = false;
  const sidebarToggleButton = document.createElement("button");
  sidebarToggleButton.className = "icon-button sidebar-toggle";
  sidebarToggleButton.type = "button";
  sidebarToggleButton.setAttribute("aria-expanded", "true");
  // The common panel-left icon (rectangle, divider, chevron) marks the
  // collapse control; CSS mirrors the chevron when the rail is collapsed.
  sidebarToggleButton.innerHTML = trustedHtml(
    '<svg class="theme-icon sidebar-toggle-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9.5 4.5v15" fill="none" stroke="currentColor" stroke-width="1.8"/><path class="sidebar-toggle-chevron" d="m16 9.5-3 2.5 3 2.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/></svg>',
  );
  // The actions menu sits just before the collapse control on the brand row.
  const sidebarActionsButton = document.createElement("button");
  sidebarActionsButton.className = "icon-button sidebar-actions-toggle";
  sidebarActionsButton.type = "button";
  sidebarActionsButton.setAttribute("aria-expanded", "false");
  sidebarActionsButton.setAttribute("aria-controls", "header-actions");
  sidebarActionsButton.setAttribute("aria-label", "More actions");
  sidebarActionsButton.setAttribute("title", "More actions");
  sidebarActionsButton.innerHTML = trustedHtml(
    '<span class="notifications-icon-wrap"><svg class="theme-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/></svg><span class="notification-dot is-hidden" data-sidebar-actions-dot aria-hidden="true"></span></span>',
  );
  const sidebarActionsDot = sidebarActionsButton.querySelector(
    "[data-sidebar-actions-dot]",
  );

  // The actions panel can hide an available install, a new version, or an
  // unseen notification; mirror those indicators on the "…" toggle.
  function syncSidebarActionsDot() {
    if (!sidebarActionsDot) return;
    const hasIndicator =
      (updateButton && !updateButton.classList.contains("is-hidden")) ||
      (installButton && !installButton.classList.contains("is-hidden")) ||
      (notificationsDot && !notificationsDot.classList.contains("is-hidden"));
    sidebarActionsDot.classList.toggle("is-hidden", !hasIndicator);
  }

  const headerTools = document.createElement("div");
  headerTools.className = "header-tools";
  headerTools.append(sidebarToggleButton, sidebarActionsButton);
  const sidebarToggleAnchor = document.querySelector(".header-top .brand");
  if (sidebarToggleAnchor) {
    sidebarToggleAnchor.after(headerTools);
  } else {
    document.querySelector(".header-top")?.append(headerTools);
  }

  const headerActions = document.querySelector(".header-actions");
  const headerActionsInner = headerActions?.querySelector(
    ".header-actions-inner",
  );

  // In the sidebar the refresh control sits on the brand row, between the
  // collapse and actions buttons; the top bar keeps it in the actions row.
  function syncSidebarHeaderTools() {
    if (!refreshButton) return;
    if (layoutUsesSidebar()) {
      if (refreshButton.parentElement !== headerTools) {
        headerTools.insertBefore(refreshButton, sidebarActionsButton);
      }
      return;
    }
    if (refreshButton.parentElement === headerActionsInner) return;
    const settingsButton = headerActionsInner?.querySelector(
      "[data-source-config-open]",
    );
    if (settingsButton) {
      headerActionsInner.insertBefore(refreshButton, settingsButton);
    }
  }

  function sidebarActionsOpen() {
    return root.dataset.sidebarActionsOpen === "true";
  }

  // Keep the panel's pointer centered on the "…" button as the sidebar
  // switches between its expanded width and the rail.
  function positionSidebarActionsPointer() {
    if (!headerActions || !sidebarActionsOpen()) return;
    const panel = headerActions.getBoundingClientRect();
    if (panel.width === 0) return;
    const button = sidebarActionsButton.getBoundingClientRect();
    // In the rail the panel hangs from the "…" button, not the whole
    // brand-plus-tools header; the expanded sidebar uses the CSS offset.
    if (root.dataset.sidebarCollapsed === "true") {
      const headerTop = headerActions.parentElement?.getBoundingClientRect();
      if (headerTop) {
        const rem = Number.parseFloat(getComputedStyle(root).fontSize) || 16;
        headerActions.style.top = `${button.bottom + rem * 0.4 - headerTop.top}px`;
      }
    } else {
      headerActions.style.removeProperty("top");
    }
    const offset = button.left + button.width / 2 - panel.left;
    headerActions.style.setProperty(
      "--actions-pointer",
      `${Math.max(14, Math.min(panel.width - 14, offset))}px`,
    );
  }

  function setSidebarActionsOpen(open) {
    if (open) {
      root.dataset.sidebarActionsOpen = "true";
      positionSidebarActionsPointer();
    } else {
      root.removeAttribute("data-sidebar-actions-open");
      setNotificationsMenuOpen(false);
    }
    sidebarActionsButton.setAttribute("aria-expanded", String(open));
  }

  sidebarActionsButton.addEventListener("click", (event) => {
    event.stopPropagation();
    setSidebarActionsOpen(!sidebarActionsOpen());
  });

  headerActions?.addEventListener("click", (event) => {
    if (!sidebarActionsOpen()) return;
    // Choosing an action closes the menu (the notifications row navigates).
    setSidebarActionsOpen(false);
  });

  window.addEventListener("resize", () => {
    if (sidebarActionsOpen()) positionSidebarActionsPointer();
  });

  document.addEventListener("click", (event) => {
    if (!sidebarActionsOpen()) return;
    if (headerActions?.contains(event.target)) return;
    if (sidebarActionsButton.contains(event.target)) return;
    setSidebarActionsOpen(false);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !sidebarActionsOpen()) return;
    setSidebarActionsOpen(false);
    sidebarActionsButton.focus();
  });

  function syncSidebarToggle() {
    const collapsed = root.dataset.sidebarCollapsed === "true";
    sidebarToggleButton.setAttribute("aria-expanded", String(!collapsed));
    const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
    sidebarToggleButton.setAttribute("aria-label", label);
    sidebarToggleButton.setAttribute("title", label);
  }

  function setSidebarCollapsed(collapsed, { persist = true } = {}) {
    if (collapsed) {
      root.dataset.sidebarCollapsed = "true";
    } else {
      root.removeAttribute("data-sidebar-collapsed");
    }
    if (persist) {
      try {
        if (collapsed) {
          localStorage.setItem(sidebarCollapsedStorageKey, "true");
        } else {
          localStorage.removeItem(sidebarCollapsedStorageKey);
        }
      } catch {
        // Storage being unavailable only loses the state across reloads.
      }
    }
    syncSidebarToggle();
    // Collapsing the rail also closes an empty search field that the rail's
    // search button opened.
    if (
      collapsed &&
      !activeQuery &&
      (searchOpen || (searchInput && searchInput.value))
    ) {
      cancelPendingSearch();
      ignoreNextEmptySearchInput = false;
      searchOpen = false;
      if (searchInput) searchInput.value = "";
      renderSearch();
    }
    if (sidebarActionsOpen()) positionSidebarActionsPointer();
  }

  // In compact landscape the preview keeps the feed column beside it, so an
  // expanded sidebar would squeeze the feed into a sliver; drop to the rail
  // for as long as the preview is open.
  function collapseSidebarForPreview() {
    if (
      layoutUsesSidebar() &&
      compactLandscapePreviewMedia?.matches === true &&
      root.dataset.sidebarCollapsed !== "true"
    ) {
      sidebarCollapsedForPreview = true;
      setSidebarCollapsed(true, { persist: false });
    }
  }

  function restoreSidebarAfterPreview() {
    if (!sidebarCollapsedForPreview) return;
    sidebarCollapsedForPreview = false;
    // A manual expand during the preview already restored the layout.
    if (root.dataset.sidebarCollapsed === "true") {
      setSidebarCollapsed(false, { persist: false });
    }
  }

  sidebarToggleButton.addEventListener("click", () => {
    // A manual toggle wins over the preview's temporary collapse.
    sidebarCollapsedForPreview = false;
    setSidebarCollapsed(root.dataset.sidebarCollapsed !== "true");
  });
  syncSidebarToggle();

  function shouldRestrictAllSources() {
    return (
      selectedSources.length > 0 &&
      selectedSources.length < availableSourceKeys().length
    );
  }

  function visibleFilterKeys() {
    // Display in registry order (built-ins, then custom feeds in the admin's
    // sort_order) so a stored selection cannot pin an outdated feed order.
    const selected = new Set(selectedSources);
    const ordered = availableSourceKeys().filter((key) => selected.has(key));
    const keys =
      selectedSources.length > 1 ? ["all", ...ordered] : [...ordered];
    if (bookmarksEnabled) keys.push("saved");
    return keys;
  }

  function personalizationConfigured() {
    return aiPersonalizationEnabled && interests !== "";
  }

  function shouldShowPersonalized() {
    return (
      activeFilter === "all" && personalizationConfigured() && !activeQuery
    );
  }

  // The momentum opt-in gates both the sort and the card badges; the badges
  // are always in the SSR payload and CSS hides them until this root class
  // is present.
  function applyMomentumUiState() {
    root.classList.toggle("is-momentum-enabled", momentumSortEnabled);
    if (momentumSortToggle) {
      momentumSortToggle.checked = momentumSortEnabled;
    }
  }

  // The subpages render the sidebar links server-side; the device's source
  // selection and Saved state live only on the client, so keep them in sync.
  function renderSidebarNav() {
    if (!sidebarNav) return;
    const selected = new Set(selectedSources);
    sidebarNav.querySelectorAll("[data-sidebar-source]").forEach((link) => {
      const key = link.dataset.sidebarSource || "";
      link.classList.toggle("is-hidden", !selected.has(key));
    });
    if (!bookmarksEnabled) {
      sidebarSavedLink?.remove();
      sidebarSavedLink = null;
      return;
    }
    if (!sidebarSavedLink) {
      sidebarSavedLink = document.createElement("a");
      sidebarSavedLink.className = "filter-button filter-button--saved";
      sidebarSavedLink.href = "/?view=saved";
      sidebarNav.append(sidebarSavedLink);
    }
    const count = bookmarks.length;
    const label =
      count > 0 ? `Saved articles, ${count} saved` : "Saved articles";
    sidebarSavedLink.setAttribute("aria-label", label);
    sidebarSavedLink.setAttribute("title", label);
    sidebarSavedLink.innerHTML = trustedHtml(
      `<span class="filter-icon-wrap">${bookmarkIcons}${count > 0 ? '<span class="filter-badge" aria-hidden="true"></span>' : ""}</span><span class="filter-label">Saved</span>`,
    );
  }

  function renderFilters() {
    renderSidebarNav();
    if (!filterNav) return;
    const keys = visibleFilterKeys();
    const feedCount = keys.filter(
      (key) => key !== "all" && key !== "saved",
    ).length;
    // Phones collapse the For You label to its icon once the bar carries
    // more than five feeds; the matching rule lives in style.css.
    filterNav.classList.toggle("is-compact", feedCount > 5);
    const renderChip = (key) => {
      const isActive = key === activeFilter;
      if (key === "all") {
        return `<button class="filter-button filter-button--for-you${isActive ? " is-active" : ""}" type="button" data-filter="${key}" aria-pressed="${String(isActive)}" aria-label="For You" title="For You"><svg class="filter-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.937A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L13.5 8.5a2 2 0 0 0 1.437 1.437l6.135 1.582a.5.5 0 0 1 0 .962L14.937 14.063A2 2 0 0 0 13.5 15.5l-1.582 6.135a.5.5 0 0 1-.963 0z" fill="currentColor"/></svg><span class="filter-label">For You</span></button>`;
      }
      if (key === "saved") {
        const count = bookmarks.length;
        // The dot marks presence; the count stays in the label/tooltip.
        const label =
          count > 0 ? `Saved articles, ${count} saved` : "Saved articles";
        return `<button class="filter-button filter-button--saved${isActive ? " is-active" : ""}" type="button" data-filter="saved" aria-pressed="${String(isActive)}" aria-label="${escapeAttr(label)}" title="${escapeAttr(label)}"><span class="filter-icon-wrap">${bookmarkIcons}${count > 0 ? `<span class="filter-badge" aria-hidden="true"></span>` : ""}</span><span class="filter-label">Saved</span></button>`;
      }
      return `<button class="filter-button filter-button--icon${isActive ? " is-active" : ""}" type="button" data-filter="${key}" aria-pressed="${String(isActive)}" aria-label="${escapeAttr(sourceLabels[key] || key)}" title="${escapeAttr(sourceLabels[key] || key)}"><span class="filter-icon-wrap"><img class="source-icon-image source-icon-image--filter source-icon-image--${escapeAttr(key)}" src="${escapeAttr(sourceIconPaths[key] || "")}" alt="" aria-hidden="true" /></span><span class="filter-label">${escapeAttr(sourceLabels[key] || key)}</span></button>`;
    };
    filterNav.innerHTML = trustedHtml(
      keys.map(renderChip).join(""),
    ); // Fixed local source definitions only; all interpolated values are escaped above.
    // The chip rewrite above drops the trigger; re-append it so it stays the
    // last item in the row.
    filterNav.append(filterOverflowButton);
    updateFilterOverflow();
  }

  function setFilterMenuOpen(open) {
    if (!filterMenu) return;
    filterMenu.classList.toggle("is-hidden", !open);
    filterOverflowButton.setAttribute("aria-expanded", String(open));
  }

  function filterMenuLabel(chip) {
    const label = chip.querySelector(".filter-label");
    if (label) return label.textContent || "";
    if (chip.dataset.filter === "saved") return "Saved";
    return chip.getAttribute("aria-label") || chip.dataset.filter || "";
  }

  function renderFilterMenu() {
    if (!filterNav || !filterMenuList) return;
    filterMenuList.textContent = "";
    filterNav
      .querySelectorAll(".filter-button.is-overflow-hidden")
      .forEach((chip) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "filter-menu-item";
        if (chip.classList.contains("is-active")) {
          item.classList.add("is-active");
        }
        item.dataset.filter = chip.dataset.filter || "all";
        item.setAttribute("role", "menuitem");
        const iconWrap = document.createElement("span");
        iconWrap.className = "filter-icon-wrap";
        for (const child of chip.children) {
          if (child.classList?.contains("filter-label")) continue;
          iconWrap.appendChild(child.cloneNode(true));
        }
        item.appendChild(iconWrap);
        const chipLabel = chip.querySelector(".filter-label");
        if (chipLabel) {
          item.appendChild(chipLabel.cloneNode(true));
        } else {
          const label = document.createElement("span");
          label.className = "filter-label";
          label.textContent = filterMenuLabel(chip);
          item.appendChild(label);
        }
        filterMenuList.appendChild(item);
      });
  }

  function positionFilterPointer() {
    if (!filterMenu || !filterOverflowButton) return;
    if (filterMenu.classList.contains("is-hidden")) return;
    const button = filterOverflowButton.getBoundingClientRect();
    const menu = filterMenu.getBoundingClientRect();
    const offset = button.left + button.width / 2 - menu.left;
    filterMenu.style.setProperty(
      "--filter-pointer",
      `${Math.max(14, Math.min(menu.width - 14, offset))}px`,
    );
  }

  function updateFilterOverflow() {
    if (!filterNav) return;
    const chips = [...filterNav.querySelectorAll(".filter-button")];
    const chipGap =
      Number.parseFloat(getComputedStyle(filterNav).columnGap) || 0;
    const controlHeight =
      filterNav.querySelector(".filter-button")?.getBoundingClientRect()
        .height || 35;

    // Measure the natural state first: every chip visible and For You's
    // label expanded. Never measure the nav's scrollWidth here - it clamps
    // to the nav's own size, which changes as chips and the button are
    // hidden, and would make the decision oscillate.
    filterNav.classList.remove("is-overflowing");
    chips.forEach((chip) => chip.classList.remove("is-overflow-hidden"));
    filterOverflowButton.classList.remove("is-visible");

    // Only the rendered sidebar drops the chip row; a phone in portrait still
    // shows the top bar even when the stored layout preference is "sidebar",
    // so the overflow fit has to keep working there.
    if (layoutUsesSidebar()) {
      setFilterMenuOpen(false);
      return;
    }
    if (!filterCluster || filterCluster.clientWidth === 0) return;

    // Reserve the trigger's slot at the end of the row - its width plus the
    // row gap before it - and keep a 1px safety margin so a subpixel-rounded
    // chip can never peek out from under it.
    const availableWidth =
      filterCluster.clientWidth - controlHeight - chipGap - 1;
    const expandedWidth = chips.reduce(
      (total, chip, index) =>
        total + chip.getBoundingClientRect().width + (index === 0 ? 0 : chipGap),
      0,
    );
    if (expandedWidth <= availableWidth + 1) {
      setFilterMenuOpen(false);
      return;
    }

    // The row overflows. Collapse For You to its icon, then keep only the
    // chips that fit; the active chip always stays visible and the rest move
    // to the dropdown.
    filterNav.classList.add("is-overflowing");
    const widths = chips.map((chip) => chip.getBoundingClientRect().width);
    const activeIndex = chips.findIndex((chip) =>
      chip.classList.contains("is-active"),
    );
    const visible = chips.map(() => true);
    const visibleWidth = () => {
      let sum = 0;
      let count = 0;
      chips.forEach((chip, index) => {
        if (!visible[index]) return;
        sum += widths[index];
        count += 1;
      });
      return sum + Math.max(0, count - 1) * chipGap;
    };
    for (
      let index = chips.length - 1;
      index >= 0 && visibleWidth() > availableWidth;
      index -= 1
    ) {
      // For You (or the only source) and the active filter stay in the bar
      // while they fit; the dropdown holds the rest.
      if (index === 0 || index === activeIndex) continue;
      visible[index] = false;
    }
    if (
      visibleWidth() > availableWidth &&
      activeIndex > 0 &&
      visible[activeIndex]
    ) {
      // The first chip and the active chip alone are wider than the bar; move
      // the active chip to the dropdown too instead of letting it sit under
      // the button.
      visible[activeIndex] = false;
      for (
        let index = chips.length - 1;
        index > 0 && visibleWidth() > availableWidth;
        index -= 1
      ) {
        visible[index] = false;
      }
    }
    let hiddenCount = 0;
    chips.forEach((chip, index) => {
      if (visible[index]) return;
      chip.classList.add("is-overflow-hidden");
      hiddenCount += 1;
    });
    filterOverflowButton.classList.toggle("is-visible", hiddenCount > 0);
    if (hiddenCount === 0) setFilterMenuOpen(false);
  }

  function renderPersonalizedIndicator() {
    if (!personalizedIndicator) return;
    personalizedIndicator.classList.toggle("is-hidden", !personalizedActive);
  }

  // ---------------------------------------------------------------------
  // Header notifications: a dot for unseen briefings and a dropdown with the
  // three latest notifications. Notifications are derived from the stored
  // daily briefings today; the menu and page stay generic so more types can
  // be added later. Read state is tracked locally by the newest seen
  // timestamp.
  // ---------------------------------------------------------------------
  const notificationsRefreshMs = 5 * 60 * 1000;
  const notificationsPollMs = 60 * 1000;
  const notificationsMenuLimit = 3;

  function hasUnseenNotifications() {
    if (!notificationsLoaded || !notificationsLatestAt) return false;
    const latest = Date.parse(notificationsLatestAt);
    const seen = Date.parse(notificationsSeenAt);
    return !Number.isNaN(latest) && (Number.isNaN(seen) || latest > seen);
  }

  function renderNotificationDot() {
    if (notificationsDot) {
      notificationsDot.classList.toggle(
        "is-hidden",
        !hasUnseenNotifications(),
      );
    }
    syncSidebarActionsDot();
  }

  function markNotificationsSeen() {
    if (notificationsLatestAt) {
      persistNotificationsSeenAt(notificationsLatestAt);
    }
    renderNotificationDot();
  }

  function notificationHref(notification) {
    const id = Number(notification?.id);
    return Number.isFinite(id)
      ? `/notifications#briefing-${id}`
      : "/notifications";
  }

  function formatNotificationTime(iso) {
    const ms = Date.parse(typeof iso === "string" ? iso : "");
    if (Number.isNaN(ms)) return "";
    return new Date(ms).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }

  function renderNotificationsMenu() {
    if (!notificationsList) return;
    if (!notificationsLoaded) {
      notificationsList.innerHTML = trustedHtml("");
      return;
    }
    if (notificationsItems.length === 0) {
      notificationsList.innerHTML = trustedHtml("");
      if (notificationsStatus) {
        notificationsStatus.textContent = "No notifications yet.";
        notificationsStatus.classList.remove("is-hidden");
      }
      notificationsMore?.classList.add("is-hidden");
      return;
    }
    notificationsStatus?.classList.add("is-hidden");
    notificationsMore?.classList.remove("is-hidden");
    notificationsList.innerHTML = trustedHtml(notificationsItems
      .map((notification) => {
        const typeLabel =
          notification.type === "briefing" ? "Daily briefing" : "Notification";
        const time = formatNotificationTime(notification.created_at);
        const meta = time ? `${typeLabel} · ${time}` : typeLabel;
        const title =
          typeof notification.title === "string" && notification.title.trim()
            ? notification.title
            : "Untitled briefing";
        return `<li class="notification-item"><a class="notification-link" href="${escapeAttr(notificationHref(notification))}"><span class="notification-item-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7"><rect x="4.5" y="5" width="15" height="14" rx="1.6"/><path d="M8 8.8h8v3H8z" stroke-width="1.5"/><path d="M8 14.8h8M8 17.2h5" stroke-width="1.5"/></svg></span><span class="notification-item-body"><span class="notification-item-title">${escapeHtml(title)}</span><span class="notification-item-meta">${escapeHtml(meta)}</span></span></a></li>`;
      })
      .join("")); // Stored titles are escaped; the href is built from the numeric id.
    renderNotificationDot();
  }

  async function loadNotifications({ silent = false } = {}) {
    if (!notificationsRoot || notificationsLoading) return;
    notificationsLoading = true;
    if (!silent && !notificationsLoaded && notificationsStatus) {
      notificationsStatus.textContent = "Loading notifications…";
      notificationsStatus.classList.remove("is-hidden");
    }
    try {
      const response = await fetch(
        `/api/notifications?limit=${notificationsMenuLimit}`,
        { headers: { Accept: "application/json" } },
      );
      if (!response.ok) throw new Error(`fetch failed: ${response.status}`);
      const payload = await response.json();
      notificationsItems = Array.isArray(payload.notifications)
        ? payload.notifications.filter(
            (notification) =>
              notification && typeof notification === "object",
          )
        : [];
      notificationsLatestAt = notificationsItems.reduce((latest, item) => {
        const at =
          typeof item.created_at === "string" ? item.created_at : "";
        return at > latest ? at : latest;
      }, "");
      notificationsLoaded = true;
      notificationsFetchedAt = Date.now();
      // Rebuild only when the set changed, so the minute poll never disturbs
      // hover or focus. A new briefing renders at the top of the list.
      const signature = notificationsItems
        .map((item) => `${item.id}|${item.created_at}`)
        .join(",");
      if (signature !== notificationsRenderedSignature) {
        notificationsRenderedSignature = signature;
        renderNotificationsMenu();
      }
      renderNotificationDot();
      if (
        notificationsMenu &&
        !notificationsMenu.classList.contains("is-hidden")
      ) {
        markNotificationsSeen();
      }
    } catch {
      if (notificationsStatus) {
        notificationsStatus.textContent = "Couldn't load notifications.";
        notificationsStatus.classList.remove("is-hidden");
      }
    } finally {
      notificationsLoading = false;
    }
  }

  // The menu is anchored to the header row so it cannot overflow on narrow
  // screens; the pointer still tracks the bell's horizontal center.
  function positionNotificationsPointer() {
    if (!notificationsMenu || !notificationsButton) return;
    if (notificationsMenu.classList.contains("is-hidden")) return;
    const bell = notificationsButton.getBoundingClientRect();
    const menu = notificationsMenu.getBoundingClientRect();
    const offset = bell.left + bell.width / 2 - menu.left;
    notificationsMenu.style.setProperty(
      "--notifications-pointer",
      `${Math.max(14, Math.min(menu.width - 14, offset))}px`,
    );
  }

  function setNotificationsMenuOpen(open) {
    if (!notificationsMenu || !notificationsButton) return;
    notificationsMenu.classList.toggle("is-hidden", !open);
    notificationsButton.setAttribute("aria-expanded", String(open));
    if (!open) return;
    positionNotificationsPointer();
    void loadNotifications();
    markNotificationsSeen();
  }

  window.addEventListener("resize", () => {
    if (
      notificationsMenu &&
      !notificationsMenu.classList.contains("is-hidden")
    ) {
      positionNotificationsPointer();
    }
    if (filterMenu && !filterMenu.classList.contains("is-hidden")) {
      positionFilterPointer();
    }
    updateFilterOverflow();
  });

  notificationsButton?.addEventListener("click", (event) => {
    // In the sidebar actions menu the row links to the notifications page;
    // in the top bar the bell toggles its floating dropdown.
    event.preventDefault();
    event.stopPropagation();
    if (layoutUsesSidebar()) {
      window.location.assign(
        notificationsMore?.getAttribute("href") || "/notifications",
      );
      return;
    }
    const open = notificationsMenu
      ? notificationsMenu.classList.contains("is-hidden")
      : false;
    setNotificationsMenuOpen(open);
  });

  document.addEventListener("click", (event) => {
    if (
      !notificationsRoot ||
      !notificationsMenu ||
      notificationsMenu.classList.contains("is-hidden")
    ) {
      return;
    }
    if (notificationsRoot.contains(event.target)) return;
    setNotificationsMenuOpen(false);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (
      notificationsMenu &&
      !notificationsMenu.classList.contains("is-hidden")
    ) {
      setNotificationsMenuOpen(false);
      notificationsButton?.focus();
    }
  });

  function sourceOptionInputs() {
    return Array.from(document.querySelectorAll("[data-source-option]"));
  }

  function syncConfigOptions() {
    sourceOptionInputs().forEach((option) => {
      option.checked = selectedSources.includes(option.value);
    });
  }

  function settingsSourceEntries() {
    if (sourceRegistryEntries.length === 0) {
      return builtInSourceKeys.map((key) => ({
        key,
        label: sourceLabels[key],
        iconPath: sourceIconPaths[key],
      }));
    }
    return sourceRegistryEntries.map((entry) => ({
      key: entry.key,
      label: entry.label,
      iconPath:
        typeof entry.iconPath === "string" && entry.iconPath
          ? entry.iconPath
          : "/static/source-icons/rss.svg",
    }));
  }

  function renderInterestTags() {
    const selected = categoryRegistry.filter((category) =>
      draftFeedInterests.includes(category.id),
    );
    if (interestValues) {
      interestValues.innerHTML = trustedHtml(
        selected
          .map(
            (category) =>
              `<button class="interest-tag" type="button" data-interest-tag="${escapeAttr(String(category.id))}" aria-label="Remove ${escapeAttr(category.name)}"><span class="interest-tag-label">${escapeHtml(category.name)}</span><span class="interest-tag-x" aria-hidden="true">×</span></button>`,
          )
          .join(""),
      );
    }
    interestPlaceholder?.classList.toggle(
      "is-hidden",
      selected.length > 0,
    );
  }

  function renderInterestOptions() {
    if (!interestMenu) return;
    interestMenu.innerHTML = trustedHtml(
      categoryRegistry
        .map((category) => {
          const pressed = draftFeedInterests.includes(category.id);
          return `<button class="interest-option" type="button" data-interest-option="${escapeAttr(String(category.id))}" aria-pressed="${String(pressed)}">${escapeHtml(category.name)}</button>`;
        })
        .join(""),
    );
  }

  function setInterestMenuOpen(open) {
    if (!interestMenu) return;
    interestMenu.classList.toggle("is-hidden", !open);
    interestToggle?.setAttribute("aria-expanded", String(open));
    interestSelect?.classList.toggle("is-open", open);
  }

  // The server renders this panel for the no-JS case; the client rebuilds it
  // so the category selectbox always comes from the same registry payload
  // the filter bar uses. Rows stay one line: title only, no category subtext.
  function renderSourcesSettings() {
    interestSelect?.classList.toggle(
      "is-hidden",
      categoryRegistry.length === 0,
    );
    renderInterestTags();
    renderInterestOptions();
    if (sourceOptionsContainer) {
      sourceOptionsContainer.innerHTML = trustedHtml(
        settingsSourceEntries()
          .map(
            (entry) => `<label class="config-option" data-source-row data-source-key="${escapeAttr(entry.key)}">
              <input type="checkbox" value="${escapeAttr(entry.key)}" data-source-option${selectedSources.includes(entry.key) ? " checked" : ""} />
              <img class="source-icon-image source-icon-image--dialog source-icon-image--${escapeAttr(entry.key)}" src="${escapeAttr(entry.iconPath)}" alt="" aria-hidden="true" />
              <span class="config-option-body">
                <span class="config-option-title">${escapeHtml(entry.label)}</span>
              </span>
            </label>`,
          )
          .join(""),
      );
    }
    applySourceFiltering();
    setInterestMenuOpen(false);
  }

  function applySourceFiltering() {
    const rows = Array.from(
      sourceOptionsContainer?.querySelectorAll("[data-source-row]") || [],
    );
    const allowed = new Set();
    for (const category of categoryRegistry) {
      if (!draftFeedInterests.includes(category.id)) continue;
      for (const key of category.sourceKeys) allowed.add(key);
    }
    let visible = 0;
    for (const row of rows) {
      let show;
      if (draftFeedInterests.length > 0) {
        show = allowed.has(row.dataset.sourceKey || "");
      } else if (categoryRegistry.length === 0) {
        // Without category data, show every feed so the list stays usable.
        show = true;
      } else {
        show = Boolean(row.querySelector("[data-source-option]")?.checked);
      }
      row.classList.toggle("is-hidden", !show);
      if (show) visible += 1;
    }
    if (sourceFilterEmpty) {
      sourceFilterEmpty.textContent =
        draftFeedInterests.length === 0
          ? "No feeds are selected."
          : "No feeds match the selected categories.";
      sourceFilterEmpty.classList.toggle("is-hidden", visible > 0);
    }
  }

  function activateConfigTab(tabKey, { focus = false } = {}) {
    const selectedTab = configTabs.find(
      (tab) => tab.dataset.configTab === tabKey,
    );
    if (!selectedTab) return;
    for (const tab of configTabs) {
      const selected = tab === selectedTab;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      const panel = document.getElementById(tab.getAttribute("aria-controls"));
      if (panel) panel.hidden = !selected;
    }
    const panels = selectedTab.closest(".config-tab-panels");
    if (panels) panels.scrollTop = 0;
    if (focus) selectedTab.focus();
  }

  function syncPersonalizationOptions() {
    if (aiPersonalizationToggle) {
      aiPersonalizationToggle.checked = aiPersonalizationEnabled;
    }
    if (interestsInput) {
      interestsInput.value = interests;
    }
  }

  function syncArticlePreviewOption() {
    if (articlePreviewToggle) {
      articlePreviewToggle.checked = articlePreviewEnabled;
    }
  }

  function syncMermaidOptionState() {
    if (!mermaidToggle) return;
    const previewOn = articlePreviewToggle
      ? articlePreviewToggle.checked
      : articlePreviewEnabled;
    mermaidToggle.disabled = !previewOn;
  }

  function syncMermaidOption() {
    if (mermaidToggle) {
      mermaidToggle.checked = mermaidEnabled;
    }
    syncMermaidOptionState();
  }

  function applyArticlePreviewEnabledState() {
    root.classList.toggle("is-article-preview-enabled", articlePreviewEnabled);
  }

  function syncBookmarksOption() {
    if (bookmarksToggle) {
      bookmarksToggle.checked = bookmarksEnabled;
    }
  }

  function syncDensityOptions() {
    densityOptions.forEach((option) => {
      option.checked = option.value === uiDensity;
    });
  }

  function syncLayoutOptions() {
    layoutOptions.forEach((option) => {
      option.checked = option.value === uiLayout;
    });
  }

  function currentSourceSelection() {
    return sourceOptionInputs()
      .filter((option) => option.checked)
      .map((option) => option.value);
  }

  function currentDensitySelection() {
    return densityOptions.find((option) => option.checked)?.value || "current";
  }

  function currentLayoutSelection() {
    return layoutOptions.find((option) => option.checked)?.value || "top";
  }

  function ensureActiveFilterIsVisible() {
    const visibleKeys = visibleFilterKeys();
    if (!visibleKeys.includes(activeFilter)) {
      activeFilter = visibleKeys[0] || "all";
    }
  }

  const renderConnectionIndicator = () => {
    if (!connectionIndicator) return;
    connectionIndicator.classList.toggle("is-hidden", browserOnline);
    connectionIndicator.setAttribute("aria-hidden", String(browserOnline));
  };

  const syncConnectivityState = () => {
    browserOnline = navigator.onLine;
    renderConnectionIndicator();
  };

  const showUpdateButton = () => {
    updateButton?.classList.remove("is-hidden");
    syncSidebarActionsDot();
  };

  let checkingForUpdate = false;
  const checkForUpdate = async () => {
    if (!loadedAppVersion || checkingForUpdate) return;
    checkingForUpdate = true;
    try {
      const response = await fetch("/api/version", { cache: "no-store" });
      if (!response.ok) return;
      const payload = await response.json();
      if (payload.version && payload.version !== loadedAppVersion) {
        showUpdateButton();
      }
    } catch {
      // Offline or request failed - try again on the next visibility/focus
      // event rather than erroring the page.
    } finally {
      checkingForUpdate = false;
    }
  };

  const renderViewMore = () => {
    const showActions = loadedCount > 0 && hasNext;
    if (footerActions) {
      footerActions.classList.toggle("is-hidden", !showActions);
    }
    if (!viewMoreButton) return;
    const showButton = hasNext && loadedCount > 0;
    const loadingMore = feedLoading && feedLoadingMode === "append";
    viewMoreButton.hidden = !showButton;
    viewMoreButton.disabled = !showButton || refreshInFlight || feedLoading;
    if (viewMoreLabel) {
      viewMoreLabel.textContent = loadingMore ? "Loading…" : "View more";
    }
  };

  const clearSkeletonTimer = () => {
    if (skeletonTimer !== null) {
      window.clearTimeout(skeletonTimer);
      skeletonTimer = null;
    }
  };

  const removeSkeletonCards = () => {
    cardsGrid
      ?.querySelectorAll("[data-skeleton]")
      .forEach((card) => card.remove());
  };

  const clearSkeletons = ({ restore = false } = {}) => {
    clearSkeletonTimer();
    if (!skeletonActive) return;
    if (restore) {
      if (skeletonMode === "replace" && cardsGrid) {
        cardsGrid.innerHTML = trustedHtml(previousGridHtml);
        localizeBriefDates(cardsGrid);
        applyVisitedLinkState();
        applyBookmarkState();
        applyPreviewActiveCardState();
        updatePreviewNavigation();
      } else {
        removeSkeletonCards();
      }
    } else if (skeletonMode === "append") {
      removeSkeletonCards();
    }
    skeletonActive = false;
    skeletonMode = "";
    previousGridHtml = "";
  };

  const showSkeletons = (mode) => {
    if (!cardsGrid) return;
    if (mode === "replace") {
      previousGridHtml = cardsGrid.innerHTML;
      skeletonMode = "replace";
      cardsGrid.innerHTML = trustedHtml(skeletonMarkup(pageSize));
      cardsGrid.classList.remove("is-hidden");
    } else {
      skeletonMode = "append";
      cardsGrid.insertAdjacentHTML(
        "beforeend",
        trustedHtml(skeletonMarkup(Math.min(3, pageSize))),
      );
    }
    skeletonActive = true;
    renderFeedBody();
  };

  const animateGrid = () => {
    if (
      !cardsGrid ||
      reducedMotionMedia?.matches === true ||
      typeof cardsGrid.animate !== "function"
    ) {
      return;
    }
    cardsGrid.animate(
      [
        { opacity: 0.4, transform: "translateY(3px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 180, easing: "ease-out" },
    );
  };

  const runGridUpdate = (update) => {
    if (
      cardsGrid &&
      reducedMotionMedia?.matches !== true &&
      typeof document.startViewTransition === "function"
    ) {
      try {
        document.startViewTransition(update);
        return;
      } catch {
        // Use the Web Animations fallback below.
      }
    }
    update();
    animateGrid();
  };

  const animateAppendedCards = (count) => {
    if (
      !cardsGrid ||
      count <= 0 ||
      reducedMotionMedia?.matches === true
    ) {
      return;
    }
    const cards = Array.from(
      cardsGrid.querySelectorAll(".item-card:not([data-skeleton])"),
    ).slice(-count);
    cards.forEach((card, index) => {
      if (typeof card.animate !== "function") return;
      card.animate(
        [
          { opacity: 0, transform: "translateY(4px)" },
          { opacity: 1, transform: "none" },
        ],
        {
          duration: 200,
          delay: Math.min(index, 5) * 20,
          easing: "ease-out",
          fill: "backwards",
        },
      );
    });
  };

  const renderFeedBody = () => {
    if (cardsGrid) {
      const showCards = loadedCount > 0 || skeletonActive;
      cardsGrid.classList.toggle("is-hidden", !showCards);
      cardsGrid.classList.toggle(
        "is-loading",
        feedLoading &&
          feedLoadingMode !== "append" &&
          showCards &&
          !skeletonActive,
      );
      cardsGrid.setAttribute("aria-busy", String(feedLoading));
    }
    if (emptyState) {
      emptyState.textContent = emptyMessageForState({
        source: activeFilter,
        query: activeQuery,
      });
      emptyState.classList.toggle(
        "is-hidden",
        feedLoading || loadedCount > 0 || skeletonActive,
      );
    }
    renderViewMore();
  };

  const setFeedLoading = (active, { mode = "replace", message = "" } = {}) => {
    if (active) {
      clearSkeletons({ restore: true });
      feedLoading = true;
      feedLoadingMode = mode;
      if (feedStatus) {
        feedStatus.textContent = message || "Loading feed…";
      }
      const delay = mode === "append" || loadedCount > 0 ? 150 : 0;
      skeletonTimer = window.setTimeout(() => {
        skeletonTimer = null;
        if (!feedLoading || feedLoadingMode !== mode) return;
        showSkeletons(mode);
      }, delay);
    } else {
      feedLoading = false;
      feedLoadingMode = "";
      clearSkeletonTimer();
      if (feedStatus) {
        feedStatus.textContent = "";
      }
    }
    renderFeedBody();
  };

  const renderSearch = () => {
    const sidebarLayout = layoutUsesSidebar();
    const isVisible = searchOpen || Boolean(activeQuery);
    if (searchForm) {
      searchForm.classList.toggle("is-open", isVisible);
      searchForm.setAttribute("aria-hidden", String(!isVisible));
    }
    if (searchInput) {
      searchInput.disabled = !isVisible;
      if (isVisible) {
        searchInput.removeAttribute("tabindex");
      } else {
        searchInput.setAttribute("tabindex", "-1");
      }
    }
    if (searchToggle) {
      searchToggle.classList.toggle("is-active", isVisible);
      searchToggle.setAttribute("aria-expanded", String(isVisible));
      const toggleLabel = isVisible ? "Close search" : "Search feed";
      searchToggle.setAttribute("aria-label", toggleLabel);
      searchToggle.setAttribute("title", toggleLabel);
    }
    if (sidebarSearchButton) {
      sidebarSearchButton.setAttribute("aria-expanded", String(isVisible));
    }
    if (searchSourceInput) {
      searchSourceInput.value =
        activeFilter === "all" || activeFilter === "saved"
          ? ""
          : activeFilter;
    }
    if (controlsRow) {
      controlsRow.classList.toggle(
        "is-search-active",
        isVisible && !sidebarLayout,
      );
    }
  };

  // Crossing the sidebar breakpoint (window resize or tablet rotation)
  // changes whether the search box is permanently open; re-sync it.
  sidebarLayoutMedia?.addEventListener?.("change", () => {
    if (uiLayout !== "sidebar") return;
    renderSearch();
    updateFilterOverflow();
    syncSidebarHeaderTools();
    if (layoutUsesSidebar()) {
      if (sidebarActionsOpen()) positionSidebarActionsPointer();
    } else {
      setSidebarActionsOpen(false);
    }
  });

  const updateURL = () => {
    const url = new URL(window.location.href);
    if (activeFilter === "saved") {
      url.searchParams.set("view", "saved");
      url.searchParams.delete("source");
    } else {
      url.searchParams.delete("view");
      if (activeFilter === "all") {
        url.searchParams.delete("source");
      } else {
        url.searchParams.set("source", activeFilter);
      }
    }
    if (activeQuery) {
      url.searchParams.set("q", activeQuery);
    } else {
      url.searchParams.delete("q");
    }
    history.replaceState({}, "", `${url.pathname}${url.search}`);
  };

  let toastTimer = null;
  // The toast is a manual popover so it renders in the top layer. A modal
  // <dialog> paints its backdrop above ordinary page content and clips fixed
  // children, so a plain toast shown while Settings is open was invisible
  // behind the backdrop. Browsers without the Popover API keep the old
  // behavior and simply lose that edge case.
  const isToastOpen = () => {
    try {
      return toast?.matches(":popover-open") === true;
    } catch {
      return false;
    }
  };
  const showToastLayer = () => {
    if (!toast || typeof toast.showPopover !== "function") return;
    if (isToastOpen()) return;
    try {
      toast.showPopover();
    } catch {
      // Unsupported or already showing; the plain toast still works.
    }
  };
  const hideToastLayer = () => {
    if (!toast || typeof toast.hidePopover !== "function") return;
    if (!isToastOpen()) return;
    try {
      toast.hidePopover();
    } catch {
      // Ignore; the next show re-tries.
    }
  };
  const hideToast = ({ onlyKind } = {}) => {
    if (!toast) return;
    if (onlyKind && activeToastKind !== onlyKind) {
      return;
    }
    if (toastTimer) {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
    toast.classList.remove(
      "is-visible",
      "is-error",
      "is-loading",
      "is-offline",
      "is-action",
    );
    toast.textContent = "";
    activeToastKind = "";
    hideToastLayer();
  };

  const showToast = (
    message,
    kind = "success",
    { persistent = false, actionLabel = "", onAction = null } = {},
  ) => {
    if (!toast) return;
    if (toastTimer) {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
    // Open first so the live region is in the accessibility tree when its
    // text changes.
    showToastLayer();
    toast.textContent = message;
    const hasAction =
      typeof onAction === "function" && actionLabel.trim() !== "";
    if (hasAction) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "toast-action";
      button.textContent = actionLabel;
      button.addEventListener("click", () => {
        hideToast();
        onAction();
      });
      toast.append(button);
    }
    toast.classList.toggle("is-error", kind === "error");
    toast.classList.toggle("is-loading", kind === "loading");
    toast.classList.toggle("is-offline", kind === "offline");
    toast.classList.toggle("is-action", hasAction);
    // Reading layout between opening the popover and the class flip keeps the
    // fade-in transition instead of jumping straight to the end state.
    void toast.offsetWidth;
    toast.classList.add("is-visible");
    activeToastKind = kind;
    if (persistent || hasAction) {
      return;
    }
    toastTimer = window.setTimeout(() => {
      hideToast();
    }, 2200);
  };

  async function copyText(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fall through to the legacy clipboard path.
    }
    let textarea = null;
    try {
      textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      textarea?.remove();
    }
  }

  async function shareArticle({ title, url }) {
    const target = normalizeVisitedHref(url);
    if (!target) return;
    const shareData = { url: target };
    const normalizedTitle = typeof title === "string" ? title.trim() : "";
    if (normalizedTitle) shareData.title = normalizedTitle;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share(shareData);
        return;
      } catch (error) {
        if (error?.name === "AbortError") return;
      }
    }
    const copied = await copyText(target);
    if (copied) {
      showToast("Link copied");
    } else {
      showToast("Couldn't share this article", "error");
    }
  }

  function isHttpUrl(rawUrl) {
    try {
      const parsed = new URL(rawUrl, window.location.origin);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }

  const setPreviewStatus = (
    message,
    { hidden = false, visuallyHidden = false } = {},
  ) => {
    if (!previewStatus) return;
    previewStatus.textContent = hidden ? "" : message;
    previewStatus.classList.toggle("is-hidden", hidden);
    previewStatus.classList.toggle("sr-only", visuallyHidden);
  };

  const setPreviewTitle = (nextTitle) => {
    if (!previewTitle) return;
    const next = nextTitle || "Article preview";
    if (previewTitle.textContent === next) return;
    previewTitle.textContent = next;
    if (
      reducedMotionMedia?.matches === true ||
      typeof previewTitle.animate !== "function"
    ) {
      return;
    }
    previewTitle.animate([{ opacity: 0.45 }, { opacity: 1 }], {
      duration: 180,
      easing: "ease-out",
    });
  };

  // The provisional card title is hidden only once the delayed skeleton
  // appears, so a fast response still swaps straight to the fetched title.
  const setPreviewTitleLoading = (loading) => {
    previewTitle?.classList.toggle("is-preview-loading", loading);
  };

  const animatePreviewContent = () => {
    if (!previewContent || reducedMotionMedia?.matches === true) return;
    if (typeof previewContent.animate !== "function") return;
    previewContent.animate(
      [
        { opacity: 0.35, transform: "translateY(3px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 200, easing: "ease-out" },
    );
  };

  const showPreviewSkeleton = (requestId) => {
    if (requestId !== previewRequestSequence || !previewContent) return;
    setPreviewTitleLoading(true);
    previewContent.innerHTML = trustedHtml(previewSkeletonMarkup);
  };

  const setSourceIcon = (image, source) => {
    if (!image) return;
    const iconPath = sourceIconPaths[source] || "";
    image.src = iconPath;
    image.classList.toggle("is-hidden", iconPath === "");
    for (const key of availableSourceKeys()) {
      image.classList.toggle(`source-icon-image--${key}`, key === source);
    }
  };

  const setPreviewSource = (source, host) => {
    const label = sourceLabels[source] || source || "";
    if (previewSourceLabel) {
      previewSourceLabel.textContent = host ? `${label} · ${host}` : label;
    }
    setSourceIcon(previewSourceIcon, source);
  };

  const setActionLink = (link, rawUrl) => {
    if (!link) return;
    const target =
      typeof rawUrl === "string" && isHttpUrl(rawUrl)
        ? normalizeVisitedHref(rawUrl)
        : "";
    link.href = target || "#";
    link.classList.toggle("is-hidden", target === "");
    if (target === "") {
      link.setAttribute("aria-hidden", "true");
      link.setAttribute("tabindex", "-1");
    } else {
      link.removeAttribute("aria-hidden");
      link.removeAttribute("tabindex");
    }
  };

  const setPreviewCommentsLink = (rawUrl) => {
    setActionLink(previewMenuCommentsLink, rawUrl);
  };

  const updatePreviewActionsHeader = () => {
    const source = currentPreviewItem?.source || "";
    if (previewActionsTitle) {
      previewActionsTitle.textContent =
        currentPreviewItem?.title || "Article actions";
    }
    if (previewActionsSourceLabel) {
      const host = (currentPreviewItem?.host || "").trim();
      previewActionsSourceLabel.textContent =
        host || sourceLabels[source] || "";
    }
    setSourceIcon(previewActionsSourceIcon, source);
  };

  const openPreviewActionsDialog = () => {
    if (!previewActionsDialog || previewActionsDialog.open) return;
    updatePreviewActionsHeader();
    const url = currentPreviewItem?.url || "";
    const saved = url !== "" && isBookmarked(url);
    const offline = saved && isArchivedOffline(url);
    if (previewMenuDownloadButton) {
      previewMenuDownloadButton.classList.toggle(
        "is-hidden",
        !articlePreviewEnabled || !bookmarksEnabled || !saved || offline,
      );
    }
    if (typeof previewActionsDialog.showModal === "function") {
      previewActionsDialog.showModal();
    } else {
      previewActionsDialog.setAttribute("open", "open");
    }
    syncDialogOpenState(true);
    previewOverflowButton?.setAttribute("aria-expanded", "true");
  };

  const closePreviewActionsDialog = ({ restoreFocus = false } = {}) => {
    if (!previewActionsDialog) return;
    if (
      previewActionsDialog.open &&
      typeof previewActionsDialog.close === "function"
    ) {
      previewActionsDialog.close();
    } else {
      previewActionsDialog.removeAttribute("open");
    }
    syncDialogOpenState(false);
    previewOverflowButton?.setAttribute("aria-expanded", "false");
    if (restoreFocus) previewOverflowButton?.focus();
  };

  const updateCardActionsHeader = (data) => {
    if (cardActionsTitle) {
      cardActionsTitle.textContent = data?.title || "Article actions";
    }
    if (cardActionsSourceLabel) {
      const host = (data?.host || "").trim();
      cardActionsSourceLabel.textContent =
        host || sourceLabels[data?.source || ""] || "";
    }
    setSourceIcon(cardActionsSourceIcon, data?.source || "");
  };

  const openCardActionsDialog = (card, trigger) => {
    if (!cardActionsDialog) return;
    const data = cardDataFromCard(card);
    if (!data) return;
    currentCardActionData = data;
    currentCardActionButton = trigger || null;
    updateCardActionsHeader(data);
    setActionLink(cardMenuCommentsLink, data.commentsUrl);
    if (cardMenuOpenLink) {
      cardMenuOpenLink.href = data.url || "#";
    }
    const saved = isBookmarked(data.url);
    const offline = saved && isArchivedOffline(data.url);
    if (cardMenuDownloadButton) {
      cardMenuDownloadButton.classList.toggle(
        "is-hidden",
        !articlePreviewEnabled || !bookmarksEnabled || !saved || offline,
      );
    }
    currentCardActionButton?.setAttribute("aria-expanded", "true");
    if (typeof cardActionsDialog.showModal === "function") {
      cardActionsDialog.showModal();
    } else {
      cardActionsDialog.setAttribute("open", "open");
    }
    syncDialogOpenState(true);
  };

  const closeCardActionsDialog = ({ restoreFocus = false } = {}) => {
    if (!cardActionsDialog) return;
    if (
      cardActionsDialog.open &&
      typeof cardActionsDialog.close === "function"
    ) {
      cardActionsDialog.close();
    } else {
      cardActionsDialog.removeAttribute("open");
    }
    syncDialogOpenState(false);
    currentCardActionButton?.setAttribute("aria-expanded", "false");
    if (restoreFocus) currentCardActionButton?.focus();
    currentCardActionButton = null;
    currentCardActionData = null;
  };

  // Preview block rendering (and the Mermaid/DOMPurify diagram path) lives in
  // a separate chunk, imported the first time a preview opens. The import
  // starts at open time so the chunk is usually ready before /api/preview
  // responds; a preview with no content never pays for it.
  let previewDiagrams = null;
  let previewDiagramsPromise = null;

  function loadPreviewDiagrams() {
    if (previewDiagrams) return Promise.resolve(previewDiagrams);
    if (previewDiagramsPromise) return previewDiagramsPromise;
    previewDiagramsPromise = import(
      trustedScriptUrl("/static/preview-diagrams.js?v=1")
    )
      .then((module) => {
        previewDiagrams = module.createPreviewDiagrams({
          previewContent,
          isHttpUrl,
          copyText,
          trustedScriptUrl,
          cspNonce,
          root,
          isMermaidEnabled: () => mermaidEnabled,
        });
        return previewDiagrams;
      })
      .catch((error) => {
        previewDiagramsPromise = null;
        throw error;
      });
    return previewDiagramsPromise;
  }

  function renderPreviewBlocks(blocks, target = previewContent) {
    return loadPreviewDiagrams().then((diagrams) => {
      diagrams.renderPreviewBlocks(blocks, target);
    });
  }

  // One-click AI summary. The server caches each article's summary in D1 for
  // seven days, so a repeat click returns without an AI call; the button
  // simply requests the rendered blocks and reuses the same block renderer
  // as the article body.
  let previewSummaryRequestId = 0;
  let previewSummaryAbortController = null;

  function setPreviewSummaryMessage(message) {
    if (!previewSummaryContent) return;
    previewSummaryContent.replaceChildren();
    if (!message) return;
    const paragraph = document.createElement("p");
    paragraph.className = "preview-summary-message";
    paragraph.textContent = message;
    previewSummaryContent.appendChild(paragraph);
  }

  function resetPreviewSummary() {
    previewSummaryRequestId += 1;
    previewSummaryAbortController?.abort();
    previewSummaryAbortController = null;
    previewSummary?.classList.add("is-hidden");
    previewSummaryContent?.replaceChildren();
    if (previewSummarizeButton) {
      previewSummarizeButton.disabled = false;
      previewSummarizeButton.classList.remove(
        "is-hidden",
        "is-loading",
        "is-retry",
      );
      previewSummarizeButton.setAttribute("aria-label", "Summarize article");
      previewSummarizeButton.setAttribute("title", "Summarize article");
    }
  }

  function setPreviewSummarizeButtonState(state) {
    if (!previewSummarizeButton) return;
    previewSummarizeButton.classList.toggle("is-loading", state === "loading");
    previewSummarizeButton.classList.toggle("is-retry", state === "retry");
    previewSummarizeButton.disabled = state === "loading";
    const label =
      state === "loading"
        ? "Summarizing…"
        : state === "retry"
          ? "Retry summary"
          : "Summarize article";
    previewSummarizeButton.setAttribute("aria-label", label);
    previewSummarizeButton.setAttribute("title", label);
  }

  async function summarizeCurrentPreview() {
    if (!currentPreviewItem || !previewSummarizeButton) return;
    const itemUrl = currentPreviewItem.url;
    const requestId = ++previewSummaryRequestId;
    previewSummaryAbortController?.abort();
    const controller = new AbortController();
    previewSummaryAbortController = controller;
    setPreviewSummarizeButtonState("loading");
    previewSummary?.classList.remove("is-hidden");
    setPreviewSummaryMessage("Summarizing…");

    try {
      const response = await fetch(
        `/api/summary?url=${encodeURIComponent(itemUrl)}`,
        {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        },
      );
      if (requestId !== previewSummaryRequestId) return;
      if (response.ok) {
        const payload = await response.json();
        const blocks = Array.isArray(payload?.blocks) ? payload.blocks : [];
        if (blocks.length === 0) throw new Error("summary has no blocks");
        await renderPreviewBlocks(blocks, previewSummaryContent);
        if (requestId !== previewSummaryRequestId) return;
        setPreviewSummarizeButtonState("idle");
        return;
      }
      if (response.status === 404 || response.status === 422) {
        // Not summarizeable (unknown, non-previewable, or no readable text):
        // hide the button for this article rather than offering a retry.
        previewSummaryRequestId += 1;
        previewSummary?.classList.add("is-hidden");
        previewSummaryContent?.replaceChildren();
        previewSummarizeButton.classList.add("is-hidden");
        previewSummarizeButton.disabled = false;
        return;
      }
      throw new Error(`summary failed: ${response.status}`);
    } catch (error) {
      if (
        error?.name === "AbortError" ||
        requestId !== previewSummaryRequestId
      ) {
        return;
      }
      setPreviewSummarizeButtonState("retry");
      setPreviewSummaryMessage(
        "Summary is temporarily unavailable. Try again.",
      );
    }
  }

  function rerenderMermaidDiagrams() {
    previewDiagrams?.rerenderMermaidDiagrams();
  }

  const mobilePreviewMedia = window.matchMedia("(max-width: 900px)");

  const setPreviewChromeHidden = (hidden) => {
    if (!previewPanel) return;
    const next = Boolean(hidden) && mobilePreviewMedia.matches;
    if (next === previewChromeHidden) return;
    previewChromeHidden = next;
    previewPanel.classList.toggle("is-preview-chrome-hidden", next);
    previewHeader?.toggleAttribute("inert", next);
    previewFooter?.toggleAttribute("inert", next);
  };

  const resetPreviewChrome = () => {
    previewLastScrollTop = previewScroll?.scrollTop ?? 0;
    previewScrollDirection = 0;
    previewScrollTravel = 0;
    setPreviewChromeHidden(false);
  };

  const syncPreviewChromeOnScroll = () => {
    if (!previewScroll || !mobilePreviewMedia.matches) {
      setPreviewChromeHidden(false);
      return;
    }
    const scrollTop = previewScroll.scrollTop;
    const delta = scrollTop - previewLastScrollTop;
    if (delta === 0) return;
    previewLastScrollTop = scrollTop;

    const direction = delta > 0 ? 1 : -1;
    if (direction !== previewScrollDirection) {
      previewScrollDirection = direction;
      previewScrollTravel = 0;
    }
    previewScrollTravel += Math.abs(delta);
    // Ignore finger jitter: require a deliberate directional movement before
    // the chrome slides, otherwise it can flicker in and out.
    if (previewScrollTravel < 12) return;
    previewScrollTravel = 0;

    if (scrollTop <= 8) {
      setPreviewChromeHidden(false);
      return;
    }

    const hideThreshold = (previewHeader?.offsetHeight ?? 64) + 24;
    if (direction > 0 && scrollTop > hideThreshold) {
      setPreviewChromeHidden(true);
    } else if (direction < 0) {
      setPreviewChromeHidden(false);
    }
  };

  previewScroll?.addEventListener(
    "scroll",
    () => {
      if (previewScrollFrame) return;
      previewScrollFrame = window.requestAnimationFrame(() => {
        previewScrollFrame = 0;
        syncPreviewChromeOnScroll();
      });
    },
    { passive: true },
  );

  mobilePreviewMedia.addEventListener?.("change", resetPreviewChrome);
  window.addEventListener("orientationchange", resetPreviewChrome);

  // Native scrollbars are hidden in CSS; these overlay thumbs appear only
  // while their scroller moves.
  const createOverlayScrollbar = (modifier) => {
    const element = document.createElement("div");
    element.className = `overlay-scrollbar ${modifier}`;
    element.setAttribute("aria-hidden", "true");
    return element;
  };

  const pageOverlayScrollbar = createOverlayScrollbar(
    "overlay-scrollbar--page",
  );
  const previewOverlayScrollbar = createOverlayScrollbar(
    "overlay-scrollbar--preview",
  );
  document.body.append(pageOverlayScrollbar);
  previewPanel?.append(previewOverlayScrollbar);

  const setOverlayThumb = (
    element,
    trackTop,
    trackHeight,
    scrollTop,
    scrollHeight,
    clientHeight,
  ) => {
    if (scrollHeight <= clientHeight + 1) {
      element.classList.remove("is-visible");
      return false;
    }
    const thumbHeight = Math.max(
      24,
      (clientHeight / scrollHeight) * trackHeight,
    );
    const maxScroll = scrollHeight - clientHeight;
    const offset =
      maxScroll > 0
        ? (scrollTop / maxScroll) * (trackHeight - thumbHeight)
        : 0;
    element.style.height = `${thumbHeight}px`;
    element.style.top = `${trackTop + offset}px`;
    return true;
  };

  const updatePageOverlayScrollbar = () => {
    const doc = document.documentElement;
    return setOverlayThumb(
      pageOverlayScrollbar,
      0,
      window.innerHeight,
      window.scrollY,
      doc.scrollHeight,
      window.innerHeight,
    );
  };

  const updatePreviewOverlayScrollbar = () => {
    if (!previewScroll || !previewPanel) return false;
    const scrollRect = previewScroll.getBoundingClientRect();
    const panelRect = previewPanel.getBoundingClientRect();
    const headerHeight = previewHeader?.offsetHeight ?? 0;
    const footerHeight = previewFooter?.offsetHeight ?? 0;
    return setOverlayThumb(
      previewOverlayScrollbar,
      scrollRect.top - panelRect.top + headerHeight,
      Math.max(24, scrollRect.height - headerHeight - footerHeight),
      previewScroll.scrollTop,
      previewScroll.scrollHeight,
      previewScroll.clientHeight,
    );
  };

  const bindOverlayScrollbar = (indicator, update, scrollTarget) => {
    let hideTimer = 0;
    scrollTarget.addEventListener(
      "scroll",
      () => {
        if (!update()) return;
        indicator.classList.add("is-visible");
        window.clearTimeout(hideTimer);
        hideTimer = window.setTimeout(() => {
          indicator.classList.remove("is-visible");
        }, 700);
      },
      { passive: true },
    );
  };

  bindOverlayScrollbar(
    pageOverlayScrollbar,
    updatePageOverlayScrollbar,
    window,
  );
  if (previewScroll) {
    bindOverlayScrollbar(
      previewOverlayScrollbar,
      updatePreviewOverlayScrollbar,
      previewScroll,
    );
  }

  window.addEventListener(
    "resize",
    () => {
      updatePageOverlayScrollbar();
      updatePreviewOverlayScrollbar();
    },
    { passive: true },
  );

  let previewLockedScrollY = 0;
  let previewBodyLocked = false;

  // iOS Safari hit-tests fixed overlays against the document scroll position.
  // Pinning the body removes the scrolling root while the full-screen preview
  // is open, so rotation and appended cards cannot leave stale tap targets.
  const lockPreviewScroll = (scrollY = window.scrollY) => {
    if (previewBodyLocked || !mobilePreviewMedia.matches) return;
    previewLockedScrollY = scrollY;
    previewBodyLocked = true;
    document.body.style.setProperty(
      "--preview-scroll-lock",
      `${-previewLockedScrollY}px`,
    );
  };

  // While the preview is open on wide screens the page still scrolls, so keep
  // the last position to restore if the viewport crosses back under 900px.
  // Ignore the scroll-to-zero that the pinned body produces on mobile.
  window.addEventListener(
    "scroll",
    () => {
      if (previewBodyLocked) return;
      if (
        previewPanel &&
        !previewPanel.classList.contains("is-hidden") &&
        mobilePreviewMedia.matches
      ) {
        return;
      }
      previewLockedScrollY = window.scrollY;
    },
    { passive: true },
  );

  const unlockPreviewScroll = () => {
    if (!previewBodyLocked) return;
    previewBodyLocked = false;
    document.body.style.removeProperty("--preview-scroll-lock");
    window.scrollTo(0, previewLockedScrollY);
  };

  // Toggle the fixed panel out of and back into layout so WebKit rebuilds its
  // hit-test geometry after rotation. The preview's own scroll is preserved.
  function refreshPreviewPanelLayer() {
    if (!previewPanel || previewPanel.classList.contains("is-hidden")) return;
    const scrollTop = previewScroll?.scrollTop ?? 0;
    const previousDisplay = previewPanel.style.display;
    previewPanel.style.display = "none";
    void previewPanel.offsetHeight;
    previewPanel.style.display = previousDisplay;
    if (previewScroll) previewScroll.scrollTop = scrollTop;
  }

  // Fullscreen preview: swipe in from the left screen edge and drag right to
  // dismiss it, iOS back-gesture style. The panel follows the finger over the
  // feed at its preserved scroll position; releasing past a distance or
  // velocity threshold closes it, otherwise it springs back. Touch handling
  // lives here rather than in CSS touch-action so wide tables keep horizontal
  // panning inside the preview.
  const previewSwipeEdgeWidth = 24;
  const previewSwipeSlop = 8;
  const previewSwipeCloseRatio = 0.3;
  const previewSwipeMinDistance = 96;
  const previewSwipeFlickVelocity = 0.5;
  let previewSwipeTouchId = null;
  let previewSwipeActive = false;
  let previewSwipeClosing = false;
  let previewSwipeStartX = 0;
  let previewSwipeStartY = 0;
  let previewSwipeOffset = 0;
  let previewSwipeSamples = [];
  let previewSwipeClickGuard = 0;
  let previewSwipeCleanupTimer = 0;
  let previewSwipeCloseToken = 0;

  function resetPreviewSwipeState() {
    previewSwipeCloseToken += 1;
    previewSwipeClosing = false;
    previewSwipeTouchId = null;
    previewSwipeActive = false;
    previewSwipeStartX = 0;
    previewSwipeStartY = 0;
    previewSwipeOffset = 0;
    previewSwipeSamples = [];
    window.clearTimeout(previewSwipeCleanupTimer);
    if (!previewPanel) return;
    previewPanel.classList.remove("is-preview-swiping");
    previewPanel.style.removeProperty("pointer-events");
    previewPanel.style.removeProperty("transition");
    previewPanel.style.removeProperty("transform");
  }

  const springBackPreviewSwipe = () => {
    if (!previewPanel) return;
    previewPanel.style.transition =
      "transform 260ms cubic-bezier(0.22, 1, 0.36, 1)";
    previewPanel.style.transform = "";
    window.clearTimeout(previewSwipeCleanupTimer);
    previewSwipeCleanupTimer = window.setTimeout(() => {
      previewPanel.classList.remove("is-preview-swiping");
      previewPanel.style.removeProperty("transition");
    }, 300);
  };

  const previewSwipeVelocity = () => {
    if (previewSwipeSamples.length < 2) return 0;
    const first = previewSwipeSamples[0];
    const last = previewSwipeSamples[previewSwipeSamples.length - 1];
    const elapsed = last.time - first.time;
    return elapsed > 0 ? (last.x - first.x) / elapsed : 0;
  };

  function startPreviewSwipe(event) {
    if (!previewPanel || previewSwipeClosing) return;
    if (!mobilePreviewMedia.matches) return;
    if (previewPanel.classList.contains("is-hidden")) return;
    if (previewActionsDialog?.open) return;
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    const left = previewPanel.getBoundingClientRect().left;
    if (touch.clientX - left > previewSwipeEdgeWidth) return;
    previewSwipeTouchId = touch.identifier;
    previewSwipeActive = false;
    previewSwipeStartX = touch.clientX;
    previewSwipeStartY = touch.clientY;
    previewSwipeOffset = 0;
    previewSwipeSamples = [{ x: touch.clientX, time: performance.now() }];
  }

  function finishPreviewSwipe(cancelled) {
    previewSwipeTouchId = null;
    const wasActive = previewSwipeActive;
    const offset = previewSwipeOffset;
    // Drop samples from before a pause so holding still before release does
    // not register as a flick.
    const releaseTime = performance.now();
    previewSwipeSamples = previewSwipeSamples.filter(
      (sample) => releaseTime - sample.time <= 100,
    );
    const velocity = previewSwipeVelocity();
    previewSwipeActive = false;
    previewSwipeOffset = 0;
    previewSwipeSamples = [];
    if (!wasActive) return;
    previewSwipeClickGuard = performance.now() + 350;

    const paneWidth = previewPanel.clientWidth || window.innerWidth;
    const threshold = Math.max(
      previewSwipeMinDistance,
      paneWidth * previewSwipeCloseRatio,
    );
    const shouldClose =
      !cancelled &&
      (offset >= threshold ||
        (offset > previewSwipeEdgeWidth &&
          velocity >= previewSwipeFlickVelocity));
    if (!shouldClose) {
      springBackPreviewSwipe();
      return;
    }

    previewSwipeClosing = true;
    const token = ++previewSwipeCloseToken;
    previewPanel.style.transition =
      "transform 240ms cubic-bezier(0.32, 0.72, 0, 1)";
    previewPanel.style.transform = "translate3d(100%, 0, 0)";
    previewPanel.style.pointerEvents = "none";
    window.setTimeout(() => {
      if (token !== previewSwipeCloseToken) return;
      closeArticlePreview();
    }, 240);
  }

  function movePreviewSwipe(event) {
    if (previewSwipeTouchId === null) return;
    if (event.touches.length !== 1) {
      finishPreviewSwipe(true);
      return;
    }
    const touch = event.touches[0];
    if (touch.identifier !== previewSwipeTouchId) return;
    const dx = touch.clientX - previewSwipeStartX;
    const dy = touch.clientY - previewSwipeStartY;

    if (!previewSwipeActive) {
      if (Math.abs(dx) < previewSwipeSlop && Math.abs(dy) < previewSwipeSlop) {
        return;
      }
      // Vertical intent belongs to the preview's own scrolling, and the
      // gesture only dismisses, so leftward drags are ignored as well.
      if (Math.abs(dy) >= Math.abs(dx) || dx <= 0) {
        previewSwipeTouchId = null;
        previewSwipeSamples = [];
        return;
      }
      previewSwipeActive = true;
      previewSwipeClickGuard = performance.now() + 350;
      previewPanel.classList.add("is-preview-swiping");
      previewPanel.style.transition = "none";
    }

    event.preventDefault();
    previewSwipeOffset = Math.max(0, dx);
    previewPanel.style.transform = `translate3d(${previewSwipeOffset}px, 0, 0)`;

    const now = performance.now();
    previewSwipeSamples.push({ x: touch.clientX, time: now });
    while (
      previewSwipeSamples.length > 1 &&
      now - previewSwipeSamples[0].time > 100
    ) {
      previewSwipeSamples.shift();
    }
  }

  function endPreviewSwipe(event) {
    if (previewSwipeTouchId === null) return;
    const ended = Array.from(event.changedTouches ?? []).some(
      (touch) => touch.identifier === previewSwipeTouchId,
    );
    if (!ended) return;
    finishPreviewSwipe(false);
  }

  // Suppress the synthetic click a drag can leave on an edge control.
  const guardPreviewSwipeClick = (event) => {
    if (!previewSwipeClickGuard || performance.now() > previewSwipeClickGuard) {
      return;
    }
    previewSwipeClickGuard = 0;
    event.preventDefault();
    event.stopPropagation();
  };

  if (previewPanel) {
    previewPanel.addEventListener("touchstart", startPreviewSwipe, {
      passive: true,
    });
    previewPanel.addEventListener("touchmove", movePreviewSwipe, {
      passive: false,
    });
    previewPanel.addEventListener("touchend", endPreviewSwipe, {
      passive: true,
    });
    previewPanel.addEventListener(
      "touchcancel",
      () => finishPreviewSwipe(true),
      { passive: true },
    );
    previewPanel.addEventListener("click", guardPreviewSwipeClick, true);
    mobilePreviewMedia.addEventListener?.("change", resetPreviewSwipeState);
    window.addEventListener("orientationchange", resetPreviewSwipeState);
  }

  // Related-reading strip: the endpoint returns stored items only, with
  // title/source/host. The list is built with DOM nodes rather than an HTML
  // string, so it doesn't need a Trusted Types sink at all; a missing or
  // empty payload simply leaves the strip hidden.
  const clearPreviewRelated = () => {
    previewRelatedList?.replaceChildren();
    previewRelated?.classList.add("is-hidden");
  };

  const renderPreviewRelated = (items) => {
    if (!previewRelated || !previewRelatedList) return;
    previewRelatedList.replaceChildren();
    for (const item of items) {
      if (!item || typeof item.url !== "string" || !isHttpUrl(item.url)) {
        continue;
      }
      const title = typeof item.title === "string" ? item.title.trim() : "";
      if (title === "") continue;
      const source = typeof item.source === "string" ? item.source : "";
      const host =
        typeof item.host === "string" && item.host.trim() !== ""
          ? item.host.trim()
          : hostLabel(item.url);
      const entry = document.createElement("li");
      entry.className = "preview-related-item";
      const link = document.createElement("a");
      link.className = "preview-related-link";
      link.href = item.url;
      link.target = "_blank";
      link.rel = "noreferrer";
      const iconPath = sourceIconPaths[source] || "";
      if (iconPath !== "") {
        const icon = document.createElement("img");
        icon.className = `source-icon-image source-icon-image--host source-icon-image--${source}`;
        icon.src = iconPath;
        icon.alt = "";
        icon.setAttribute("aria-hidden", "true");
        link.appendChild(icon);
      }
      const text = document.createElement("span");
      text.className = "preview-related-text";
      const titleElement = document.createElement("span");
      titleElement.className = "preview-related-item-title";
      titleElement.textContent = title;
      const hostElement = document.createElement("span");
      hostElement.className = "preview-related-item-host";
      hostElement.textContent = host;
      text.append(titleElement, hostElement);
      link.appendChild(text);
      link.addEventListener("click", (event) => {
        // Modified clicks keep the normal new-tab behavior; a plain click
        // continues the reading session inside the preview panel.
        if (
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        event.preventDefault();
        rememberVisitedLink(item.url);
        openArticlePreview({ url: item.url, title, source, host });
      });
      entry.appendChild(link);
      previewRelatedList.appendChild(entry);
    }
    previewRelated.classList.toggle(
      "is-hidden",
      previewRelatedList.childElementCount === 0,
    );
  };

  const loadPreviewRelated = (previewUrl) => {
    if (!previewRelated || !previewRelatedList) return;
    const requestId = previewRequestSequence;
    relatedAbortController?.abort();
    const controller = new AbortController();
    relatedAbortController = controller;
    clearPreviewRelated();
    fetch(`/api/related?url=${encodeURIComponent(previewUrl)}`, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        if (requestId !== previewRequestSequence) return;
        const items = Array.isArray(payload?.items) ? payload.items : [];
        renderPreviewRelated(items);
      })
      .catch(() => {
        // Related reading is an enhancement: a failure or an aborted
        // request just leaves the strip hidden.
      });
  };

  const resetPreviewPanel = () => {
    resetPreviewSwipeState();
    closePreviewActionsDialog();
    previewPanel?.classList.add("is-hidden");
    syncPreviewBackgroundInert();
    currentPreviewItem = null;
    pageBody?.classList.remove("is-preview-open");
    document.body.classList.remove("is-preview-open");
    root.classList.remove("is-preview-open");
    restoreSidebarAfterPreview();
    unlockPreviewScroll();
    setPreviewChromeHidden(false);
    previewLastScrollTop = 0;
    syncThemeColor();
    currentPreviewBlocks = [];
    currentPreviewPayload = null;
    previewDiagrams?.reset();
    previewContent?.replaceChildren();
    resetPreviewSummary();
    relatedAbortController?.abort();
    relatedAbortController = null;
    clearPreviewRelated();
    if (previewByline) {
      previewByline.textContent = "";
      previewByline.classList.add("is-hidden");
    }
    if (previewReadingMeta) {
      previewReadingMeta.textContent = "";
      previewReadingMeta.classList.add("is-hidden");
    }
    if (previewTitle) {
      previewTitle.textContent = "Article preview";
      previewTitle.classList.remove("is-preview-loading");
    }
    if (previewMenuOpenLink) {
      previewMenuOpenLink.href = "#";
    }
    setPreviewCommentsLink("");
    if (previewMeta) {
      previewMeta.textContent = "";
      previewMeta.classList.add("is-hidden");
    }
    setPreviewStatus("Select an article to preview it here.");
    applyBookmarkState();
    applyPreviewActiveCardState();
    updatePreviewNavigation();
  };

  const syncPreviewChromeHeights = () => {
    if (!previewPanel) return;
    for (const [property, element] of [
      ["--preview-header-height", previewHeader],
      ["--preview-footer-height", previewFooter],
    ]) {
      const height = element?.offsetHeight ?? 0;
      if (height <= 0) continue;
      const next = `${height}px`;
      if (previewPanel.style.getPropertyValue(property) !== next) {
        previewPanel.style.setProperty(property, next);
      }
    }
  };

  const closeArticlePreview = () => {
    const wasOpen =
      previewPanel && !previewPanel.classList.contains("is-hidden");
    const focusIsInPreview =
      wasOpen &&
      (previewPanel.contains(document.activeElement) ||
        document.activeElement === document.body);
    const cards = visibleCards();
    const fallbackCard =
      cards.length > 0
        ? cards[Math.min(activeCardIndex, cards.length - 1)]
        : null;
    const restoreTarget = focusIsInPreview
      ? previewReturnFocus?.isConnected
        ? previewReturnFocus
        : fallbackCard
      : null;
    previewRequestSequence += 1;
    previewAbortController?.abort();
    previewAbortController = null;
    resetPreviewPanel();
    previewReturnFocus = null;
    if (restoreTarget?.isConnected) {
      restoreTarget.focus({ preventScroll: true });
      restoreTarget.scrollIntoView({ block: "nearest" });
    }
  };

  // Cloudflare returns 503 when a Worker invocation exceeds the CPU limit;
  // the same preview usually succeeds on a second attempt. Do not retry 429:
  // the endpoint's Retry-After is 60 seconds.
  const previewRetryDelayMs = 500;
  const fetchPreviewWithRetry = (previewUrl, signal) => {
    const request = () =>
      fetch(`/api/preview?url=${encodeURIComponent(previewUrl)}&v=9`, {
        headers: { Accept: "application/json" },
        signal,
      });
    return request().then((response) => {
      if (response.status !== 503 || signal?.aborted) return response;
      void response.body?.cancel().catch(() => {});
      return new Promise((resolve) =>
        window.setTimeout(resolve, previewRetryDelayMs),
      ).then(() => {
        if (signal?.aborted) return response;
        return request();
      });
    });
  };

  // Saved articles open from their archived copy first: it survives the
  // weekly prune and the service worker caches it, so the read-later view
  // works with no connection. Anything not archived (or a live-only failure)
  // falls back to the normal preview path.
  const fetchPreviewPayloadWithArchive = async (previewUrl, signal) => {
    if (isBookmarked(previewUrl)) {
      try {
        const archived = await fetchSavedArchive(previewUrl, signal);
        if (archived.ok) {
          markArchivedOffline(previewUrl);
          return archived;
        }
        if (!browserOnline && archived.status !== 404) return archived;
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
    return fetchPreviewWithRetry(previewUrl, signal);
  };

  const openArticlePreview = (
    {
      url,
      title,
      source,
      host,
      brief,
      briefMeta,
      commentsUrl,
    },
    { trigger = null } = {},
  ) => {
    if (!url || !isHttpUrl(url) || !previewPanel) {
      return;
    }

    const wasHidden = previewPanel.classList.contains("is-hidden");
    if (trigger) {
      previewReturnFocus = trigger;
    }
    resetPreviewSwipeState();
    closePreviewActionsDialog();
    currentPreviewItem = {
      url: normalizeVisitedHref(url),
      title,
      source,
      host,
      brief,
      commentsUrl,
    };
    applyBookmarkState();
    applyPreviewActiveCardState();
    updatePreviewNavigation();
    if (previewMeta) {
      const metaText = typeof briefMeta === "string" ? briefMeta.trim() : "";
      previewMeta.textContent = metaText;
      previewMeta.classList.toggle("is-hidden", metaText === "");
    }

    previewRequestSequence += 1;
    const requestId = previewRequestSequence;
    previewAbortController?.abort();
    const controller = new AbortController();
    previewAbortController = controller;

    // Collapse before the panel's split width is computed so it opens straight
    // into the rail layout instead of animating from the expanded one.
    if (wasHidden) collapseSidebarForPreview();
    lockPreviewScroll();
    previewPanel.classList.remove("is-hidden");
    syncPreviewBackgroundInert();
    // The fullscreen preview covers the feed on small screens; move focus
    // into it so keyboard and screen-reader users are not left on hidden
    // content.
    if (wasHidden && mobilePreviewMedia.matches) {
      previewCloseButton?.focus({ preventScroll: true });
    }
    previewPanel.setAttribute("aria-busy", "true");
    pageBody?.classList.add("is-preview-open");
    document.body.classList.add("is-preview-open");
    root.classList.add("is-preview-open");
    syncThemeColor();
    setPreviewSource(source, host);
    syncPreviewChromeHeights();
    setPreviewCommentsLink(commentsUrl);
    setPreviewTitle(title);
    if (previewByline) {
      previewByline.textContent = "";
      previewByline.classList.add("is-hidden");
    }
    if (previewReadingMeta) {
      previewReadingMeta.textContent = "";
      previewReadingMeta.classList.add("is-hidden");
    }
    if (previewMenuOpenLink) {
      previewMenuOpenLink.href = url;
    }
    currentPreviewBlocks = [];
    currentPreviewPayload = null;
    previewDiagrams?.reset();
    previewContent?.replaceChildren();
    resetPreviewSummary();
    setPreviewStatus("Loading preview…", { visuallyHidden: true });
    previewScroll?.scrollTo({ top: 0 });
    resetPreviewChrome();
    showPreviewSkeleton(requestId);
    // Related reading loads independently of the article itself, so a
    // preview failure never hides an otherwise valid strip.
    loadPreviewRelated(url);

    fetchPreviewPayloadWithArchive(url, controller.signal)
      .then(async (response) => {
        if (requestId !== previewRequestSequence) return null;
        if (!response.ok) {
          const reason = await response
            .clone()
            .json()
            .then((payload) =>
              typeof payload?.reason === "string" ? payload.reason : "",
            )
            .catch(() => "");
          const error = new Error(`preview failed: ${response.status}`);
          error.previewReason = reason;
          throw error;
        }
        return response.json();
      })
      .then((payload) => {
        if (!payload || requestId !== previewRequestSequence) return;
        const blocks = Array.isArray(payload.blocks) ? payload.blocks : [];
        currentPreviewBlocks = blocks;
        currentPreviewPayload = { ...payload, blocks };
        const nextTitle =
          typeof payload.title === "string" && payload.title.trim() !== ""
            ? payload.title
            : title;
        setPreviewTitle(nextTitle);
        setPreviewTitleLoading(false);
        const bylineParts = [payload.byline, payload.site_name].filter(
          (value) => typeof value === "string" && value.trim() !== "",
        );
        if (previewByline) {
          previewByline.textContent = bylineParts.join(" · ");
          previewByline.classList.toggle(
            "is-hidden",
            bylineParts.length === 0,
          );
        }
        if (previewReadingMeta) {
          const readingParts = [];
          const publishedLabel = formatLocalizedBriefDate(
            payload.published_at,
            "published",
          );
          if (publishedLabel) readingParts.push(publishedLabel);
          if (
            typeof payload.reading_minutes === "number" &&
            payload.reading_minutes > 0
          ) {
            readingParts.push(`${payload.reading_minutes} min read`);
          }
          previewReadingMeta.textContent = readingParts.join(" · ");
          previewReadingMeta.classList.toggle(
            "is-hidden",
            readingParts.length === 0,
          );
        }
        renderPreviewBlocks(blocks)
          .then(() => {
            if (requestId !== previewRequestSequence) return;
            if (blocks.length > 0) animatePreviewContent();
            setPreviewStatus(
              "No readable text was found. Open the source to read the article.",
              { hidden: blocks.length > 0 },
            );
          })
          .catch(() => {
            if (requestId !== previewRequestSequence) return;
            setPreviewTitleLoading(false);
            setPreviewStatus(
              "Preview isn't available for this article. Open the source to read it.",
            );
          });
      })
      .catch((error) => {
        if (
          error?.name === "AbortError" ||
          requestId !== previewRequestSequence
        ) {
          return;
        }
        previewDiagrams?.reset();
        previewContent?.replaceChildren();
        previewByline?.classList.add("is-hidden");
        previewReadingMeta?.classList.add("is-hidden");
        setPreviewTitleLoading(false);
        const reason =
          typeof error?.previewReason === "string" ? error.previewReason : "";
        const message =
          reason === "blocked"
            ? "This source blocks article previews. Open the source to read the article."
            : reason === "rate_limited" ||
                reason === "upstream_error" ||
                reason === "timeout"
              ? "Preview is temporarily unavailable. Open the source to read the article."
              : reason === "unsupported_content_type"
                ? "This article format can't be previewed. Open the source to read the article."
                : reason === "too_large"
                  ? "This article is too large to preview. Open the source to read the article."
                  : "Preview isn't available for this article. Open the source to read it.";
        setPreviewStatus(message);
      })
      .finally(() => {
        if (requestId === previewRequestSequence) {
          previewPanel.setAttribute("aria-busy", "false");
        }
      });
  };

  if (previewCloseButton) {
    previewCloseButton.addEventListener("click", closeArticlePreview);
  }

  const toggleCurrentPreviewBookmark = () => {
    if (!currentPreviewItem) return;
    const item = currentPreviewItem;
    const wasSaved = isBookmarked(item.url);
    const saved = toggleBookmark(item);
    showToast(saved ? "Saved for later" : "Removed from saved");
    if (saved && !wasSaved) void archiveSavedArticle(item, { announce: true });
    if (!saved && wasSaved) void deleteArchivedArticle(item.url);
  };

  if (previewBookmarkButton) {
    previewBookmarkButton.addEventListener(
      "click",
      toggleCurrentPreviewBookmark,
    );
  }

  if (previewSummarizeButton) {
    previewSummarizeButton.addEventListener("click", () => {
      void summarizeCurrentPreview();
    });
  }

  if (previewMenuShareButton) {
    previewMenuShareButton.addEventListener("click", () => {
      const item = currentPreviewItem;
      closePreviewActionsDialog({ restoreFocus: true });
      if (item) shareArticle(item);
    });
  }

  if (previewMenuDownloadButton) {
    previewMenuDownloadButton.addEventListener("click", () => {
      const item = currentPreviewItem;
      closePreviewActionsDialog({ restoreFocus: true });
      if (item) void downloadArticleForOffline(item);
    });
  }

  if (previewOverflowButton) {
    previewOverflowButton.addEventListener("click", () => {
      openPreviewActionsDialog();
    });
  }

  previewOfflineBadge?.addEventListener("click", () => {
    toggleActionTooltip(previewOfflineBadge);
  });

  document.addEventListener("pointerdown", (event) => {
    if (!actionTooltip || actionTooltip.classList.contains("is-hidden")) return;
    if (
      event.target instanceof Element &&
      event.target.closest("[data-offline-badge]")
    ) {
      return;
    }
    hideActionTooltip();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hideActionTooltip();
  });
  window.addEventListener("resize", hideActionTooltip);
  window.addEventListener("scroll", hideActionTooltip, {
    passive: true,
    capture: true,
  });

  previewActionsCloseButton?.addEventListener("click", () => {
    closePreviewActionsDialog({ restoreFocus: true });
  });

  previewMenuCommentsLink?.addEventListener("click", () => {
    closePreviewActionsDialog();
  });
  previewMenuOpenLink?.addEventListener("click", () => {
    closePreviewActionsDialog();
  });

  previewActionsDialog?.addEventListener("click", (event) => {
    if (event.target === previewActionsDialog) {
      closePreviewActionsDialog({ restoreFocus: true });
    }
  });
  previewActionsDialog?.addEventListener("cancel", (event) => {
    event.preventDefault();
    closePreviewActionsDialog({ restoreFocus: true });
  });
  previewActionsDialog?.addEventListener("close", () => {
    previewOverflowButton?.setAttribute("aria-expanded", "false");
    syncDialogOpenState(false);
  });

  cardActionsCloseButton?.addEventListener("click", () => {
    closeCardActionsDialog({ restoreFocus: true });
  });

  cardMenuShareButton?.addEventListener("click", () => {
    const data = currentCardActionData;
    closeCardActionsDialog({ restoreFocus: true });
    if (data) shareArticle(data);
  });

  cardMenuCommentsLink?.addEventListener("click", () => {
    closeCardActionsDialog();
  });
  cardMenuOpenLink?.addEventListener("click", () => {
    closeCardActionsDialog();
  });

  cardMenuDownloadButton?.addEventListener("click", () => {
    const data = currentCardActionData;
    closeCardActionsDialog({ restoreFocus: true });
    if (data) void downloadArticleForOffline(data);
  });

  cardActionsDialog?.addEventListener("click", (event) => {
    if (event.target === cardActionsDialog) {
      closeCardActionsDialog({ restoreFocus: true });
    }
  });
  cardActionsDialog?.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeCardActionsDialog({ restoreFocus: true });
  });
  cardActionsDialog?.addEventListener("close", () => {
    currentCardActionButton?.setAttribute("aria-expanded", "false");
    syncDialogOpenState(false);
  });

  const desktopPreviewMedia = window.matchMedia("(min-width: 901px)");
  desktopPreviewMedia.addEventListener?.("change", (event) => {
    if (event.matches) closePreviewActionsDialog();
  });

  const fullscreenPreviewMedia = window.matchMedia("(max-width: 900px)");

  // On small screens the preview is a full-viewport overlay, so the page
  // behind it must not take focus (WCAG 2.4.11 Focus Not Obscured).
  const syncPreviewBackgroundInert = () => {
    if (!previewPanel) return;
    const active =
      !previewPanel.classList.contains("is-hidden") &&
      mobilePreviewMedia.matches;
    pageHeader?.toggleAttribute("inert", active);
    feedColumn?.toggleAttribute("inert", active);
  };

  mobilePreviewMedia.addEventListener?.("change", syncPreviewBackgroundInert);

  // Fullscreen preview keeps the bookmark, overflow, and close controls in the
  // footer next to Prev/Next; the aside layout keeps them in the header.
  const syncPreviewActionPlacement = () => {
    if (
      !previewActionsContainer ||
      !previewFooter ||
      !previewOverflowButton ||
      !previewCloseButton
    ) {
      return;
    }
    const target = fullscreenPreviewMedia.matches
      ? previewFooter
      : previewActionsContainer;
    const actionButtons = [
      previewOfflineBadge,
      previewBookmarkButton,
      previewOverflowButton,
      previewCloseButton,
    ].filter(Boolean);
    if (actionButtons.some((button) => button.parentElement !== target)) {
      hideActionTooltip();
      for (const button of actionButtons) {
        target.append(button);
      }
      // Reading offsetHeight here forces a synchronous layout. At startup the
      // preview panel is hidden, so there is nothing to measure yet - opening
      // the panel (or the ResizeObserver) syncs the heights then.
      if (previewPanel && !previewPanel.classList.contains("is-hidden")) {
        syncPreviewChromeHeights();
        if (!previewActionsDialog?.open) refreshPreviewPanelLayer();
      }
    }
  };

  syncPreviewActionPlacement();
  fullscreenPreviewMedia.addEventListener?.("change", syncPreviewActionPlacement);

  if ((previewHeader || previewFooter) && "ResizeObserver" in window) {
    const observer = new ResizeObserver(syncPreviewChromeHeights);
    if (previewHeader) observer.observe(previewHeader);
    if (previewFooter) observer.observe(previewFooter);
  } else {
    window.addEventListener("resize", syncPreviewChromeHeights);
    window.addEventListener("orientationchange", syncPreviewChromeHeights);
  }

  const syncPreviewScrollLock = () => {
    if (!previewPanel || previewPanel.classList.contains("is-hidden")) return;
    syncThemeColor();
    if (mobilePreviewMedia.matches) {
      // The media query can change before this fires, so the document may
      // already have been reset to the top. Use the tracked position instead.
      lockPreviewScroll(previewLockedScrollY);
    } else {
      unlockPreviewScroll();
    }
  };
  mobilePreviewMedia.addEventListener?.("change", syncPreviewScrollLock);

  window.addEventListener("orientationchange", () => {
    if (!previewPanel || previewPanel.classList.contains("is-hidden")) return;
    closePreviewActionsDialog();
    if (previewBodyLocked) {
      const lockedTop = `${-previewLockedScrollY}px`;
      const reapplyLock = () => {
        if (!previewBodyLocked) return;
        document.body.style.setProperty("--preview-scroll-lock", lockedTop);
      };
      // Re-apply the lock once iOS has applied the new viewport metrics so the
      // fixed panel's tap targets are rebuilt against the rotated geometry.
      document.body.style.removeProperty("--preview-scroll-lock");
      requestAnimationFrame(reapplyLock);
      window.setTimeout(reapplyLock, 250);
    }
    // WebKit can keep the pre-rotation hit-test regions for fixed elements;
    // rebuild the panel once early and once after the viewport settles.
    window.setTimeout(refreshPreviewPanelLayer, 100);
    window.setTimeout(refreshPreviewPanelLayer, 400);
  });

  if (previewPrevButton) {
    previewPrevButton.addEventListener("click", () => navigatePreview(-1));
  }

  if (previewNextButton) {
    previewNextButton.addEventListener("click", () => navigatePreview(1));
  }

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (previewActionsDialog?.open) return;
    if (previewPanel && !previewPanel.classList.contains("is-hidden")) {
      closeArticlePreview();
    }
  });

  // The iOS status bar/toolbar tint comes from theme-color. Match the preview
  // panel surface while it covers the viewport so the top strip doesn't show
  // the page background behind the panel.
  function syncThemeColor() {
    const previewCoversViewport =
      previewPanel &&
      !previewPanel.classList.contains("is-hidden") &&
      mobilePreviewMedia.matches;
    const styles = getComputedStyle(root);
    const color = (
      previewCoversViewport
        ? styles.getPropertyValue("--surface")
        : styles.getPropertyValue("--bg")
    ).trim();
    if (!color) return;
    document.querySelectorAll('meta[name="theme-color"]').forEach((node) => {
      node.setAttribute("content", color);
    });
  }

  const applyTheme = (preference, { persist = true } = {}) => {
    themePreference = normalizeThemePreference(preference);
    root.dataset.theme = resolveTheme(themePreference);
    if (persist) {
      localStorage.setItem(themeStorageKey, themePreference);
      markPreferencesChanged();
    }
    syncThemeOptions();
    syncThemeColor();
    rerenderMermaidDiagrams();
  };

  window
    .matchMedia?.("(prefers-color-scheme: light)")
    ?.addEventListener?.("change", () => {
      if (themePreference === "system") {
        applyTheme("system", { persist: false });
      }
    });

  const setRefreshButtonLoading = (active) => {
    if (!refreshButton) return;
    refreshButton.disabled = active;
    refreshButton.classList.toggle("is-loading", active);
    refreshButton.setAttribute(
      "aria-label",
      active ? "Refreshing feed" : "Refresh feed",
    );
    refreshButton.setAttribute(
      "title",
      active ? "Refreshing feed" : "Refresh feed",
    );
  };

  const dismissBootVeil = () => {
    if (!bootVeil) return;
    const remove = () => bootVeil.remove();
    const reveal = () => {
      bootVeil.classList.add("is-ready");
      if (reducedMotionMedia?.matches === true) {
        remove();
        return;
      }
      bootVeil.addEventListener("transitionend", remove, { once: true });
      window.setTimeout(remove, 600);
    };
    // Let the first content frame paint behind the veil before fading it.
    requestAnimationFrame(() => requestAnimationFrame(reveal));
  };

  const renderSavedFeed = ({ query = "" } = {}) => {
    const archiveMatches =
      savedArchiveQuery === query ? savedArchiveMatches : null;
    const saved = bookmarks
      .filter(
        (bookmark) =>
          savedMatchesQuery(bookmark, query) ||
          (archiveMatches !== null && archiveMatches.has(bookmark.url)),
      )
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    loadedCount = saved.length;
    hasNext = false;
    offlineViewUnavailable = false;
    personalizedActive = false;
    renderPersonalizedIndicator();
    if (cardsGrid) {
      const html = saved
        .map((bookmark, i) =>
          cardTemplate({
            source: bookmark.source,
            index: i + 1,
            title: bookmark.title,
            url: bookmark.url,
            comments_url: bookmark.commentsUrl || "",
            brief: bookmark.brief || undefined,
            host: bookmark.host,
          }),
        )
        .join("");
      runGridUpdate(() => {
        cardsGrid.innerHTML = trustedHtml(html); // HTML is built from escaped stored fields.
        localizeBriefDates(cardsGrid);
        applyVisitedLinkState();
        applyBookmarkState();
        applyPreviewActiveCardState();
        updatePreviewNavigation();
      });
      cardsGrid.dataset.hasNext = "false";
      cardsGrid.dataset.currentSource = "saved";
    } else {
      applyVisitedLinkState();
      applyBookmarkState();
      applyPreviewActiveCardState();
      updatePreviewNavigation();
    }
    renderFeedBody();
    if (query.trim() !== "" && savedArchiveQuery !== query) {
      void refreshSavedArchiveSearch(query);
    }
  };

  const fetchItems = async ({
    source,
    query,
    offset,
    append,
    loadingMessage,
  }) => {
    syncConnectivityState();
    if (source === "saved") {
      requestSequence += 1;
      renderSavedFeed({ query });
      setFeedLoading(false);
      return;
    }
    const personalize = activeSort !== "momentum" && shouldShowPersonalized();
    const requestId = ++requestSequence;
    setFeedLoading(true, {
      mode: append ? "append" : "replace",
      message:
        loadingMessage ||
        (append
          ? "Loading more items…"
          : personalize
            ? "Personalizing feed…"
            : "Loading feed…"),
    });

    let applied = false;
    try {
      let response;
      if (personalize) {
        const body = { interests, limit: pageSize, offset };
        if (shouldRestrictAllSources()) {
          body.sources = selectedSources;
        }
        response = await fetch("/api/personalize", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(body),
        });
      } else {
        const url = new URL("/api/items", window.location.origin);
        url.searchParams.set("limit", String(pageSize));
        url.searchParams.set("offset", String(offset));
        if (source && source !== "all") {
          url.searchParams.set("source", source);
        } else if (shouldRestrictAllSources()) {
          url.searchParams.set("sources", selectedSources.join(","));
        }
        if (query) {
          url.searchParams.set("q", query);
          url.searchParams.set("mode", "hybrid");
        }
        if (activeSort === "momentum") {
          url.searchParams.set("sort", "momentum");
        }
        response = await fetch(url.toString(), {
          headers: { Accept: "application/json" },
        });
      }
      if (!response.ok) {
        throw new Error(`fetch failed: ${response.status}`);
      }
      const payload = await response.json();
      if (requestId !== requestSequence) {
        return;
      }

      const offlineCacheMiss = Boolean(payload.offline && payload.cache_miss);
      const items = payload.items || [];
      if (append && offlineCacheMiss) {
        return;
      }

      clearSkeletons();
      offlineViewUnavailable = !append && offlineCacheMiss;
      hasNext = Boolean(payload.has_next);
      loadedCount = append ? loadedCount + items.length : items.length;
      if (cardsGrid) {
        cardsGrid.dataset.hasNext = hasNext ? "true" : "false";
        cardsGrid.dataset.currentSource = source || "all";
      }

      const html = items.map((item) => cardTemplate(item)).join("");
      if (cardsGrid) {
        if (append) {
          if (html) {
            cardsGrid.insertAdjacentHTML("beforeend", trustedHtml(html)); // HTML is built from escaped API fields plus fixed local icon paths.
            localizeBriefDates(cardsGrid);
            animateAppendedCards(items.length);
          }
          applyVisitedLinkState();
          applyBookmarkState();
          applyPreviewActiveCardState();
          updatePreviewNavigation();
        } else {
          runGridUpdate(() => {
            if (requestId !== requestSequence) return;
            cardsGrid.innerHTML = trustedHtml(html); // HTML is built from escaped API fields plus fixed local icon paths.
            localizeBriefDates(cardsGrid);
            applyVisitedLinkState();
            applyBookmarkState();
            applyPreviewActiveCardState();
            updatePreviewNavigation();
          });
        }
      }
      applied = true;

      if (personalize) {
        personalizedActive = payload.personalization !== "none";
        if (!append && payload.personalization === "none") {
          showToast("Personalization unavailable, showing latest", "error");
        }
      } else {
        personalizedActive = false;
      }
      renderPersonalizedIndicator();
      renderFeedBody();
    } finally {
      if (requestId === requestSequence) {
        if (!applied) {
          clearSkeletons({ restore: true });
        }
        setFeedLoading(false);
      }
    }
  };

  const cancelPendingSearch = () => {
    if (searchTimer) {
      window.clearTimeout(searchTimer);
      searchTimer = null;
    }
  };

  const currentSearchInputValue = () => (searchInput?.value || "").trim();

  const focusSearchInput = () => {
    if (!searchInput) return;
    void searchForm?.offsetWidth;
    searchInput.focus({ preventScroll: true });
    const valueLength = searchInput.value.length;
    if (typeof searchInput.setSelectionRange === "function") {
      searchInput.setSelectionRange(valueLength, valueLength);
    }
  };

  const applySearch = async (
    nextQuery,
    { collapseWhenEmpty = false, loadingMessage } = {},
  ) => {
    cancelPendingSearch();
    activeCardIndex = 0;
    activeQuery = nextQuery;
    searchOpen = Boolean(nextQuery) || (searchOpen && !collapseWhenEmpty);
    renderSearch();
    updateURL();
    await fetchItems({
      source: activeFilter,
      query: activeQuery,
      offset: 0,
      append: false,
      loadingMessage:
        loadingMessage || (nextQuery ? "Searching feed…" : "Loading feed…"),
    });
  };

  const scheduleSearch = () => {
    searchOpen = true;
    renderSearch();
    cancelPendingSearch();
    searchTimer = window.setTimeout(async () => {
      const nextQuery = currentSearchInputValue();
      if (nextQuery.length < 2) {
        // Clearing or shortening a query below the search threshold returns
        // to the unfiltered feed instead of leaving stale results on screen.
        if (!activeQuery) return;
        try {
          await applySearch("", { loadingMessage: "Loading feed…" });
        } catch (error) {
          showToast("Failed to clear search", "error");
        }
        return;
      }
      try {
        await applySearch(nextQuery, {
          loadingMessage: "Searching feed…",
        });
      } catch (error) {
        showToast("Failed to search feed", "error");
      }
    }, searchDebounceMs);
  };

  const clearSearch = async ({ collapseWhenEmpty = false } = {}) => {
    cancelPendingSearch();
    ignoreNextEmptySearchInput = true;
    if (searchInput) {
      searchInput.value = "";
    }
    if (!activeQuery) {
      searchOpen = !collapseWhenEmpty;
      renderSearch();
      return;
    }
    await applySearch("", {
      collapseWhenEmpty,
      loadingMessage: "Loading feed…",
    });
  };

  async function refetchCurrentView({
    loadingMessage = "Loading feed…",
  } = {}) {
    ensureActiveFilterIsVisible();
    renderFilters();
    renderSearch();
    updateURL();
    await fetchItems({
      source: activeFilter,
      query: activeQuery,
      offset: 0,
      append: false,
      loadingMessage,
    });
  }

  async function refetchCurrentViewAfterReconnect() {
    syncConnectivityState();
    if (
      !cardsGrid ||
      !browserOnline ||
      refreshInFlight ||
      reconnectRefetchInFlight
    ) {
      return false;
    }
    reconnectRefetchInFlight = true;
    try {
      await refetchCurrentView();
      return true;
    } catch (error) {
      return false;
    } finally {
      reconnectRefetchInFlight = false;
    }
  }

  async function refreshFeedList() {
    syncConnectivityState();
    if (!browserOnline || refreshInFlight) {
      return false;
    }
    refreshInFlight = true;
    cancelPendingSearch();
    setRefreshButtonLoading(true);
    renderFeedBody();
    try {
      void loadNotifications({ silent: true });
      await refetchCurrentView({ loadingMessage: "Refreshing feed…" });
      showToast(
        activeFilter === "saved" ? "Saved list refreshed" : "Feed refreshed",
        "success",
      );
      return true;
    } catch (error) {
      showToast("Refresh failed", "error");
      return false;
    } finally {
      refreshInFlight = false;
      setRefreshButtonLoading(false);
      renderFeedBody();
    }
  }

  // ---------------------------------------------------------------------
  // Anonymous multi-device sync and JSON export/import (issue #46).
  //
  // localStorage stays the source of truth - everything below is
  // opportunistic, and a missing or failing sync key never blocks the app.
  // The key is generated locally, sent only in the X-Sync-Key request header
  // (never a URL, which gets logged), and the Worker stores just its hash.
  // PUT sends this device's blob; the Worker merges it with the stored copy
  // (bookmarks union by URL, preferences last-write-wins) and returns the
  // result, which is applied back into local storage.
  // ---------------------------------------------------------------------

  function loadSyncKey() {
    try {
      const stored = (localStorage.getItem(syncKeyStorageKey) || "").trim();
      return syncKeyPattern.test(stored) ? stored : "";
    } catch {
      return "";
    }
  }

  function isValidSyncKey(value) {
    return syncKeyPattern.test(value);
  }

  function persistSyncKey(next) {
    try {
      if (next) {
        localStorage.setItem(syncKeyStorageKey, next);
      } else {
        localStorage.removeItem(syncKeyStorageKey);
      }
    } catch {
      // Storage unavailable (private mode): sync simply stays off.
    }
  }

  // 32 random bytes as unpadded base64url - 256 bits of entropy, so the key
  // cannot be guessed or enumerated.
  function generateSyncKey() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let out = "";
    for (let index = 0; index < bytes.length; index += 3) {
      const b0 = bytes[index];
      const b1 = index + 1 < bytes.length ? bytes[index + 1] : 0;
      const b2 = index + 2 < bytes.length ? bytes[index + 2] : 0;
      out += alphabet[b0 >> 2];
      out += alphabet[((b0 & 3) << 4) | (b1 >> 4)];
      if (index + 1 < bytes.length) {
        out += alphabet[((b1 & 15) << 2) | (b2 >> 6)];
      }
      if (index + 2 < bytes.length) {
        out += alphabet[b2 & 63];
      }
    }
    return out;
  }

  function loadSyncTombstones() {
    try {
      const parsed = JSON.parse(
        localStorage.getItem(syncTombstonesStorageKey) || "null",
      );
      return normalizeSyncTombstones(parsed);
    } catch {
      return [];
    }
  }

  function normalizeSyncTombstones(rawValues) {
    const values = Array.isArray(rawValues) ? rawValues : [];
    const byUrl = new Map();
    for (const value of values) {
      if (!value || typeof value !== "object") continue;
      const url = normalizeVisitedHref(value.url);
      const removedAt =
        typeof value.removedAt === "string" && value.removedAt !== ""
          ? value.removedAt
          : "";
      if (!url || !removedAt) continue;
      const existing = byUrl.get(url);
      if (!existing || removedAt >= existing.removedAt) {
        byUrl.set(url, { url, removedAt });
      }
    }
    return Array.from(byUrl.values())
      .sort((a, b) => a.removedAt.localeCompare(b.removedAt))
      .slice(-syncTombstonesLimit);
  }

  function persistSyncTombstones() {
    localStorage.setItem(
      syncTombstonesStorageKey,
      JSON.stringify(syncTombstones),
    );
    markLocalStateChanged();
  }

  function rememberBookmarkRemoval(url, savedAt) {
    const now = new Date().toISOString();
    // A removal must beat the copy it removes even when that copy's savedAt
    // came from a device whose clock runs ahead, so never timestamp the
    // tombstone earlier than savedAt + 1ms.
    const savedMs = Date.parse(savedAt || "");
    const removedAt =
      Number.isNaN(savedMs) || savedMs < Date.parse(now)
        ? now
        : new Date(savedMs + 1).toISOString();
    syncTombstones = normalizeSyncTombstones([
      ...syncTombstones.filter((entry) => entry.url !== url),
      { url, removedAt },
    ]);
    persistSyncTombstones();
  }

  function forgetBookmarkRemoval(url) {
    const next = syncTombstones.filter((entry) => entry.url !== url);
    if (next.length === syncTombstones.length) return;
    syncTombstones = next;
    persistSyncTombstones();
  }

  function markLocalStateChanged() {
    if (applyingSyncState) return;
    localStateUpdatedAt = new Date().toISOString();
    localChangeCount += 1;
    syncDirty = true;
    scheduleSyncPush();
  }

  // Interests and preferences share one last-write-wins clock so a bookmark
  // change on an older device cannot roll back a newer settings change.
  function markPreferencesChanged() {
    if (applyingSyncState) return;
    localStateUpdatedAt = new Date().toISOString();
    localPreferencesUpdatedAt = localStateUpdatedAt;
    localChangeCount += 1;
    syncDirty = true;
    scheduleSyncPush();
  }

  function scheduleSyncPush() {
    if (!syncKey || applyingSyncState) return;
    if (syncPushTimer !== null) {
      window.clearTimeout(syncPushTimer);
    }
    syncPushTimer = window.setTimeout(() => {
      syncPushTimer = null;
      void runSync({ push: true });
    }, syncDebounceMs);
  }

  function currentSyncPreferences() {
    return {
      theme: themePreference,
      density: uiDensity,
      layout: uiLayout,
      sources: selectedSources.slice(),
      feedInterests: feedInterests.slice(),
      aiPersonalizationEnabled,
      articlePreviewEnabled,
      mermaidEnabled,
      bookmarksEnabled,
      momentumSortEnabled,
    };
  }

  function buildLocalSyncBlob() {
    return {
      version: 1,
      updatedAt: localStateUpdatedAt || new Date(0).toISOString(),
      preferencesUpdatedAt:
        localPreferencesUpdatedAt || new Date(0).toISOString(),
      bookmarks: bookmarks.slice(),
      removedBookmarks: syncTombstones.slice(),
      visited: visitedLinks.slice(),
      interests,
      notificationsSeenAt,
      preferences: currentSyncPreferences(),
    };
  }

  function setSyncStatus(message, { icon = false } = {}) {
    if (syncStatusText) syncStatusText.textContent = message;
    syncStatusIcon?.classList.toggle("is-hidden", !icon);
  }

  function loadSyncLastAt() {
    try {
      const stored = Number(localStorage.getItem(syncLastAtStorageKey));
      return Number.isFinite(stored) && stored > 0 ? stored : 0;
    } catch {
      return 0;
    }
  }

  function persistSyncLastAt(timestamp) {
    try {
      if (timestamp) {
        localStorage.setItem(syncLastAtStorageKey, String(timestamp));
      } else {
        localStorage.removeItem(syncLastAtStorageKey);
      }
    } catch {
      // Storage unavailable: the label simply resets on reload.
    }
  }

  function syncLastAtLabel(timestamp) {
    const then = new Date(timestamp);
    const time = then.toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    });
    if (then.toDateString() === new Date().toDateString()) {
      return `Last synced at ${time}.`;
    }
    const date = then.toLocaleDateString([], {
      month: "short",
      day: "numeric",
    });
    return `Last synced ${date}, ${time}.`;
  }

  function renderSyncStatus() {
    if (!syncKey) {
      setSyncStatus(
        "Sync is off. This device works fully offline without a key.",
      );
      return;
    }
    const lastAt = loadSyncLastAt();
    if (lastAt) {
      setSyncStatus(syncLastAtLabel(lastAt), { icon: true });
    } else {
      setSyncStatus("Not synced from this device yet.");
    }
  }

  function syncSyncControls() {
    const hasKey = Boolean(syncKey);
    if (hasKey) {
      if (syncKeyInput) {
        syncKeyInput.value = syncKey;
        syncKeyInput.readOnly = true;
      }
    } else if (syncKeyInput) {
      syncKeyInput.readOnly = false;
    }
    syncOffActions?.classList.toggle("is-hidden", hasKey);
    syncOnActions?.classList.toggle("is-hidden", !hasKey);
    syncConfirmActions?.classList.add("is-hidden");
    if (syncCopyKeyButton) syncCopyKeyButton.disabled = !hasKey;
    if (syncStopButton) syncStopButton.disabled = !hasKey;
    if (syncApplyKeyButton) {
      syncApplyKeyButton.disabled =
        hasKey || !isValidSyncKey((syncKeyInput?.value || "").trim());
    }
    renderSyncStatus();
  }

  function applySyncedState(rawBlob) {
    if (!rawBlob || typeof rawBlob !== "object") return;
    const previousBookmarkUrls = new Set(
      bookmarks.map((bookmark) => bookmark.url),
    );
    const nextBookmarks = (
      Array.isArray(rawBlob.bookmarks) ? rawBlob.bookmarks : []
    )
      .map(normalizeBookmark)
      .filter(Boolean)
      .slice(-bookmarksLimit);
    const nextTombstones = normalizeSyncTombstones(rawBlob.removedBookmarks);
    const nextVisited = normalizeVisitedList(rawBlob.visited);
    const prefs =
      rawBlob.preferences && typeof rawBlob.preferences === "object"
        ? rawBlob.preferences
        : {};
    const nextSourcesRaw = normalizeSelectedSources(prefs.sources);
    const nextSources =
      nextSourcesRaw.length > 0 ? nextSourcesRaw : defaultSelectedSourceKeys();
    const nextFeedInterests = normalizeFeedInterests(prefs.feedInterests);
    const nextDensity = normalizeUIDensity(prefs.density);
    const nextLayout = normalizeUILayout(prefs.layout);
    const nextTheme = normalizeThemePreference(prefs.theme);
    const nextInterests =
      typeof rawBlob.interests === "string"
        ? rawBlob.interests.trim().slice(0, interestsMaxLength)
        : interests;
    const nextAi = prefs.aiPersonalizationEnabled === true;
    const nextArticlePreview = prefs.articlePreviewEnabled === true;
    const nextMermaid = prefs.mermaidEnabled === true;
    const nextBookmarksEnabled = prefs.bookmarksEnabled === true;
    const nextMomentumSort = prefs.momentumSortEnabled === true;
    const rawSeenAt = rawBlob.notificationsSeenAt;
    const nextNotificationsSeenAt =
      typeof rawSeenAt === "string" && !Number.isNaN(Date.parse(rawSeenAt))
        ? new Date(Date.parse(rawSeenAt)).toISOString()
        : "";

    const sourcesChanged = nextSources.join(",") !== selectedSources.join(",");
    const interestsChanged = nextInterests !== interests;
    const personalizationChanged =
      nextAi !== aiPersonalizationEnabled || interestsChanged;
    const momentumSortChanged = nextMomentumSort !== momentumSortEnabled;

    applyingSyncState = true;
    try {
      bookmarks = nextBookmarks;
      persistBookmarks();
      // A removal synced from another device removes this key's archive too.
      const nextBookmarkUrls = new Set(
        nextBookmarks.map((bookmark) => bookmark.url),
      );
      for (const url of previousBookmarkUrls) {
        if (!nextBookmarkUrls.has(url)) void deleteArchivedArticle(url);
      }
      syncTombstones = nextTombstones;
      persistSyncTombstones();
      visitedLinks = nextVisited;
      persistVisitedLinks();
      interests = nextInterests;
      persistInterests(interests);
      aiPersonalizationEnabled = nextAi;
      persistAiPersonalizationEnabled(aiPersonalizationEnabled);
      articlePreviewEnabled = nextArticlePreview;
      persistArticlePreviewEnabled(articlePreviewEnabled);
      void refreshArchivedUrls();
      mermaidEnabled = nextMermaid;
      persistMermaidEnabled(mermaidEnabled);
      bookmarksEnabled = nextBookmarksEnabled;
      persistBookmarksEnabled(bookmarksEnabled);
      void refreshArchivedUrls();
      momentumSortEnabled = nextMomentumSort;
      persistMomentumSortEnabled(momentumSortEnabled);
      activeSort = momentumSortEnabled ? "momentum" : "date";
      const localSeenMsBefore = Date.parse(notificationsSeenAt);
      persistNotificationsSeenAt(nextNotificationsSeenAt);
      const remoteSeenMs = Date.parse(nextNotificationsSeenAt);
      // A notifications page visit can advance read state while app.js is
      // not running; the next push must publish it over an older pulled copy.
      if (
        Number.isFinite(localSeenMsBefore) &&
        (!Number.isFinite(remoteSeenMs) || localSeenMsBefore > remoteSeenMs)
      ) {
        syncDirty = true;
      }
      selectedSources = nextSources;
      persistSelectedSources();
      feedInterests = nextFeedInterests;
      persistFeedInterests();
      uiDensity = nextDensity;
      persistUIDensity();
      uiLayout = nextLayout;
      persistUILayout();
      themePreference = nextTheme;
      localStorage.setItem(themeStorageKey, themePreference);
    } finally {
      applyingSyncState = false;
    }

    applyTheme(nextTheme, { persist: false });
    applyUIDensity(nextDensity, { persist: false });
    applyUILayout(nextLayout, { persist: false });
    applyArticlePreviewEnabledState();
    draftFeedInterests = feedInterests.slice();
    renderSourcesSettings();
    syncConfigOptions();
    syncDensityOptions();
    syncLayoutOptions();
    syncPersonalizationOptions();
    syncArticlePreviewOption();
    syncMermaidOption();
    syncBookmarksOption();
    applyMomentumUiState();
    renderNotificationDot();
    syncSyncControls();
    const previousFilter = activeFilter;
    if (cardsGrid) {
      ensureActiveFilterIsVisible();
    }
    renderFilters();
    renderSearch();
    if (cardsGrid && activeFilter !== previousFilter) updateURL();
    applyVisitedLinkState();
    applyBookmarkState();
    if (activeFilter === "saved") {
      renderSavedFeed({ query: activeQuery });
    }
    if (
      cardsGrid &&
      (sourcesChanged ||
        interestsChanged ||
        personalizationChanged ||
        momentumSortChanged ||
        activeFilter !== previousFilter)
    ) {
      if (browserOnline) {
        refetchCurrentView({ loadingMessage: "Applying synced settings…" }).catch(
          () => {},
        );
      }
    }
  }

  async function syncRequest(method, payload) {
    const response = await fetch("/api/state", {
      method,
      headers: {
        Accept: "application/json",
        "X-Sync-Key": syncKey,
        ...(payload ? { "Content-Type": "application/json" } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
      cache: "no-store",
    });
    if (!response.ok) {
      const error = new Error(`sync failed: ${response.status}`);
      error.syncStatus = response.status;
      throw error;
    }
    return response.json();
  }

  // A pull applies the server's merged view; a push sends this device's blob
  // and applies the merge the server returns. Concurrent changes on another
  // device therefore arrive on the next pull without ever replacing the
  // whole blob blind.
  async function runSync({ push = false } = {}) {
    if (!syncKey) return;
    if (syncInFlight) {
      if (push) syncPendingPush = true;
      return;
    }
    syncInFlight = true;
    lastSyncAttemptAt = Date.now();
    if (push) setSyncStatus("Syncing…", { icon: true });
    try {
      if (!push) {
        const pulled = await syncRequest("GET");
        // Never apply a pull over unpushed local changes - the PUT below
        // merges them server-side and returns the combined state instead.
        if (pulled?.found && pulled.blob && !syncDirty) {
          applySyncedState(pulled.blob);
        }
      }
      if (push || syncDirty) {
        const changeCountAtSend = localChangeCount;
        const saved = await syncRequest("PUT", {
          blob: buildLocalSyncBlob(),
        });
        if (localChangeCount === changeCountAtSend) {
          syncDirty = false;
          if (saved?.blob) applySyncedState(saved.blob);
        } else {
          // A change landed while the push was in flight; applying this
          // response would drop it, so publish it with the next push.
          syncPendingPush = true;
        }
      }
      const syncedAt = Date.now();
      persistSyncLastAt(syncedAt);
      setSyncStatus(syncLastAtLabel(syncedAt), { icon: true });
    } catch (error) {
      setSyncStatus(
        error?.syncStatus === 429
          ? "Sync is busy right now - changes stay saved on this device."
          : "Sync is unavailable right now; changes stay saved on this device.",
      );
    } finally {
      syncInFlight = false;
      if (syncPendingPush) {
        syncPendingPush = false;
        scheduleSyncPush();
      }
    }
  }

  function maybeSyncNow() {
    if (!syncKey || document.visibilityState === "hidden") return;
    if (Date.now() - lastSyncAttemptAt < syncPullIntervalMs) return;
    void runSync();
  }

  function buildExportDocument() {
    return {
      format: syncExportFormat,
      version: syncExportVersion,
      exportedAt: new Date().toISOString(),
      bookmarks,
      visited: visitedLinks,
      interests,
      notificationsSeenAt,
      preferences: currentSyncPreferences(),
    };
  }

  function exportReadingState() {
    const json = JSON.stringify(buildExportDocument(), null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `signal-export-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("Exported reading state");
  }

  // Import merges bookmarks and visited links by URL and applies the file's
  // interests/preferences; nothing already saved is dropped.
  async function importReadingState(file) {
    if (!file) return;
    let parsed;
    try {
      const text = await file.text();
      if (text.length > 2 * 1024 * 1024) {
        throw new Error("backup too large");
      }
      parsed = JSON.parse(text);
    } catch {
      showToast("That file is not a readable backup", "error");
      return;
    }
    if (
      !parsed ||
      parsed.format !== syncExportFormat ||
      parsed.version !== syncExportVersion ||
      !Array.isArray(parsed.bookmarks) ||
      !Array.isArray(parsed.visited)
    ) {
      showToast("That file is not a signal export", "error");
      return;
    }

    const mergedBookmarks = bookmarks.slice();
    let added = 0;
    for (const value of parsed.bookmarks) {
      const bookmark = normalizeBookmark(value);
      if (!bookmark) continue;
      const index = mergedBookmarks.findIndex(
        (entry) => entry.url === bookmark.url,
      );
      if (index >= 0) {
        if (bookmark.savedAt >= mergedBookmarks[index].savedAt) {
          mergedBookmarks[index] = bookmark;
        }
        continue;
      }
      mergedBookmarks.push(bookmark);
      added += 1;
    }

    applySyncedState({
      version: 1,
      bookmarks: mergedBookmarks.slice(-bookmarksLimit),
      removedBookmarks: syncTombstones,
      visited: normalizeVisitedList([...visitedLinks, ...parsed.visited]),
      interests:
        typeof parsed.interests === "string" ? parsed.interests : interests,
      notificationsSeenAt:
        typeof parsed.notificationsSeenAt === "string"
          ? parsed.notificationsSeenAt
          : notificationsSeenAt,
      preferences:
        parsed.preferences && typeof parsed.preferences === "object"
          ? parsed.preferences
          : currentSyncPreferences(),
    });
    // The import is an explicit local change even though applySyncedState
    // suppressed the per-persist dirty hooks.
    markPreferencesChanged();
    showToast(
      added > 0
        ? `Imported ${added} new bookmark${added === 1 ? "" : "s"}`
        : "Import applied",
    );
  }

  function openConfigDialog() {
    draftFeedInterests = feedInterests.slice();
    renderSourcesSettings();
    syncConfigOptions();
    syncDensityOptions();
    syncLayoutOptions();
    syncThemeOptions();
    syncPersonalizationOptions();
    syncArticlePreviewOption();
    syncMermaidOption();
    applyMomentumUiState();
    syncShortcutControls();
    syncSyncControls();
    configDialog?.querySelector(".config-tab-panels")?.scrollTo({ top: 0 });
    if (typeof configDialog?.showModal === "function" && !configDialog.open) {
      configDialog.showModal();
      syncDialogOpenState(true);
      return;
    }
    if (configDialog) {
      configDialog.setAttribute("open", "open");
    }
    syncDialogOpenState(true);
  }

  function closeConfigDialog() {
    if (configDialog?.open && typeof configDialog.close === "function") {
      configDialog.close();
      syncDialogOpenState(false);
      return;
    }
    configDialog?.removeAttribute("open");
    syncDialogOpenState(false);
  }

  function openShortcutsDialog() {
    if (shortcutsDialog?.open) return;
    syncShortcutControls();
    if (typeof shortcutsDialog?.showModal === "function") {
      shortcutsDialog.showModal();
    } else {
      shortcutsDialog?.setAttribute("open", "open");
    }
    syncDialogOpenState(true);
  }

  function closeShortcutsDialog() {
    if (shortcutsDialog?.open && typeof shortcutsDialog.close === "function") {
      shortcutsDialog.close();
    } else {
      shortcutsDialog?.removeAttribute("open");
    }
    // The shortcuts dialog can sit on top of Settings, so keep the body
    // scroll lock while any other dialog is still open.
    syncDialogOpenState(Boolean(document.querySelector("dialog[open]")));
  }

  function isStandaloneDisplay() {
    return (
      window.matchMedia?.("(display-mode: standalone)")?.matches === true ||
      window.navigator.standalone === true
    );
  }

  function isIOSDevice() {
    const ua = navigator.userAgent || "";
    if (/iphone|ipad|ipod/i.test(ua)) return true;
    return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  }

  function isIPadDevice() {
    const ua = navigator.userAgent || "";
    if (/ipad/i.test(ua)) return true;
    return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  }

  function isMobileDevice() {
    if (
      navigator.userAgentData &&
      typeof navigator.userAgentData.mobile === "boolean"
    ) {
      return navigator.userAgentData.mobile;
    }
    if (isIOSDevice()) return true;
    return window.matchMedia?.("(pointer: coarse)")?.matches === true;
  }

  function showInstallButton() {
    if (installPromptHidden) return;
    installButton?.classList.remove("is-hidden");
    syncSidebarActionsDot();
  }

  function hideInstallButton() {
    installButton?.classList.add("is-hidden");
    syncSidebarActionsDot();
  }

  function openInstallDialog() {
    if (typeof installDialog?.showModal === "function" && !installDialog.open) {
      installDialog.showModal();
      syncDialogOpenState(true);
      return;
    }
    if (installDialog) {
      installDialog.setAttribute("open", "open");
    }
    syncDialogOpenState(true);
  }

  function closeInstallDialog() {
    if (installDialog?.open && typeof installDialog.close === "function") {
      installDialog.close();
      syncDialogOpenState(false);
      return;
    }
    installDialog?.removeAttribute("open");
    syncDialogOpenState(false);
  }

  async function applyDialogSettings(
    nextSources,
    nextDensity,
    nextLayout,
    nextTheme,
    nextPersonalizationEnabled,
    nextInterests,
    nextArticlePreviewEnabled,
    nextMermaidEnabled,
    nextBookmarksEnabled,
    nextMomentumSortEnabled,
    nextFeedInterests,
  ) {
    const normalizedSources = normalizeSelectedSources(nextSources);
    const normalizedFeedInterests = normalizeFeedInterests(nextFeedInterests);
    if (normalizedSources.length === 0) {
      activateConfigTab("sources", { focus: true });
      showToast("Select at least one source", "error");
      return;
    }
    const normalizedInterests = (nextInterests || "")
      .trim()
      .slice(0, interestsMaxLength);
    if (nextPersonalizationEnabled && !normalizedInterests) {
      activateConfigTab("reading", { focus: true });
      showToast("Add a few interests to enable For You", "error");
      return;
    }
    const normalizedDensity = normalizeUIDensity(nextDensity);
    const normalizedLayout = normalizeUILayout(nextLayout);
    const normalizedTheme = normalizeThemePreference(nextTheme);
    const sourcesChanged =
      normalizedSources.length !== selectedSources.length ||
      normalizedSources.some(
        (value, index) => value !== selectedSources[index],
      );
    const densityChanged = normalizedDensity !== uiDensity;
    const layoutChanged = normalizedLayout !== uiLayout;
    const themeChanged = normalizedTheme !== themePreference;
    const interestsChanged = normalizedInterests !== interests;
    const personalizationEnabledChanged =
      nextPersonalizationEnabled !== aiPersonalizationEnabled;
    const articlePreviewEnabledChanged =
      nextArticlePreviewEnabled !== articlePreviewEnabled;
    const mermaidEnabledChanged = nextMermaidEnabled !== mermaidEnabled;
    const bookmarksEnabledChanged =
      nextBookmarksEnabled !== bookmarksEnabled;
    const momentumSortChanged =
      nextMomentumSortEnabled !== momentumSortEnabled;
    const feedInterestsChanged =
      normalizedFeedInterests.join(",") !== feedInterests.join(",");

    if (feedInterestsChanged) {
      feedInterests = normalizedFeedInterests;
      draftFeedInterests = feedInterests.slice();
      persistFeedInterests();
      renderFilters();
    }

    if (themeChanged) {
      applyTheme(normalizedTheme);
    }

    if (densityChanged) {
      applyUIDensity(normalizedDensity);
    }

    if (layoutChanged) {
      applyUILayout(normalizedLayout);
    }

    if (interestsChanged) {
      interests = normalizedInterests;
      persistInterests(interests);
    }

    if (personalizationEnabledChanged) {
      aiPersonalizationEnabled = nextPersonalizationEnabled;
      persistAiPersonalizationEnabled(aiPersonalizationEnabled);
    }

    if (articlePreviewEnabledChanged) {
      articlePreviewEnabled = nextArticlePreviewEnabled;
      persistArticlePreviewEnabled(articlePreviewEnabled);
      void refreshArchivedUrls();
      applyArticlePreviewEnabledState();
      if (!articlePreviewEnabled) {
        closeArticlePreview();
      }
    }

    if (mermaidEnabledChanged) {
      mermaidEnabled = nextMermaidEnabled;
      persistMermaidEnabled(mermaidEnabled);
      const hasMermaidBlocks = currentPreviewBlocks.some(
        (block) => block?.type === "code" && block.language === "mermaid",
      );
      if (
        hasMermaidBlocks &&
        previewPanel &&
        !previewPanel.classList.contains("is-hidden")
      ) {
        const scrollTop = previewScroll?.scrollTop ?? 0;
        void renderPreviewBlocks(currentPreviewBlocks).then(() => {
          previewScroll?.scrollTo({ top: scrollTop });
        });
      }
    }

    let bookmarkFilterChanged = false;
    if (bookmarksEnabledChanged) {
      bookmarksEnabled = nextBookmarksEnabled;
      persistBookmarksEnabled(bookmarksEnabled);
      void refreshArchivedUrls();
      const previousFilter = activeFilter;
      ensureActiveFilterIsVisible();
      bookmarkFilterChanged = activeFilter !== previousFilter;
      renderFilters();
      renderSearch();
      applyBookmarkState();
    }

    if (momentumSortChanged) {
      momentumSortEnabled = nextMomentumSortEnabled;
      persistMomentumSortEnabled(momentumSortEnabled);
      activeSort = momentumSortEnabled ? "momentum" : "date";
      applyMomentumUiState();
    }

    if (
      !sourcesChanged &&
      !interestsChanged &&
      !personalizationEnabledChanged &&
      !bookmarkFilterChanged &&
      !momentumSortChanged
    ) {
      syncDensityOptions();
      syncLayoutOptions();
      closeConfigDialog();
      return;
    }

    selectedSources = normalizedSources;
    persistSelectedSources();
    syncConfigOptions();
    syncDensityOptions();
    syncLayoutOptions();
    closeConfigDialog();
    await refetchCurrentView({ loadingMessage: "Loading feed…" });
  }

  if (filterNav) {
    filterNav.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-filter]");
      if (!button) return;
      const nextFilter = button.dataset.filter || "all";
      if (nextFilter === activeFilter) return;
      cancelPendingSearch();
      activeCardIndex = 0;
      activeFilter = nextFilter;
      activeQuery = currentSearchInputValue();
      searchOpen = searchOpen || Boolean(activeQuery);
      renderFilters();
      renderSearch();
      updateURL();
      try {
        await fetchItems({
          source: activeFilter,
          query: activeQuery,
          offset: 0,
          append: false,
          loadingMessage: "Loading feed…",
        });
      } catch (error) {
        showToast("Failed to load feed", "error");
      }
    });

    filterOverflowObserver?.observe(filterNav);
  }

  filterOverflowButton.addEventListener("click", (event) => {
    event.stopPropagation();
    if (filterMenu.classList.contains("is-hidden")) {
      renderFilterMenu();
      setFilterMenuOpen(true);
      positionFilterPointer();
      filterMenu.querySelector(".filter-menu-item")?.focus();
    } else {
      setFilterMenuOpen(false);
    }
  });

  filterMenu.addEventListener("click", (event) => {
    const item = event.target.closest("[data-filter]");
    if (!item || !filterNav) return;
    const key = item.dataset.filter || "all";
    setFilterMenuOpen(false);
    filterNav
      .querySelector(`[data-filter="${CSS.escape(key)}"]`)
      ?.click();
  });

  document.addEventListener("click", (event) => {
    if (filterMenu.classList.contains("is-hidden")) return;
    if (
      filterMenu.contains(event.target) ||
      filterOverflowButton.contains(event.target)
    ) {
      return;
    }
    setFilterMenuOpen(false);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || filterMenu.classList.contains("is-hidden")) {
      return;
    }
    setFilterMenuOpen(false);
    filterOverflowButton.focus();
  });

  if (configOpenButton) {
    configOpenButton.addEventListener("click", () => {
      openConfigDialog();
    });
  }

  articlePreviewToggle?.addEventListener("change", syncMermaidOptionState);

  configCloseButtons.forEach((button) => {
    button.addEventListener("click", () => {
      closeConfigDialog();
    });
  });

  interestField?.addEventListener("click", (event) => {
    if (event.target.closest("button")) return;
    setInterestMenuOpen(
      interestMenu?.classList.contains("is-hidden") ?? false,
    );
  });

  interestToggle?.addEventListener("click", (event) => {
    event.stopPropagation();
    setInterestMenuOpen(
      interestMenu?.classList.contains("is-hidden") ?? false,
    );
  });

  interestValues?.addEventListener("click", (event) => {
    const tag = event.target.closest("[data-interest-tag]");
    if (!tag) return;
    const id = Number(tag.dataset.interestTag);
    if (!Number.isInteger(id)) return;
    const menuOpen = !interestMenu?.classList.contains("is-hidden");
    draftFeedInterests = draftFeedInterests.filter((value) => value !== id);
    renderInterestTags();
    const option = interestMenu?.querySelector(
      `[data-interest-option="${CSS.escape(String(id))}"]`,
    );
    if (option) option.setAttribute("aria-pressed", "false");
    applySourceFiltering();
    interestToggle?.focus();
    setInterestMenuOpen(menuOpen);
  });

  interestMenu?.addEventListener("click", (event) => {
    const option = event.target.closest("[data-interest-option]");
    if (!option) return;
    const id = Number(option.dataset.interestOption);
    if (!Number.isInteger(id)) return;
    const pressed = !draftFeedInterests.includes(id);
    draftFeedInterests = pressed
      ? [...draftFeedInterests, id]
      : draftFeedInterests.filter((value) => value !== id);
    option.setAttribute("aria-pressed", String(pressed));
    renderInterestTags();
    applySourceFiltering();
  });

  document.addEventListener("click", (event) => {
    if (!interestSelect || !interestMenu) return;
    if (interestMenu.classList.contains("is-hidden")) return;
    // A tag button is removed by its own click handler before the event
    // reaches document, so the live tree cannot answer "was this inside?".
    if (event.composedPath().includes(interestSelect)) return;
    setInterestMenuOpen(false);
  });

  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape") return;
      if (!interestMenu || interestMenu.classList.contains("is-hidden")) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setInterestMenuOpen(false);
      interestToggle?.focus();
    },
    true,
  );

  shortcutsOpenButtons.forEach((button) => {
    button.addEventListener("click", () => openShortcutsDialog());
  });

  shortcutsCloseButtons.forEach((button) => {
    button.addEventListener("click", () => closeShortcutsDialog());
  });

  if (shortcutsDialog) {
    shortcutsDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeShortcutsDialog();
    });

    shortcutsDialog.addEventListener("click", (event) => {
      if (event.target === shortcutsDialog) {
        closeShortcutsDialog();
      }
    });

    shortcutsDialog.addEventListener("close", () => {
      syncDialogOpenState(Boolean(document.querySelector("dialog[open]")));
    });
  }

  if (shortcutsSettingsButton) {
    shortcutsSettingsButton.addEventListener("click", () => {
      closeShortcutsDialog();
      openConfigDialog();
      activateConfigTab("keyboard", { focus: true });
    });
  }

  // Keyboard preferences apply immediately, independent of the Settings Save
  // button, so an invalid key can never block saving the other settings.
  shortcutsToggle?.addEventListener("change", () => {
    applyShortcutPreferences({
      enabled: shortcutsToggle.checked,
      keys: { ...shortcutPreferences.keys },
    });
  });

  shortcutInputs.forEach((input) => {
    input.addEventListener("change", () => {
      const action = input.dataset.shortcutInput;
      if (!action) return;
      const value = (input.value || "").trim();
      if (!isValidShortcutKey(value)) {
        showToast(
          `Use a single character for the ${shortcutActionLabels[action]} shortcut`,
          "error",
        );
        input.value = shortcutPreferences.keys[action] || "";
        return;
      }
      const duplicate = shortcutActions.find(
        (other) =>
          other !== action &&
          shortcutPreferences.keys[other].toLowerCase() ===
            value.toLowerCase(),
      );
      if (duplicate) {
        showToast("Each shortcut needs a different key", "error");
        input.value = shortcutPreferences.keys[action] || "";
        return;
      }
      applyShortcutPreferences({
        enabled: shortcutPreferences.enabled,
        keys: { ...shortcutPreferences.keys, [action]: value },
      });
    });
  });

  if (configSaveButton) {
    configSaveButton.addEventListener("click", async () => {
      try {
        await applyDialogSettings(
          currentSourceSelection(),
          currentDensitySelection(),
          currentLayoutSelection(),
          currentThemeSelection(),
          aiPersonalizationToggle?.checked ?? false,
          interestsInput?.value ?? "",
          articlePreviewToggle?.checked ?? false,
          mermaidToggle?.checked ?? false,
          bookmarksToggle?.checked ?? false,
          momentumSortToggle?.checked ?? false,
          draftFeedInterests.slice(),
        );
      } catch (error) {
        showToast("Failed to apply settings", "error");
      }
    });
  }

  // A feed site may not serve /favicon.ico; try the other conventional
  // favicon paths, then the bundled RSS glyph. Error events do not bubble, so
  // capture them.
  const FEED_FAVICON_PATHS = ["/favicon.ico", "/favicon.png", "/favicon.svg"];

  function nextFeedFavicon(src) {
    try {
      const url = new URL(src);
      if (url.origin === window.location.origin) return null;
      const index = FEED_FAVICON_PATHS.indexOf(url.pathname);
      const next = index >= 0 ? FEED_FAVICON_PATHS[index + 1] : undefined;
      return next ? `${url.origin}${next}` : null;
    } catch {
      return null;
    }
  }

  document.addEventListener(
    "error",
    (event) => {
      const image = event.target;
      if (!(image instanceof HTMLImageElement)) return;
      if (!image.classList.contains("source-icon-image")) return;
      const next = nextFeedFavicon(image.src);
      if (next) {
        image.src = next;
        return;
      }
      if (image.dataset.iconFallback === "true") return;
      image.dataset.iconFallback = "true";
      image.src = "/static/source-icons/rss.svg";
    },
    true,
  );

  function refreshSyncApplyState() {
    if (syncApplyKeyButton) {
      syncApplyKeyButton.disabled = !isValidSyncKey(
        (syncKeyInput?.value || "").trim(),
      );
    }
  }

  syncKeyInput?.addEventListener("input", () => {
    if (syncKey) return;
    refreshSyncApplyState();
  });

  if (syncPasteKeyButton) {
    syncPasteKeyButton.addEventListener("click", async () => {
      if (syncKey) return;
      let pasted = "";
      try {
        pasted = (await navigator.clipboard.readText()).trim();
      } catch {
        // Browsers gate direct clipboard reads behind a permission prompt
        // and some refuse them outright. Fall back to a manual paste into
        // the focused field, which the input listener already validates.
        syncKeyInput?.focus();
        syncKeyInput?.select();
        showToast("Your browser blocked clipboard access - paste the key into the field instead");
        return;
      }
      if (!isValidSyncKey(pasted)) {
        showToast("The clipboard doesn't hold a sync key", "error");
        return;
      }
      if (syncKeyInput) {
        syncKeyInput.value = pasted;
        refreshSyncApplyState();
      }
      showToast("Key pasted - press Start syncing");
    });
  }

  if (syncGenerateKeyButton) {
    syncGenerateKeyButton.addEventListener("click", () => {
      syncKey = generateSyncKey();
      persistSyncKey(syncKey);
      persistSyncLastAt(0);
      resetSavedArchiveState();
      syncSyncControls();
      showToast("Sync key created");
      void runSync({ push: true });
    });
  }

  if (syncCopyKeyButton) {
    syncCopyKeyButton.addEventListener("click", async () => {
      if (!syncKey) {
        showToast("Create a sync key first", "error");
        return;
      }
      const copied = await copyText(syncKey);
      showToast(
        copied ? "Sync key copied" : "Couldn't copy the key",
        copied ? "success" : "error",
      );
    });
  }

  if (syncApplyKeyButton) {
    syncApplyKeyButton.addEventListener("click", () => {
      const next = (syncKeyInput?.value || "").trim();
      if (!isValidSyncKey(next)) {
        showToast("That doesn't look like a sync key", "error");
        return;
      }
      syncKey = next;
      persistSyncKey(syncKey);
      persistSyncLastAt(0);
      resetSavedArchiveState();
      syncSyncControls();
      showToast("Sync key saved");
      // Pushing merges with the key's stored blob server-side, so entering a
      // key never replaces what the other device already saved.
      void runSync({ push: true });
    });
  }

  function stopSyncOnThisDevice() {
    syncKey = "";
    persistSyncKey("");
    persistSyncLastAt(0);
    if (syncKeyInput) syncKeyInput.value = "";
    resetSavedArchiveState();
    syncSyncControls();
    showToast("Sync disabled on this device");
  }

  if (syncStopButton) {
    syncStopButton.addEventListener("click", () => {
      if (!syncKey) {
        showToast("Sync is already off", "error");
        return;
      }
      syncOnActions?.classList.add("is-hidden");
      syncConfirmActions?.classList.remove("is-hidden");
      syncStopConfirmButton?.focus();
    });
  }

  if (syncStopCancelButton) {
    syncStopCancelButton.addEventListener("click", () => {
      syncConfirmActions?.classList.add("is-hidden");
      syncOnActions?.classList.remove("is-hidden");
      syncStopButton?.focus();
    });
  }

  if (syncStopConfirmButton) {
    syncStopConfirmButton.addEventListener("click", () => {
      if (!syncKey) {
        syncConfirmActions?.classList.add("is-hidden");
        syncSyncControls();
        return;
      }
      stopSyncOnThisDevice();
    });
  }

  exportButton?.addEventListener("click", exportReadingState);

  importButton?.addEventListener("click", () => importInput?.click());

  importInput?.addEventListener("change", () => {
    const file = importInput.files?.[0];
    importInput.value = "";
    if (file) void importReadingState(file);
  });

  configTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      activateConfigTab(tab.dataset.configTab);
    });
    tab.addEventListener("keydown", (event) => {
      // Tabs can be hidden by CSS (e.g. Keyboard on touch devices); move only
      // across tabs that are actually rendered.
      const visibleTabs = configTabs.filter(
        (candidate) => candidate.getClientRects().length > 0,
      );
      const index = visibleTabs.indexOf(tab);
      if (index === -1) return;
      let nextIndex;
      if (event.key === "ArrowRight") {
        nextIndex = (index + 1) % visibleTabs.length;
      } else if (event.key === "ArrowLeft") {
        nextIndex = (index - 1 + visibleTabs.length) % visibleTabs.length;
      } else if (event.key === "Home") {
        nextIndex = 0;
      } else if (event.key === "End") {
        nextIndex = visibleTabs.length - 1;
      } else {
        return;
      }
      event.preventDefault();
      activateConfigTab(visibleTabs[nextIndex].dataset.configTab, {
        focus: true,
      });
    });
  });

  if (configDialog) {
    configDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeConfigDialog();
    });

    configDialog.addEventListener("click", (event) => {
      if (event.target === configDialog) {
        closeConfigDialog();
      }
    });
  }

  if (installButton) {
    installButton.addEventListener("click", () => {
      openInstallDialog();
    });
  }

  installDialogCloseButtons.forEach((button) => {
    button.addEventListener("click", () => {
      closeInstallDialog();
    });
  });

  if (installConfirmButton) {
    installConfirmButton.addEventListener("click", async () => {
      if (!deferredInstallPrompt) {
        closeInstallDialog();
        return;
      }
      const promptEvent = deferredInstallPrompt;
      deferredInstallPrompt = null;
      closeInstallDialog();
      promptEvent.prompt();
      try {
        await promptEvent.userChoice;
      } finally {
        hideInstallButton();
      }
    });
  }

  if (installDialogHideButton) {
    installDialogHideButton.addEventListener("click", () => {
      installPromptHidden = true;
      persistInstallPromptHidden();
      hideInstallButton();
      closeInstallDialog();
    });
  }

  if (installDialog) {
    installDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeInstallDialog();
    });

    installDialog.addEventListener("click", (event) => {
      if (event.target === installDialog) {
        closeInstallDialog();
      }
    });
  }

  if (desktopBannerClose) {
    desktopBannerClose.addEventListener("click", () => {
      try {
        localStorage.setItem(desktopBannerDismissedStorageKey, "true");
      } catch {
        // A full or unavailable localStorage only brings the banner back on
        // the next visit; this page view still hides it.
      }
      root.dataset.desktopBannerDismissed = "true";
    });
  }

  if (filterNav) {
    filterNav.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && document.activeElement?.dataset?.filter) {
        document.activeElement.click();
      }
    });
  }

  if (searchToggle) {
    searchToggle.addEventListener("click", async () => {
      const hasDraftOrQuery = Boolean(currentSearchInputValue() || activeQuery);
      if (!searchOpen && !hasDraftOrQuery) {
        ignoreNextEmptySearchInput = false;
        searchOpen = true;
        renderSearch();
        focusSearchInput();
        return;
      }

      try {
        await clearSearch({ collapseWhenEmpty: true });
      } catch (error) {
        showToast("Failed to clear search", "error");
      }
      if (layoutUsesSidebar()) {
        sidebarSearchButton?.focus();
      }
    });
  }

  if (sidebarSearchButton) {
    sidebarSearchButton.addEventListener("click", () => {
      // Searching from the rail expands the sidebar so the field is visible.
      if (root.dataset.sidebarCollapsed === "true") {
        setSidebarCollapsed(false);
      }
      ignoreNextEmptySearchInput = false;
      searchOpen = true;
      renderSearch();
      searchInput?.focus();
    });
  }

  if (searchForm) {
    searchForm.addEventListener("submit", async (event) => {
      // Subpages render the same field for the shared sidebar but have no
      // feed to filter; let the native GET submit take the user to the feed.
      if (!cardsGrid) return;
      event.preventDefault();
      try {
        await applySearch(currentSearchInputValue(), {
          loadingMessage: "Searching feed…",
        });
      } catch (error) {
        showToast("Failed to search feed", "error");
      }
    });

    // Opening or closing the search animates the bar width; re-fit once the
    // animation settles so the last chip cannot stay under the overflow
    // button.
    searchForm.addEventListener("transitionend", (event) => {
      if (event.propertyName === "max-width") updateFilterOverflow();
    });
  }

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      // The live search runs only on the feed page; elsewhere the field is a
      // plain GET form that submits to it.
      if (!cardsGrid) return;
      if (ignoreNextEmptySearchInput && currentSearchInputValue() === "") {
        ignoreNextEmptySearchInput = false;
        return;
      }
      ignoreNextEmptySearchInput = false;
      scheduleSearch();
    });

    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        clearSearch({ collapseWhenEmpty: true }).catch(() => {
          showToast("Failed to clear search", "error");
        });
        // In the sidebar layout the in-row toggle is hidden; hand focus to
        // the action-row search button instead.
        (layoutUsesSidebar() ? sidebarSearchButton : searchToggle)?.focus();
      }
    });
  }

  // ---------------------------------------------------------------------
  // Keyboard-first navigation (issue #53). The card list uses a roving
  // tabindex so Tab enters the list once; j/k and Home/End move the active
  // card, and o/s act on the focused card (or the open preview). Single-key
  // shortcuts honor the user's enable/remap preferences (WCAG 2.1.4).
  // ---------------------------------------------------------------------
  function visibleCards() {
    if (!cardsGrid) return [];
    return Array.from(
      cardsGrid.querySelectorAll(".item-card:not([data-skeleton])"),
    );
  }

  function focusedCardElement() {
    const element = document.activeElement;
    const card =
      element instanceof Element ? element.closest(".item-card") : null;
    return card && cardsGrid?.contains(card) ? card : null;
  }

  function previewPanelOpen() {
    return Boolean(
      previewPanel && !previewPanel.classList.contains("is-hidden"),
    );
  }

  function applyCardTabStops() {
    const cards = visibleCards();
    if (cards.length === 0) {
      activeCardIndex = 0;
      return;
    }
    activeCardIndex = Math.max(
      0,
      Math.min(activeCardIndex, cards.length - 1),
    );
    cards.forEach((card, index) => {
      card.tabIndex = index === activeCardIndex ? 0 : -1;
      if (!card.hasAttribute("aria-label")) {
        const title = (
          card.querySelector(".item-title a")?.textContent || ""
        ).trim();
        if (title) card.setAttribute("aria-label", title);
      }
    });
  }

  function focusCardAtIndex(index, { openPreview = false } = {}) {
    const cards = visibleCards();
    if (cards.length === 0) return null;
    const targetIndex = Math.max(0, Math.min(index, cards.length - 1));
    activeCardIndex = targetIndex;
    applyCardTabStops();
    const card = cards[targetIndex];
    // The fullscreen mobile preview marks the feed inert; moving the roving
    // stop is fine, but focusing the inert card would silently no-op and
    // leave focus in the preview while the active index moved.
    if (!card.closest("[inert]")) {
      card.focus({ preventScroll: true });
      card.scrollIntoView({ block: "nearest" });
    }
    if (openPreview) {
      const data = cardDataFromCard(card);
      if (data && isHttpUrl(data.url)) {
        rememberVisitedLink(data.url);
        openArticlePreview(data, { trigger: card });
      }
    }
    return card;
  }

  function stepCardFocus(direction) {
    const cards = visibleCards();
    if (cards.length === 0) return;
    const focused = focusedCardElement();
    if (!focused && !previewPanelOpen()) {
      // The first j/k press enters the list at the roving-tab stop instead
      // of skipping the first card.
      focusCardAtIndex(activeCardIndex);
      return;
    }
    let baseIndex = focused ? cards.indexOf(focused) : activeCardIndex;
    if (!focused) {
      const previewIndex = previewCardIndex();
      if (previewIndex >= 0) baseIndex = previewIndex;
    }
    const nextIndex = Math.max(
      0,
      Math.min(cards.length - 1, baseIndex + direction),
    );
    if (nextIndex === baseIndex) return;
    focusCardAtIndex(nextIndex, { openPreview: previewPanelOpen() });
  }

  function openCardFromKeyboard(card) {
    const link = card?.querySelector(".item-title a");
    if (!link) return;
    rememberVisitedLink(link.href);
    if (articlePreviewEnabled) {
      const data = cardDataFromCard(card);
      if (data && isHttpUrl(data.url)) {
        openArticlePreview(data, { trigger: card });
        return;
      }
    }
    window.open(link.href, "_blank", "noopener,noreferrer");
  }

  function openShortcutTarget() {
    const focused = focusedCardElement();
    const previewFocused = previewPanel?.contains(document.activeElement);
    if (
      !focused &&
      (previewFocused ||
        (previewPanelOpen() && document.activeElement === document.body)) &&
      currentPreviewItem
    ) {
      window.open(currentPreviewItem.url, "_blank", "noopener,noreferrer");
      return;
    }
    const card = focused || visibleCards()[activeCardIndex];
    if (card) openCardFromKeyboard(card);
  }

  function saveShortcutTarget() {
    const focused = focusedCardElement();
    const previewFocused = previewPanel?.contains(document.activeElement);
    if (
      !focused &&
      (previewFocused ||
        (previewPanelOpen() && document.activeElement === document.body)) &&
      currentPreviewItem
    ) {
      if (!bookmarksEnabled) {
        showToast("Bookmarks are off - enable them in Settings", "error");
        return;
      }
      toggleCurrentPreviewBookmark();
      return;
    }
    const card = focused || visibleCards()[activeCardIndex];
    if (!card) return;
    if (!bookmarksEnabled) {
      showToast("Bookmarks are off - enable them in Settings", "error");
      return;
    }
    const index = visibleCards().indexOf(card);
    toggleBookmarkFromCard(card);
    if (activeFilter === "saved") {
      focusCardAtIndex(Math.min(index, visibleCards().length - 1));
    }
  }

  function openSearchFromKeyboard() {
    // The field is always on screen with the feed; on subpages it exists only
    // inside the rendered sidebar.
    if (!searchInput || (!cardsGrid && !layoutUsesSidebar())) return;
    searchOpen = true;
    renderSearch();
    focusSearchInput();
  }

  cardsGrid?.addEventListener("focusin", (event) => {
    const card =
      event.target instanceof Element
        ? event.target.closest(".item-card")
        : null;
    if (!card || card.hasAttribute("data-skeleton")) return;
    const index = visibleCards().indexOf(card);
    if (index < 0) return;
    if (index !== activeCardIndex) {
      activeCardIndex = index;
      applyCardTabStops();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.closest("input, textarea, select, [contenteditable='true']"))
    ) {
      return;
    }
    if (document.querySelector("dialog[open]")) return;
    if (!shortcutPreferences.enabled) return;
    if (event.key === "?") {
      event.preventDefault();
      openShortcutsDialog();
      return;
    }
    if (event.key === "/" && !event.shiftKey) {
      event.preventDefault();
      openSearchFromKeyboard();
      return;
    }
    if (event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (key === shortcutPreferences.keys.next.toLowerCase()) {
      event.preventDefault();
      stepCardFocus(1);
      return;
    }
    if (key === shortcutPreferences.keys.prev.toLowerCase()) {
      event.preventDefault();
      stepCardFocus(-1);
      return;
    }
    if (key === shortcutPreferences.keys.open.toLowerCase()) {
      event.preventDefault();
      openShortcutTarget();
      return;
    }
    if (key === shortcutPreferences.keys.save.toLowerCase()) {
      event.preventDefault();
      saveShortcutTarget();
      return;
    }
    if (event.key === "Home" && focusedCardElement()) {
      event.preventDefault();
      focusCardAtIndex(0);
      return;
    }
    if (event.key === "End" && focusedCardElement()) {
      event.preventDefault();
      focusCardAtIndex(visibleCards().length - 1);
    }
  });

  if (viewMoreButton) {
    viewMoreButton.addEventListener("click", async () => {
      if (feedLoading) return;
      viewMoreButton.disabled = true;
      try {
        await fetchItems({
          source: activeFilter,
          query: activeQuery,
          offset: loadedCount,
          append: true,
          loadingMessage: "Loading more items…",
        });
      } catch (error) {
        showToast("Failed to load more items", "error");
      } finally {
        renderFeedBody();
      }
    });
  }

  if (cardsGrid) {
    const isPlainLeftClick = (event) =>
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey;

    cardsGrid.addEventListener("click", (event) => {
      const duplicatesToggle = event.target.closest("[data-duplicates-toggle]");
      if (duplicatesToggle) {
        event.preventDefault();
        const panelId = duplicatesToggle.getAttribute("aria-controls");
        const panel = panelId ? document.getElementById(panelId) : null;
        if (panel) {
          const expanded =
            duplicatesToggle.getAttribute("aria-expanded") === "true";
          duplicatesToggle.setAttribute(
            "aria-expanded",
            expanded ? "false" : "true",
          );
          panel.classList.toggle("is-hidden", expanded);
        }
        return;
      }

      const bookmarkButton = event.target.closest("[data-bookmark-toggle]");
      if (bookmarkButton) {
        event.preventDefault();
        toggleBookmarkFromCard(bookmarkButton.closest(".item-card"));
        return;
      }

      const moreButton = event.target.closest("[data-card-more]");
      if (moreButton) {
        event.preventDefault();
        openCardActionsDialog(moreButton.closest(".item-card"), moreButton);
        return;
      }

      const offlineBadge = event.target.closest("[data-offline-badge]");
      if (offlineBadge) {
        event.preventDefault();
        toggleActionTooltip(offlineBadge);
        return;
      }

      // Duplicate links point at another source's copy of the story; let the
      // anchor navigate instead of opening the survivor's preview.
      if (event.target.closest(".item-duplicate-title")) return;

      const clickedLink = event.target.closest(".item-title a");
      if (clickedLink) {
        rememberVisitedLink(clickedLink.href);
      }

      const card = event.target.closest(".item-card");
      const link = card?.querySelector(".item-title a");
      if (!link) return;
      if (window.getSelection().toString() !== "") return;

      if (articlePreviewEnabled) {
        if (!isPlainLeftClick(event)) return;
        const data = cardDataFromCard(card);
        if (!data || !isHttpUrl(data.url)) return;
        event.preventDefault();
        openArticlePreview(data, { trigger: card });
        return;
      }

      if (event.target.closest("a")) return;
      link.click();
    });
  }

  if (refreshButton) {
    refreshButton.addEventListener("click", async () => {
      await refreshFeedList();
    });
  }

  const installScreenshotVariant = isIPadDevice()
    ? "tablet"
    : isMobileDevice()
      ? "mobile"
      : "desktop";
  installScreenshotMobile?.classList.toggle(
    "is-hidden",
    installScreenshotVariant !== "mobile",
  );
  installScreenshotTablet?.classList.toggle(
    "is-hidden",
    installScreenshotVariant !== "tablet",
  );
  installScreenshotDesktop?.classList.toggle(
    "is-hidden",
    installScreenshotVariant !== "desktop",
  );

  if (!isStandaloneDisplay()) {
    if (isIOSDevice()) {
      installSteps?.classList.remove("is-hidden");
      // No native install prompt on iOS, so there's nothing for the primary
      // button to confirm - keep "Don't show again" as the only footer action.
      installConfirmButton?.classList.add("is-hidden");
      showInstallButton();
    }

    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      deferredInstallPrompt = event;
      showInstallButton();
    });

    window.addEventListener("appinstalled", () => {
      deferredInstallPrompt = null;
      hideInstallButton();
      closeInstallDialog();
    });
  }

  window.addEventListener("offline", () => {
    browserOnline = false;
    hideToast({ onlyKind: "loading" });
    renderConnectionIndicator();
  });

  window.addEventListener("online", () => {
    browserOnline = true;
    renderConnectionIndicator();
    refetchCurrentViewAfterReconnect().catch(() => {});
    flushPendingArchiveDeletes().catch(() => {});
    flushPendingArchiveSaves().catch(() => {});
    refreshArchivedUrls().catch(() => {});
  });

  // Sync is opportunistic: pull when the app becomes visible again, when the
  // network returns, and once at startup. maybeSyncNow throttles pulls so a
  // quick tab switch does not cost a request.
  window.addEventListener("online", maybeSyncNow);
  window.addEventListener("pageshow", maybeSyncNow);
  document.addEventListener("visibilitychange", maybeSyncNow);

  window.addEventListener("storage", (event) => {
    if (event.key !== bookmarksStorageKey) return;
    bookmarks = loadBookmarks();
    applyBookmarkState();
    refreshArchivedUrls().catch(() => {});
    renderFilters();
    if (activeFilter === "saved") {
      renderSavedFeed({ query: activeQuery });
    }
  });

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register(trustedScriptUrl("/service-worker.js"))
        .then((registration) => registration.update().catch(() => {}))
        .catch(() => {});
    });
  }

  updateButton?.addEventListener("click", () => {
    window.location.reload();
  });

  // An installed PWA reopened from the home screen on iOS/iPadOS resumes a
  // frozen page rather than re-running this script, so neither a periodic
  // timer nor "load" alone can see a deploy that happened while it was
  // backgrounded. visibilitychange/pageshow catch the resume itself; the
  // interval is a fallback for long foreground sessions that never trigger
  // either.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    checkForUpdate();
    if (Date.now() - notificationsFetchedAt > notificationsRefreshMs) {
      void loadNotifications({ silent: true });
    }
  });
  window.addEventListener("pageshow", () => checkForUpdate());
  window.setInterval(() => {
    if (document.visibilityState === "visible") checkForUpdate();
  }, updateCheckIntervalMs);

  // Poll for new notifications while the page is in front, so a briefing
  // generated by cron lights the dot and lands at the top of the dropdown
  // without a reload. The endpoint is edge-cached, so this is cheap.
  window.setInterval(() => {
    if (document.visibilityState === "visible") {
      void loadNotifications({ silent: true });
    }
  }, notificationsPollMs);

  applyTheme(themePreference, { persist: false });
  applyUIDensity(uiDensity, { persist: false });
  applyUILayout(uiLayout, { persist: false });

  renderSourcesSettings();
  syncConfigOptions();
  syncDensityOptions();
  syncLayoutOptions();
  syncArticlePreviewOption();
  syncMermaidOption();
  applyMomentumUiState();
  syncShortcutControls();
  applyArticlePreviewEnabledState();
  syncBookmarksOption();
  activateConfigTab("appearance");
  applyVisitedLinkState();
  applyBookmarkState();
  applyPreviewActiveCardState();
  updatePreviewNavigation();
  localizeBriefDates();
  void refreshArchivedUrls();
  // Feed-specific bootstrap only applies where a feed is rendered; the
  // notifications, status, and item pages load app.js for the shared chrome.
  let shouldBootstrapRefetch = false;
  if (cardsGrid) {
    shouldBootstrapRefetch =
      activeFilter === "saved" ||
      activeSort === "momentum" ||
      shouldShowPersonalized() ||
      (activeFilter === "all"
        ? selectedSources.length !== availableSourceKeys().length
        : !selectedSources.includes(activeFilter));
    const filterBeforeVisibility = activeFilter;
    ensureActiveFilterIsVisible();
    if (activeFilter !== filterBeforeVisibility) {
      updateURL();
    }
  }
  renderFilters();
  renderSearch();
  renderFeedBody();
  if (notificationsRoot) {
    void loadNotifications({ silent: true });
  }
  setRefreshButtonLoading(false);
  renderConnectionIndicator();
  dismissBootVeil();
  syncSyncControls();
  maybeSyncNow();
  void flushPendingArchiveDeletes();
  void flushPendingArchiveSaves();

  if (shouldBootstrapRefetch) {
    refetchCurrentView({ loadingMessage: "Loading feed…" }).catch(() => {
      showToast("Failed to load configured sources", "error");
    });
  }

  function hostLabel(rawURL) {
    try {
      const url = new URL(rawURL);
      return url.hostname.replace(/^www\./, "");
    } catch {
      return rawURL;
    }
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeAttr(value) {
    return escapeHtml(value);
  }
})();
