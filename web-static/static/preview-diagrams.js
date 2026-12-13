// Lazy preview renderer: HTML block construction plus the Mermaid/DOMPurify
// diagram path. Dynamically imported by app.js the first time an article
// preview opens, so the main bundle never parses this code on page load.
// Mermaid and DOMPurify themselves are only fetched when a preview actually
// contains a diagram (see loadMermaid/loadPurify).
export function createPreviewDiagrams({
  previewContent,
  isHttpUrl,
  copyText,
  trustedScriptUrl,
  cspNonce,
  root,
  isMermaidEnabled,
}) {
  const mermaidAssetUrl = "/static/mermaid-esm/entry.js?v=1";
  const purifyAssetUrl = "/static/purify.min.js?v=1";
  const mermaidSources = new WeakMap();
  const mermaidRenderTokens = new WeakMap();
  const mermaidContainers = new Set();
  let mermaidLoadPromise = null;
  let purifyLoadPromise = null;
  let mermaidRenderQueue = Promise.resolve();
  let mermaidRenderCount = 0;

  const renderPreviewSegmentMarks = (segment) => {
    let node = document.createTextNode(segment.text);
    const wrappers = [];
    if (segment.code) wrappers.push("code");
    if (segment.em) wrappers.push("em");
    if (segment.strong) wrappers.push("strong");
    for (const tagName of wrappers) {
      const wrapper = document.createElement(tagName);
      wrapper.appendChild(node);
      node = wrapper;
    }
    return node;
  };

  const renderPreviewSegments = (container, segments) => {
    let index = 0;
    while (index < segments.length) {
      const segment = segments[index];
      if (
        !segment ||
        typeof segment.text !== "string" ||
        segment.text === ""
      ) {
        index += 1;
        continue;
      }
      if (!segment.href || !isHttpUrl(segment.href)) {
        container.appendChild(renderPreviewSegmentMarks(segment));
        index += 1;
        continue;
      }

      const anchor = document.createElement("a");
      anchor.href = segment.href;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.referrerPolicy = "no-referrer";
      while (index < segments.length) {
        const current = segments[index];
        if (
          !current ||
          current.href !== segment.href ||
          typeof current.text !== "string" ||
          current.text === ""
        ) {
          break;
        }
        anchor.appendChild(renderPreviewSegmentMarks(current));
        index += 1;
      }
      container.appendChild(anchor);
    }
  };

  const renderPreviewTable = (block) => {
    const rows = Array.isArray(block.rows)
      ? block.rows.filter((row) => Array.isArray(row))
      : [];
    if (rows.length === 0) return null;

    const wrap = document.createElement("div");
    wrap.className = "preview-panel-table-wrap";
    const table = document.createElement("table");
    table.className = "preview-panel-table";
    const appendRow = (parent, cells, tagName) => {
      const row = document.createElement("tr");
      for (const cell of cells) {
        const element = document.createElement(tagName);
        if (tagName === "th") element.scope = "col";
        element.textContent = typeof cell === "string" ? cell : "";
        row.appendChild(element);
      }
      parent.appendChild(row);
    };

    if (block.header === true) {
      const thead = document.createElement("thead");
      appendRow(thead, rows[0], "th");
      table.appendChild(thead);
    }
    const tbody = document.createElement("tbody");
    for (const row of block.header === true ? rows.slice(1) : rows) {
      appendRow(tbody, row, "td");
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  };

  const appendPreviewListGroup = (items, container) => {
    const list = document.createElement("ul");
    list.className = "preview-panel-list-group";
    for (const item of items) {
      const element = document.createElement("li");
      if (Array.isArray(item.segments)) {
        renderPreviewSegments(element, item.segments);
        if (element.childNodes.length === 0) continue;
      } else {
        if (typeof item.text !== "string" || item.text === "") continue;
        element.textContent = item.text;
      }
      list.appendChild(element);
    }
    if (list.childNodes.length > 0) container.appendChild(list);
  };

  const createPreviewCodeCopyButton = (source) => {
    const copyButton = document.createElement("button");
    copyButton.className = "preview-panel-code-copy";
    copyButton.type = "button";
    copyButton.textContent = "Copy";
    copyButton.setAttribute("aria-label", "Copy code");
    copyButton.setAttribute("aria-live", "polite");
    let resetTimer = 0;
    copyButton.addEventListener("click", async () => {
      const copied = await copyText(source);
      copyButton.textContent = copied ? "Copied" : "Copy failed";
      copyButton.classList.toggle("is-copied", copied);
      window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(() => {
        copyButton.textContent = "Copy";
        copyButton.classList.remove("is-copied");
      }, 1600);
    });
    return copyButton;
  };

  function loadMermaid() {
    if (window.mermaid) return Promise.resolve(window.mermaid);
    if (mermaidLoadPromise) return mermaidLoadPromise;
    // The Mermaid build is code-split: entry.js carries the core, and each
    // diagram type is a sibling chunk fetched by Mermaid's own lazy loaders
    // only when a diagram of that type is rendered.
    mermaidLoadPromise = import(trustedScriptUrl(mermaidAssetUrl))
      .then((module) => {
        window.mermaid = module.default;
        return window.mermaid;
      })
      .catch((error) => {
        mermaidLoadPromise = null;
        throw error;
      });
    return mermaidLoadPromise;
  }

  function loadPurify() {
    if (window.DOMPurify) return Promise.resolve(window.DOMPurify);
    if (purifyLoadPromise) return purifyLoadPromise;
    purifyLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = trustedScriptUrl(purifyAssetUrl);
      script.async = true;
      script.addEventListener(
        "load",
        () => {
          if (window.DOMPurify) resolve(window.DOMPurify);
          else reject(new Error("DOMPurify global missing"));
        },
        { once: true },
      );
      script.addEventListener(
        "error",
        () => reject(new Error("DOMPurify failed to load")),
        { once: true },
      );
      document.head.appendChild(script);
    }).catch((error) => {
      purifyLoadPromise = null;
      throw error;
    });
    return purifyLoadPromise;
  }

  function queueMermaidRender(task) {
    const next = mermaidRenderQueue.then(() => task());
    mermaidRenderQueue = next.catch(() => {});
    return next;
  }

  // Mermaid creates a temporary <style> element per diagram and assigns its
  // CSS via innerHTML. A nonce cannot be added through Mermaid's public
  // config, so tag style elements created during the render with the page's
  // CSP nonce; without this the enforced CSP blocks the diagram's theme CSS
  // (and reports a violation while the policy is report-only). Renders are
  // serialized by queueMermaidRender, so only one patch is active at a time.
  async function withCspNonceStyleElements(task) {
    if (!cspNonce) return task();
    const originalCreateElement = document.createElement;
    document.createElement = function (tagName, options) {
      const element = originalCreateElement.call(this, tagName, options);
      if (String(tagName).toLowerCase() === "style") {
        element.setAttribute("nonce", cspNonce);
      }
      return element;
    };
    try {
      return await task();
    } finally {
      document.createElement = originalCreateElement;
    }
  }

  function mermaidThemeConfig() {
    const styles = getComputedStyle(root);
    const token = (name) => styles.getPropertyValue(name).trim();
    return {
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: "base",
      fontFamily: token("--font-ui") || "sans-serif",
      themeVariables: {
        background: token("--surface"),
        primaryColor: token("--surface-raised"),
        primaryTextColor: token("--text"),
        primaryBorderColor: token("--border"),
        lineColor: token("--muted"),
        secondaryColor: token("--accent-soft"),
        tertiaryColor: token("--surface-raised"),
        textColor: token("--text"),
        noteBkgColor: token("--surface-raised"),
        noteTextColor: token("--text"),
        noteBorderColor: token("--border"),
        actorBkg: token("--surface-raised"),
        actorBorder: token("--border"),
        actorTextColor: token("--text"),
        signalColor: token("--text"),
        signalTextColor: token("--text"),
        labelBoxBkgColor: token("--surface-raised"),
        labelBoxBorderColor: token("--border"),
        labelTextColor: token("--text"),
      },
    };
  }

  function sanitizeMermaidSource(source) {
    let cleaned = source.replace(/^\s+/, "");
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(cleaned);
    if (frontmatter && /(^|\n)\s*(config|title)\s*:/.test(frontmatter[1] ?? "")) {
      cleaned = cleaned.slice(frontmatter[0].length);
    }
    // Diagram config can downgrade securityLevel or enable HTML labels;
    // strip every %%{...}%% directive before rendering untrusted source.
    return cleaned.replace(/%%\{[\s\S]*?\}%%/g, "").trim();
  }

  function sanitizeMermaidSvg(svg, purify) {
    if (!purify) throw new Error("sanitizer unavailable");
    const parsed = new DOMParser().parseFromString(svg, "text/html");
    const svgElement = parsed.querySelector("svg");
    if (!svgElement) throw new Error("invalid mermaid svg");

    // DOMPurify's SVG profile drops foreignObject children, which are the
    // HTML labels. Sanitize those separately, then restore them into the
    // sanitized SVG by slot.
    const labelSlots = [];
    svgElement
      .querySelectorAll("foreignObject")
      .forEach((foreignObject, index) => {
        labelSlots.push(
          purify.sanitize(foreignObject.innerHTML, {
            USE_PROFILES: { html: true },
            FORBID_TAGS: [
              "style",
              "link",
              "meta",
              "base",
              "form",
              "input",
              "button",
              "textarea",
              "select",
              "iframe",
              "object",
              "embed",
              "img",
              "picture",
              "source",
              "video",
              "audio",
              "track",
              "canvas",
              "svg",
              "math",
              "template",
              "noscript",
              "foreignobject",
              "use",
              "image",
            ],
            RETURN_DOM_FRAGMENT: true,
          }),
        );
        foreignObject.replaceChildren();
        foreignObject.setAttribute("data-sanitize-slot", String(index));
      });

    const sanitized = purify.sanitize(svgElement.outerHTML, {
      USE_PROFILES: { svg: true, svgFilters: true },
      ADD_TAGS: ["foreignObject"],
    });
    const cleanedDoc = new DOMParser().parseFromString(sanitized, "text/html");
    const cleanedSvg = cleanedDoc.querySelector("svg");
    if (!cleanedSvg) throw new Error("invalid sanitized svg");
    cleanedSvg
      .querySelectorAll("foreignObject[data-sanitize-slot]")
      .forEach((foreignObject) => {
        const slot = Number(foreignObject.getAttribute("data-sanitize-slot"));
        const fragment = labelSlots[slot];
        foreignObject.removeAttribute("data-sanitize-slot");
        if (fragment?.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
        foreignObject.replaceChildren(...fragment.childNodes);
      });
    cleanedSvg.querySelectorAll("script").forEach((node) => node.remove());
    cleanedSvg.querySelectorAll("style").forEach((styleNode) => {
      const css = styleNode.textContent ?? "";
      if (
        /@import/i.test(css) ||
        /url\s*\(\s*['"]?(?:https?:|\/\/|data:text\/html)/i.test(css)
      ) {
        styleNode.remove();
      } else if (cspNonce) {
        // The sanitized SVG is inserted as DOM nodes (not via innerHTML), so
        // the nonce travels with it and satisfies the CSP's style-src-elem.
        styleNode.setAttribute("nonce", cspNonce);
      }
    });
    return cleanedSvg;
  }

  function trackMermaidContainer(container, source) {
    mermaidSources.set(container, source);
    for (const existing of mermaidContainers) {
      if (!existing.isConnected) mermaidContainers.delete(existing);
    }
    mermaidContainers.add(container);
  }

  async function renderMermaidDiagram(container, source) {
    const token = (mermaidRenderTokens.get(container) ?? 0) + 1;
    mermaidRenderTokens.set(container, token);
    let renderId = "";
    if (container.dataset.mermaidState !== "ready") {
      container.dataset.mermaidState = "loading";
    }
    try {
      const [mermaid, purify] = await Promise.all([
        loadMermaid(),
        loadPurify(),
      ]);
      await queueMermaidRender(() =>
        withCspNonceStyleElements(async () => {
          if (mermaidRenderTokens.get(container) !== token) return;
          mermaid.initialize(mermaidThemeConfig());
          renderId = `preview-mermaid-${++mermaidRenderCount}`;
          const { svg } = await mermaid.render(
            renderId,
            sanitizeMermaidSource(source),
          );
          if (mermaidRenderTokens.get(container) !== token) return;
          const svgElement = sanitizeMermaidSvg(svg, purify);
          container.replaceChildren(document.importNode(svgElement, true));
          container.dataset.mermaidState = "ready";
        }),
      );
    } catch {
      if (mermaidRenderTokens.get(container) !== token) return;
      if (renderId) document.getElementById(renderId)?.remove();
      container.dataset.mermaidState = "error";
      container.replaceChildren();
      const message = document.createElement("p");
      message.className = "preview-panel-mermaid-status";
      message.textContent =
        "Diagram could not be rendered. Use Source to read it.";
      container.appendChild(message);
    }
  }

  function rerenderMermaidDiagrams() {
    if (!isMermaidEnabled() || !window.mermaid || mermaidContainers.size === 0) {
      return;
    }
    for (const container of Array.from(mermaidContainers)) {
      if (!container.isConnected) {
        mermaidContainers.delete(container);
        continue;
      }
      if (container.dataset.mermaidState !== "ready") continue;
      const source = mermaidSources.get(container);
      if (source !== undefined) {
        void renderMermaidDiagram(container, source);
      }
    }
  }

  const mermaidObserver =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              mermaidObserver.unobserve(entry.target);
              const source = mermaidSources.get(entry.target);
              if (source !== undefined) {
                void renderMermaidDiagram(entry.target, source);
              }
            }
          },
          { rootMargin: "240px 0px" },
        )
      : null;

  const renderPreviewMermaidBlock = (block, container) => {
    const wrapper = document.createElement("div");
    wrapper.className = "preview-panel-code preview-panel-code--mermaid";

    const header = document.createElement("div");
    header.className = "preview-panel-code-header";

    const label = document.createElement("span");
    label.className = "preview-panel-code-language";
    label.textContent = "mermaid";
    header.appendChild(label);

    const actions = document.createElement("span");
    actions.className = "preview-panel-code-actions";

    const sourceButton = document.createElement("button");
    sourceButton.className = "preview-panel-code-source";
    sourceButton.type = "button";
    sourceButton.textContent = "Source";
    sourceButton.setAttribute("aria-pressed", "false");
    sourceButton.setAttribute("aria-label", "Show Mermaid source");
    actions.appendChild(sourceButton);
    actions.appendChild(createPreviewCodeCopyButton(block.text));
    header.appendChild(actions);

    const diagram = document.createElement("div");
    diagram.className = "preview-panel-mermaid";
    diagram.dataset.mermaidState = "pending";
    const status = document.createElement("p");
    status.className = "preview-panel-mermaid-status";
    status.textContent = "Rendering diagram…";
    diagram.appendChild(status);

    const sourceWrap = document.createElement("div");
    sourceWrap.className = "preview-panel-mermaid-source is-hidden";
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = block.text;
    pre.appendChild(code);
    sourceWrap.appendChild(pre);

    sourceButton.addEventListener("click", () => {
      const showingSource =
        sourceButton.getAttribute("aria-pressed") === "true";
      sourceButton.setAttribute("aria-pressed", String(!showingSource));
      sourceButton.setAttribute(
        "aria-label",
        showingSource ? "Show Mermaid diagram" : "Show Mermaid source",
      );
      sourceWrap.classList.toggle("is-hidden", showingSource);
      diagram.classList.toggle("is-hidden", !showingSource);
    });

    wrapper.append(header, diagram, sourceWrap);
    container.appendChild(wrapper);

    trackMermaidContainer(diagram, block.text);
    if (mermaidObserver) {
      mermaidObserver.observe(diagram);
    } else {
      void renderMermaidDiagram(diagram, block.text);
    }
  };

  const renderPreviewCodeBlock = (block, container) => {
    if (block.language === "mermaid" && isMermaidEnabled()) {
      renderPreviewMermaidBlock(block, container);
      return;
    }

    const wrapper = document.createElement("div");
    wrapper.className = "preview-panel-code";

    const header = document.createElement("div");
    header.className = "preview-panel-code-header";

    const language =
      typeof block.language === "string" ? block.language.trim() : "";
    if (language !== "") {
      const label = document.createElement("span");
      label.className = "preview-panel-code-language";
      label.textContent = language;
      header.appendChild(label);
    }

    const actions = document.createElement("span");
    actions.className = "preview-panel-code-actions";
    actions.appendChild(createPreviewCodeCopyButton(block.text));
    header.appendChild(actions);

    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = block.text;
    pre.appendChild(code);

    wrapper.append(header, pre);
    container.appendChild(wrapper);
  };

  const renderPreviewBlocks = (blocks, container = previewContent) => {
    if (!container) return;
    // Only the article body owns the preview's Mermaid lifecycle; the
    // summary section renders into its own container without clearing it.
    if (container === previewContent) reset();
    container.replaceChildren();
    for (let index = 0; index < blocks.length; index += 1) {
      const block = blocks[index];
      if (!block || typeof block !== "object") continue;
      if (block.type === "image") {
        if (typeof block.src !== "string" || !isHttpUrl(block.src)) continue;
        const figure = document.createElement("figure");
        figure.className = "preview-panel-figure";
        const image = document.createElement("img");
        image.className = "preview-panel-image";
        image.alt = typeof block.alt === "string" ? block.alt : "";
        image.loading = "lazy";
        image.decoding = "async";
        if (
          Number.isFinite(block.width) &&
          Number.isFinite(block.height) &&
          block.width > 0 &&
          block.height > 0
        ) {
          image.setAttribute("width", String(Math.round(block.width)));
          image.setAttribute("height", String(Math.round(block.height)));
        }
        // Server-validated public http(s) URLs only; direct loading is
        // intentional (no image proxy). No-referrer keeps the article URL out
        // of the image request.
        image.referrerPolicy = "no-referrer";
        image.addEventListener("load", () => {
          if (
            image.naturalWidth > 0 &&
            image.naturalWidth < 32 &&
            image.naturalHeight < 32
          ) {
            figure.remove();
          }
        }, { once: true });
        image.addEventListener("error", () => figure.remove(), { once: true });
        image.src = block.src;
        figure.appendChild(image);
        const caption =
          typeof block.caption === "string" ? block.caption.trim() : "";
        if (caption !== "") {
          const figcaption = document.createElement("figcaption");
          figcaption.className = "preview-panel-caption";
          figcaption.textContent = caption;
          figure.appendChild(figcaption);
        }
        container.appendChild(figure);
        continue;
      }
      if (block.type === "table") {
        const table = renderPreviewTable(block);
        if (table) container.appendChild(table);
        continue;
      }

      if (block.type === "list") {
        const items = [block];
        while (
          index + 1 < blocks.length &&
          blocks[index + 1]?.type === "list"
        ) {
          index += 1;
          items.push(blocks[index]);
        }
        appendPreviewListGroup(items, container);
        continue;
      }

      if (block.type === "code") {
        if (typeof block.text !== "string" || block.text === "") continue;
        renderPreviewCodeBlock(block, container);
        continue;
      }

      const tagName =
        block.type === "heading"
          ? "h3"
          : block.type === "quote"
            ? "blockquote"
            : "p";
      const element = document.createElement(tagName);
      if (Array.isArray(block.segments)) {
        renderPreviewSegments(element, block.segments);
        if (element.childNodes.length === 0) continue;
      } else {
        if (typeof block.text !== "string" || block.text === "") continue;
        element.textContent = block.text;
      }
      container.appendChild(element);
    }
  };

  // Drop references to preview-scoped containers. The container->source and
  // container->token maps are WeakMaps, so detached diagrams release their
  // state on their own; this Set is the only strong reference to clear.
  function reset() {
    mermaidContainers.clear();
  }

  return { renderPreviewBlocks, rerenderMermaidDiagrams, reset };
}
