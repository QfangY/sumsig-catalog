/* PDF 图册阅读器：逐页图片、虚拟加载、缩放平移、缩略图与页内检索 */

const PAD_Y = 82;

function pageSrc(id, n) {
  return `media/pdf/${id}/${String(n).padStart(3, "0")}.webp`;
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

export class PdfReader {
  constructor(stage, meta, opts = {}) {
    this.stage = stage;
    this.meta = meta;
    this.opts = opts;
    this.zoom = 1;
    this.mode = "width";
    this.current = 1;
    this.loaded = new Set();
    this.thumbsBuilt = false;
    this.hintTimer = null;
    this.render();
    this.bind();
    this.observe();
    if (opts.startPage && opts.startPage > 1) {
      requestAnimationFrame(() => this.goto(opts.startPage, false));
    }
  }

  destroy() {
    if (this.observer) this.observer.disconnect();
    if (this.resizeObs) this.resizeObs.disconnect();
    window.removeEventListener("keydown", this.onKey);
    clearTimeout(this.hintTimer);
    clearTimeout(this.idleTimer);
    this.wrap?.remove();
    this.stage.replaceChildren();
  }

  // ---------------------------------------------------------------- 构建
  render() {
    const { pages } = this.meta;
    const first = pages[0] || { w: 960, h: 540 };

    const wrap = document.createElement("div");
    wrap.className = "stage-wrap";
    this.stage.parentElement.insertBefore(wrap, this.stage);
    wrap.appendChild(this.stage);
    wrap.insertAdjacentHTML(
      "beforeend",
      `
      <div class="thumbs-panel" id="thumbs" aria-hidden="true"></div>
      <div class="pg-search" id="pgsearch">
        <div class="pg-search-box">
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4 4"/></svg>
          <input type="search" id="pgs-input" placeholder="Search text in this catalog…" autocomplete="off">
        </div>
        <div class="pg-search-list" id="pgs-list"></div>
      </div>
      <div class="reader-hud idle" id="hud">
        <span class="hud-tip" id="hud-tip">Ctrl + scroll to zoom · Drag to pan · ← → pages · T thumbs · F search</span>
        <span class="hud-page" id="hud-page">1 / 1</span>
        <span class="hud-zoom" id="hud-zoom">100%</span>
      </div>`
    );
    this.wrap = wrap;
    this.stage.innerHTML = `<div class="pages" id="pages"></div>`;

    this.pagesEl = this.stage.querySelector("#pages");
    this.thumbsEl = wrap.querySelector("#thumbs");
    this.hudEl = wrap.querySelector("#hud");
    this.hudPage = wrap.querySelector("#hud-page");
    this.hudZoom = wrap.querySelector("#hud-zoom");
    this.hudTip = wrap.querySelector("#hud-tip");
    this.searchEl = wrap.querySelector("#pgsearch");
    this.pgsInput = wrap.querySelector("#pgs-input");
    this.pgsList = wrap.querySelector("#pgs-list");

    const frag = document.createDocumentFragment();
    for (const p of pages) {
      const el = document.createElement("div");
      el.className = "pg";
      el.dataset.n = String(p.n);
      el.style.aspectRatio = `${p.w} / ${p.h}`;
      el.innerHTML = `<div class="pg-ph"></div><span class="pg-no">${p.n}</span>`;
      frag.appendChild(el);
    }
    this.pagesEl.appendChild(frag);
    this.pageEls = [...this.pagesEl.children];
    this.ratio = first.h / first.w;

    this.applyZoom();
    this.syncHud();
    this.hintTimer = setTimeout(() => this.hudTip?.classList.add("hide"), 9000);
    this.idleTimer = setTimeout(() => this.hudEl?.classList.add("idle"), 2600);
  }

  bind() {
    this.onScroll = () => this.trackCurrent();
    this.stage.addEventListener("scroll", this.onScroll, { passive: true });

    this.resizeObs = new ResizeObserver(() => {
      if (this.mode === "custom") return;
      const w = this.stage.clientWidth;
      if (w === this.lastWidth) return;
      this.lastWidth = w;
      requestAnimationFrame(() => {
        if (this.mode !== "custom") this.applyZoom(true);
      });
    });
    this.resizeObs.observe(this.stage);

    // Ctrl + 滚轮缩放；普通滚轮保持滚动翻页
    this.stage.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        this.setZoom(this.zoom * (e.deltaY > 0 ? 0.9 : 1.1), e);
      },
      { passive: false }
    );

    // 鼠标移动时浮出页码 / 缩放提示
    this.stage.addEventListener("pointermove", () => this.showHud(), { passive: true });

    // 拖拽平移
    let drag = null;
    this.stage.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, sl: this.stage.scrollLeft, st: this.stage.scrollTop };
      this.stage.classList.add("dragging");
      this.stage.setPointerCapture(e.pointerId);
    });
    this.stage.addEventListener("pointermove", (e) => {
      if (!drag) return;
      this.stage.scrollLeft = drag.sl - (e.clientX - drag.x);
      this.stage.scrollTop = drag.st - (e.clientY - drag.y);
    });
    const endDrag = () => {
      drag = null;
      this.stage.classList.remove("dragging");
    };
    this.stage.addEventListener("pointerup", endDrag);
    this.stage.addEventListener("pointercancel", endDrag);

    // 双击缩放
    this.pagesEl.addEventListener("dblclick", (e) => {
      if (e.target.closest("img")) this.setZoom(this.zoom > 1.2 ? 1 : 1.8, e);
    });

    // 键盘
    this.onKey = (e) => {
      const tag = (e.target.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || e.target.isContentEditable) return;
      if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        this.goto(this.current + 1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        this.goto(this.current - 1);
      } else if (e.key === "Home") {
        e.preventDefault();
        this.goto(1);
      } else if (e.key === "End") {
        e.preventDefault();
        this.goto(this.meta.count);
      } else if (e.key === "+" || e.key === "=") {
        this.setZoom(this.zoom * 1.15);
      } else if (e.key === "-") {
        this.setZoom(this.zoom / 1.15);
      } else if (e.key === "0") {
        this.setMode("width");
      } else if (e.key === "t" || e.key === "T") {
        this.toggleThumbs();
      } else if (e.key === "f" || e.key === "F") {
        this.toggleSearch();
      }
    };
    window.addEventListener("keydown", this.onKey);

    // 页内检索
    this.pgsInput.addEventListener("input", () => this.runSearch());
    this.pgsInput.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.closeSearch();
    });
  }

  showHud() {
    if (!this.hudEl) return;
    this.hudEl.classList.remove("idle");
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.hudEl.classList.add("idle"), 2600);
  }

  syncHud() {
    if (this.hudPage) this.hudPage.textContent = `${this.current} / ${this.meta.count}`;
    if (this.hudZoom && this.width) {
      this.hudZoom.textContent = `${Math.round((this.width / this.fitWidth()) * 100)}%`;
    }
  }

  observe() {
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (!en.isIntersecting) continue;
          const el = en.target;
          if (el.classList.contains("loaded")) continue;
          this.load(el);
        }
      },
      { root: this.stage, rootMargin: "1600px 0px" }
    );
    this.pageEls.forEach((el) => this.observer.observe(el));
  }

  load(el) {
    const n = Number(el.dataset.n);
    if (this.loaded.has(n)) return;
    this.loaded.add(n);
    const img = new Image();
    img.decoding = "async";
    img.alt = `${this.meta.name} · Page ${n}`;
    img.draggable = false;
    img.onload = () => {
      el.appendChild(img);
      requestAnimationFrame(() => el.classList.add("loaded"));
    };
    img.onerror = () => {
      el.classList.add("loaded");
      el.innerHTML = `<div class="pg-ph" style="position:static;display:grid;place-items:center;height:100%;font-size:12px;color:#6b8683">Page ${n} failed to load</div>`;
    };
    img.src = pageSrc(this.meta.id, n);
  }

  // ---------------------------------------------------------------- 缩放
  fitWidth() {
    const pad = this.stage.clientWidth > 980 ? 48 : 32;
    return clamp(this.stage.clientWidth - pad, 200, 1500);
  }

  fitPage() {
    const h = this.stage.clientHeight - PAD_Y;
    const first = this.meta.pages[0] || { w: 960, h: 540 };
    return clamp(h * (first.w / first.h), 160, 2400);
  }

  applyZoom(keep = false) {
    const base = this.mode === "page" ? this.fitPage() : this.fitWidth();
    const w = clamp(base * this.zoom, this.fitWidth(), 4200); // 最窄不小于适应宽度
    const anchor = keep ? this.viewportAnchor() : null;
    this.pagesEl.style.setProperty("--pg-w", `${w}px`);
    this.width = w;
    this.buildOffsets();
    if (anchor) this.restoreAnchor(anchor);
    this.syncHud();
    this.opts.onZoom?.(Math.round((w / this.fitWidth()) * 100));
  }

  /** 预计算每页顶部位置，滚动时二分定位当前页，避免遍历上千个节点 */
  buildOffsets() {
    const pages = this.meta.pages;
    const gap = 18;
    const padTop = 22;
    const arr = new Float64Array(pages.length);
    let y = padTop;
    for (let i = 0; i < pages.length; i++) {
      arr[i] = y;
      y += this.width * (pages[i].h / pages[i].w) + gap;
    }
    this.offsets = arr;
  }

  viewportAnchor() {
    const el = this.pageEls[this.current - 1];
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const stageRect = this.stage.getBoundingClientRect();
    return { n: this.current, ratio: (stageRect.top - rect.top) / rect.height };
  }

  restoreAnchor(a) {
    const el = this.pageEls[a.n - 1];
    if (!el) return;
    const stageRect = this.stage.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    const delta = rect.top - stageRect.top + a.ratio * rect.height;
    this.stage.scrollTop += delta;
  }

  setZoom(z, event) {
    const prev = this.zoom;
    const next = clamp(z, 1, 4); // 只允许放大，最小为适应宽度的 100%
    if (next === prev) return;
    this.zoom = next;
    this.mode = next === 1 ? "width" : "custom";
    this.applyZoom(true);
    if (event) {
      const rect = this.stage.getBoundingClientRect();
      this.stage.scrollLeft += (event.clientX - rect.left - this.stage.clientWidth / 2) * (this.zoom / prev - 1);
      this.stage.scrollTop += (event.clientY - rect.top - this.stage.clientHeight / 2) * (this.zoom / prev - 1);
    }
    this.opts.onZoom?.(Math.round(this.zoom * 100));
  }

  zoomBy(f) {
    this.setZoom(this.zoom * f);
  }

  setMode(mode) {
    this.mode = mode;
    this.zoom = 1;
    this.applyZoom(true);
    if (mode === "page") this.goto(this.current, false);
  }

  // ---------------------------------------------------------------- 导航
  goto(n, smooth = true) {
    const target = clamp(n, 1, this.meta.count);
    const el = this.pageEls[target - 1];
    if (!el) return;
    const stageRect = this.stage.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    this.stage.scrollTo({
      top: this.stage.scrollTop + rect.top - stageRect.top - 10,
      behavior: smooth ? "smooth" : "auto",
    });
    this.current = target;
    this.opts.onPage?.(target);
    this.syncHud();
    if (this.thumbsBuilt) this.syncThumb(target);
  }

  trackCurrent() {
    if (!this.offsets) return;
    const st = this.stage.scrollTop + 60;
    let lo = 0;
    let hi = this.meta.pages.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.offsets[mid] <= st) lo = mid;
      else hi = mid - 1;
    }
    const best = lo + 1;
    if (best !== this.current) {
      this.current = best;
      this.opts.onPage?.(best);
      this.syncHud();
      if (this.thumbsBuilt) this.syncThumb(best);
    }
  }

  // ---------------------------------------------------------------- 缩略图
  toggleThumbs() {
    const panel = this.thumbsEl;
    const open = panel.classList.toggle("open");
    panel.setAttribute("aria-hidden", String(!open));
    if (open && !this.thumbsBuilt) this.buildThumbs();
    if (open) this.syncThumb(this.current);
    return open;
  }

  buildThumbs() {
    this.thumbsBuilt = true;
    const frag = document.createDocumentFragment();
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (!en.isIntersecting) continue;
          const btn = en.target;
          const n = Number(btn.dataset.n);
          if (!btn.dataset.done) {
            btn.dataset.done = "1";
            const img = new Image();
            img.alt = `Page ${n}`;
            img.src = pageSrc(this.meta.id, n);
            btn.prepend(img);
          }
          io.unobserve(btn);
        }
      },
      { root: this.thumbsEl, rootMargin: "600px" }
    );
    for (const p of this.meta.pages) {
      const btn = document.createElement("button");
      btn.className = "thumb-btn";
      btn.type = "button";
      btn.dataset.n = String(p.n);
      btn.style.aspectRatio = `${p.w} / ${p.h}`;
      btn.innerHTML = `<span>${p.n}</span>`;
      btn.addEventListener("click", () => {
        this.goto(p.n);
        if (window.innerWidth < 860) this.toggleThumbs();
      });
      io.observe(btn);
      frag.appendChild(btn);
    }
    this.thumbsEl.appendChild(frag);
  }

  syncThumb(n) {
    const btns = this.thumbsEl.querySelectorAll(".thumb-btn");
    btns.forEach((b) => b.classList.toggle("active", Number(b.dataset.n) === n));
    const active = this.thumbsEl.querySelector(".thumb-btn.active");
    if (active) {
      const top = active.offsetTop;
      const h = this.thumbsEl.clientHeight;
      if (top < this.thumbsEl.scrollTop || top > this.thumbsEl.scrollTop + h - 90) {
        this.thumbsEl.scrollTop = top - h / 2;
      }
    }
  }

  // ---------------------------------------------------------------- 页内检索
  openSearch() {
    this.searchEl.classList.add("open");
    this.pgsInput.focus();
    this.hudTip?.classList.add("hide");
  }

  closeSearch() {
    this.searchEl.classList.remove("open");
  }

  toggleSearch() {
    if (this.searchEl.classList.contains("open")) this.closeSearch();
    else this.openSearch();
    return this.searchEl.classList.contains("open");
  }

  runSearch() {
    const q = this.pgsInput.value.trim().toLowerCase();
    if (!q) {
      this.pgsList.innerHTML = `<div class="pg-search-empty">Type a keyword to search this catalog</div>`;
      return;
    }
    const hits = [];
    for (const p of this.meta.pages) {
      const t = (p.t || "").toLowerCase();
      const at = t.indexOf(q);
      if (at >= 0) {
        const start = Math.max(0, at - 26);
        const snip = (p.t || "").slice(start, start + 96);
        hits.push({ n: p.n, snip: (start > 0 ? "…" : "") + snip + "…" });
      }
      if (hits.length >= 60) break;
    }
    if (!hits.length) {
      this.pgsList.innerHTML = `<div class="pg-search-empty">No match for “${escapeHtml(q)}”</div>`;
      return;
    }
    this.pgsList.innerHTML = hits
      .map(
        (h) =>
          `<button class="pg-search-item" data-n="${h.n}"><b>P${h.n}</b><span>${highlight(h.snip, q)}</span></button>`
      )
      .join("");
    this.pgsList.querySelectorAll(".pg-search-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const n = Number(btn.dataset.n);
        this.goto(n);
        const el = this.pageEls[n - 1];
        el?.classList.add("hit");
        setTimeout(() => el?.classList.remove("hit"), 1800);
      });
    });
  }
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function highlight(text, q) {
  const safe = escapeHtml(text);
  const i = safe.toLowerCase().indexOf(q);
  if (i < 0) return safe;
  return safe.slice(0, i) + "<mark>" + safe.slice(i, i + q.length) + "</mark>" + safe.slice(i + q.length);
}
