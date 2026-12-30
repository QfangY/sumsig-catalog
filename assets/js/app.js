/* SUMSIG 产品目录 · 主应用 */
import { PdfReader } from "./reader.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  manifest: null,
  groupOf: new Map(), // "group/sheet" -> group
  sheetOf: new Map(), // "group/sheet" -> sheet meta
  tableCache: new Map(),
  searchData: null,
  searchPromise: null,
  current: null,
  reader: null,
  navFilter: "",
  openGroups: new Set(),
  lightbox: { items: [], index: 0 },
};

const KEY = (g, s) => `${g}/${s}`;

/* ------------------------------------------------------------------ 工具 */
function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function debounce(fn, wait) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

function toast(msg) {
  let el = $(".toast");
  if (!el) {
    el = document.createElement("div");
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("show"), 1800);
}

/* -------------------------------------------------------------- 启动 & 树 */
async function boot() {
  renderTreeSkeleton();
  try {
    const res = await fetch("data/manifest.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(res.status);
    state.manifest = await res.json();
  } catch (err) {
    $("#tree").innerHTML = `<div class="tree-empty">目录加载失败<br>请检查 data/manifest.json</div>`;
    return;
  }
  for (const g of state.manifest.groups) {
    for (const s of g.sheets) {
      state.groupOf.set(KEY(g.id, s.id), g);
      state.sheetOf.set(KEY(g.id, s.id), s);
    }
  }
  $("#build-time").textContent = `数据更新于 ${state.manifest.generated}`;
  try {
    const saved = JSON.parse(localStorage.getItem("sumsig.open") || "[]");
    state.openGroups = new Set(Array.isArray(saved) ? saved : []);
  } catch {
    state.openGroups = new Set();
  }
  if (!state.openGroups.size) state.openGroups.add(state.manifest.groups[0]?.id);
  renderTree();
  route();
}

function renderTreeSkeleton() {
  $("#tree").innerHTML = `<div class="sk-tree">${Array.from({ length: 6 }, (_, i) => `<div class="sk sk-row" style="opacity:${1 - i * 0.12}"></div>`).join("")}</div>`;
}

function saveOpen() {
  localStorage.setItem("sumsig.open", JSON.stringify([...state.openGroups]));
}

function renderTree() {
  const tree = $("#tree");
  const q = state.navFilter.trim().toLowerCase();
  const frag = document.createDocumentFragment();
  let shown = 0;

  for (const g of state.manifest.groups) {
    const leaves = g.sheets.filter((s) => !q || s.name.toLowerCase().includes(q));
    if (!leaves.length) continue;
    shown++;

    const wrap = document.createElement("div");
    const open = q ? true : state.openGroups.has(g.id);
    wrap.className = "group" + (open ? " open" : "");
    wrap.dataset.id = g.id;

    wrap.innerHTML = `
      <button class="group-head" type="button" aria-expanded="${open}">
        <span class="g-dot"></span>
        <span class="g-title">${escapeHtml(g.title)}</span>
        <span class="g-count">${g.sheets.length}</span>
        <svg class="g-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
      </button>
      <div class="group-body"><ul></ul></div>`;

    const head = $(".group-head", wrap);
    const body = $(".group-body > ul", wrap);
    head.addEventListener("click", () => {
      if (q) return;
      const isOpen = wrap.classList.toggle("open");
      head.setAttribute("aria-expanded", String(isOpen));
      if (isOpen) state.openGroups.add(g.id);
      else state.openGroups.delete(g.id);
      saveOpen();
    });

    for (const s of leaves) {
      const li = document.createElement("li");
      li.className = "leaf";
      li.dataset.key = KEY(g.id, s.id);
      li.tabIndex = 0;
      const badge = g.kind === "pdf" ? `${s.count} p` : `${s.rows} 项`;
      li.innerHTML = `<span class="l-name" title="${escapeHtml(s.name)}">${escapeHtml(s.name)}</span><span class="l-badge">${badge}</span>`;
      const go = () => {
        const target = g.kind === "pdf" ? `#/p/${g.id}/${s.id}` : `#/t/${g.id}/${s.id}`;
        if (location.hash === target) route();
        else location.hash = target;
      };
      li.addEventListener("click", go);
      li.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          go();
        }
      });
      body.appendChild(li);
    }
    frag.appendChild(wrap);
  }

  tree.replaceChildren();
  if (!shown) {
    tree.innerHTML = `<div class="tree-empty">没有匹配「${escapeHtml(state.navFilter)}」的条目</div>`;
    return;
  }
  tree.appendChild(frag);
  markActive();
}

function markActive() {
  const key = state.current?.key;
  $$(".leaf", $("#tree")).forEach((li) => li.classList.toggle("active", li.dataset.key === key));
  if (!key) return;
  const gid = key.split("/")[0];
  const active = $(`.leaf[data-key="${key}"]`);
  if (active) {
    const group = active.closest(".group");
    if (group && !group.classList.contains("open")) {
      group.classList.add("open");
      state.openGroups.add(gid);
      saveOpen();
    }
    requestAnimationFrame(() => active.scrollIntoView({ block: "nearest" }));
  }
}

/* ------------------------------------------------------------------ 路由 */
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [path, qs] = raw.split("?");
  return { seg: path.split("/").filter(Boolean), params: new URLSearchParams(qs || "") };
}

function route() {
  if (!state.manifest) return;
  const { seg, params } = parseHash();
  const groups = state.manifest.groups;

  if (seg[0] === "p" && seg[1]) {
    const g = groups.find((x) => x.id === seg[1]);
    const s = g?.sheets.find((x) => x.id === seg[2]);
    if (g && s) return showPdf(g, s, Number(params.get("page") || seg[3] || 0));
    return toast("Catalog not found");
  }

  if (seg[0] === "t" && seg[1]) {
    const g = groups.find((x) => x.id === seg[1]);
    const s = g?.sheets.find((x) => x.id === seg[2]);
    if (g && s) return showTable(g, s, Number(params.get("row") ?? -1));
    return toast("未找到该工作表");
  }

  const g = groups[0];
  const s = g?.sheets[0];
  if (g && s) location.replace(`#/t/${g.id}/${s.id}`);
}

/* -------------------------------------------------------------- 面包屑 */
function updateCrumbs(group, sheet, extra) {
  const crumbs = $("#crumbs");
  crumbs.innerHTML = `
    <span class="crumb-group">${escapeHtml(group.title)}</span>
    <span class="crumb-sep">/</span>
    <span class="crumb-leaf">${escapeHtml(sheet.name)}</span>
    ${extra ? `<span class="crumb-sep">/</span><span class="crumb-group">${escapeHtml(extra)}</span>` : ""}`;
}

/* -------------------------------------------------------------- 表格视图 */
function tableSkeleton() {
  return `
    <div class="panel">
      <div class="panel-head">
        <div class="ph-title" style="flex:1">
          <div class="sk" style="height:18px;width:180px"></div>
          <div class="sk" style="height:11px;width:120px;margin-top:8px"></div>
        </div>
      </div>
      <div class="sk-table">
        <div class="sk sk-head"></div>
        ${Array.from({ length: 9 }, () => `<div class="sk sk-line"></div>`).join("")}
      </div>
    </div>`;
}

async function loadTable(groupId, sheetId) {
  const key = KEY(groupId, sheetId);
  if (state.tableCache.has(key)) return state.tableCache.get(key);
  const res = await fetch(`data/tables/${groupId}/${sheetId}.json`);
  if (!res.ok) throw new Error(`加载失败 ${res.status}`);
  const data = await res.json();
  state.tableCache.set(key, data);
  return data;
}

async function showTable(group, sheetMeta, focusRow = -1) {
  const key = KEY(group.id, sheetMeta.id);
  const changed = state.current?.key !== key;
  document.body.classList.remove("pdf-mode");

  if (state.reader) {
    state.reader.destroy();
    state.reader = null;
  }
  state.current = { type: "table", key };
  markActive();
  updateCrumbs(group, sheetMeta);

  if (!changed) {
    if (focusRow >= 0) flashRow(focusRow);
    return;
  }

  const ws = $("#workspace");
  ws.innerHTML = tableSkeleton();
  let data;
  try {
    data = await loadTable(group.id, sheetMeta.id);
  } catch (err) {
    ws.innerHTML = `<div class="panel"><div class="t-empty">表格加载失败：${escapeHtml(err.message)}</div></div>`;
    return;
  }
  if (state.current?.key !== key) return;

  const imgCount = data.rows.reduce((n, r) => n + Object.values(r.i).length, 0);
  const panel = document.createElement("div");
  panel.className = "panel";
  panel.innerHTML = `
    <div class="panel-head">
      <div class="ph-title">
        <h1>${escapeHtml(sheetMeta.name)}</h1>
        <p>
          <span class="tag">${data.rows.length} 项</span>
          ${imgCount ? `<span class="tag">${imgCount} 图</span>` : ""}
          <span>${escapeHtml(group.title)}</span>
        </p>
      </div>
      <div class="ph-tools">
        <label class="table-search">
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4 4"/></svg>
          <input type="search" id="ts-input" placeholder="筛选本表内容" autocomplete="off">
        </label>
        <button class="chip" id="ts-csv" type="button">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0 4-4m-4 4-4-4M4 21h16"/></svg>
          导出 CSV
        </button>
        <button class="chip" id="ts-compact" type="button">紧凑</button>
      </div>
    </div>
    <div class="table-scroll">
      <table class="sheet">
        <thead><tr><th>#</th>${data.columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join("")}</tr></thead>
        <tbody></tbody>
      </table>
    </div>`;
  ws.replaceChildren(panel);

  const tbody = $("tbody", panel);
  const gallery = [];
  const frag = document.createDocumentFragment();

  data.rows.forEach((row, idx) => {
    const tr = document.createElement("tr");
    tr.dataset.row = String(idx);
    const tds = [`<td>${String(idx + 1).padStart(2, "0")}</td>`];
    data.columns.forEach((col, ci) => {
      if (col.image) {
        const imgs = row.i?.[String(ci)] || [];
        if (!imgs.length) {
          tds.push(`<td class="cell-img"><span class="img-none">NO IMG</span></td>`);
          return;
        }
        const start = gallery.length;
        imgs.forEach((src) => gallery.push({ src, caption: row.c[0] || sheetMeta.name }));
        tds.push(
          `<td class="cell-img"><button class="thumb${imgs.length > 1 ? " multi" : ""}" type="button" data-g="${start}" data-count="${imgs.length}" title="点击查看大图"><img src="${imgs[0]}" loading="lazy" alt="${escapeHtml(row.c[0] || "")}"></button></td>`
        );
      } else {
        const cls = ci === 0 ? "cell-name" : "cell-spec";
        tds.push(`<td class="${cls}">${escapeHtml(row.c[ci] || "") || '<span style="color:rgba(18,51,48,.25)">—</span>'}</td>`);
      }
    });
    tr.innerHTML = tds.join("");
    frag.appendChild(tr);
  });
  tbody.appendChild(frag);

  panel._gallery = gallery;

  // 灯箱
  $(".table-scroll", panel).addEventListener("click", (e) => {
    const btn = e.target.closest(".thumb");
    if (!btn) return;
    openLightbox(gallery, Number(btn.dataset.g), sheetMeta.name);
  });

  // 表内筛选
  const filterInput = $("#ts-input", panel);
  filterInput.addEventListener("input", () => {
    const q = filterInput.value.trim().toLowerCase();
    let visible = 0;
    $$("tr", tbody).forEach((tr) => {
      const hit = !q || tr.textContent.toLowerCase().includes(q);
      tr.style.display = hit ? "" : "none";
      if (hit) visible++;
    });
    const tag = $(".ph-title .tag", panel);
    if (tag) tag.textContent = q ? `${visible} / ${data.rows.length} 项` : `${data.rows.length} 项`;
  });

  // 导出 CSV
  $("#ts-csv", panel).addEventListener("click", () => {
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [["序号", ...data.columns.map((c) => c.label)].map(esc).join(",")];
    data.rows.forEach((r, i) => {
      const cells = [i + 1, ...data.columns.map((c, ci) => r.c[ci] || "")];
      lines.push(cells.map(esc).join(","));
    });
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${sheetMeta.name.replace(/[\\/:*?"<>|]/g, "_")}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast("CSV 已导出");
  });

  // 紧凑模式
  $("#ts-compact", panel).addEventListener("click", (e) => {
    const btn = e.currentTarget;
    const on = btn.classList.toggle("on");
    btn.textContent = on ? "宽松" : "紧凑";
    panel.classList.toggle("dense", on);
    $$("tbody td", panel).forEach((td) => (td.style.padding = on ? "4px 14px" : ""));
    $$(".thumb", panel).forEach((t) => (t.style.height = on ? "54px" : ""));
  });

  if (focusRow >= 0) flashRow(focusRow);
}

function flashRow(idx) {
  const tr = $(`tr[data-row="${idx}"]`);
  if (!tr) return;
  tr.scrollIntoView({ block: "center", behavior: "smooth" });
  tr.classList.remove("flash");
  void tr.offsetWidth;
  tr.classList.add("flash");
  setTimeout(() => tr.classList.remove("flash"), 2400);
}

/* ---------------------------------------------------------------- 灯箱 */
function openLightbox(items, index, title) {
  const box = $("#lightbox");
  state.lightbox = { items, index, title };
  $("#lb-img").src = items[index].src;
  $("#lb-img").alt = items[index].caption || title;
  $("#lb-cap").textContent = `${title}${items.length > 1 ? ` · ${index + 1}/${items.length}` : ""}`;
  $("#lb-prev").disabled = items.length <= 1;
  $("#lb-next").disabled = items.length <= 1;
  box.hidden = false;
  document.body.style.overflow = "hidden";
}

function closeLightbox() {
  $("#lightbox").hidden = true;
  document.body.style.overflow = "";
}

function stepLightbox(delta) {
  const { items, index, title } = state.lightbox;
  if (items.length <= 1) return;
  const next = (index + delta + items.length) % items.length;
  state.lightbox.index = next;
  $("#lb-img").src = items[next].src;
  $("#lb-img").alt = items[next].caption || "";
  $("#lb-cap").textContent = `${title} · ${next + 1}/${items.length}`;
}

/* -------------------------------------------------------------- PDF 视图 */
async function showPdf(group, sheetMeta, page = 0) {
  const key = KEY(group.id, sheetMeta.id);
  const changed = state.current?.key !== key;
  document.body.classList.add("pdf-mode");

  if (changed) {
    if (state.reader) {
      state.reader.destroy();
      state.reader = null;
    }
    state.current = { type: "pdf", key };
    markActive();
    updateCrumbs(group, sheetMeta);

    const ws = $("#workspace");
    ws.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div class="ph-title">
            <h1 id="pdf-title">${escapeHtml(sheetMeta.name)}</h1>
            <p><span class="tag">${sheetMeta.count} 页</span><span>${escapeHtml(group.title)}</span></p>
          </div>
          <div class="ph-tools">
            <span class="chip" style="cursor:default">${sheetMeta.w}×${sheetMeta.h}</span>
          </div>
        </div>
        <div class="reader">
          <div class="reader-bar">
            <div class="rb-group">
              <button class="rb-btn" id="rb-prev" type="button" title="Previous page (←)"><svg viewBox="0 0 24 24"><path d="m14 6-6 6 6 6"/></svg></button>
              <div class="page-input"><input id="rb-page" type="text" inputmode="numeric" value="1" aria-label="Page"><span>/ ${sheetMeta.count}</span></div>
              <button class="rb-btn" id="rb-next" type="button" title="Next page (→)"><svg viewBox="0 0 24 24"><path d="m10 6 6 6-6 6"/></svg></button>
            </div>
            <span class="rb-sep"></span>
            <div class="rb-group">
              <button class="rb-btn" id="rb-out" type="button" title="Zoom out (-)">−</button>
              <span class="zoom-label" id="rb-zoom">100%</span>
              <button class="rb-btn" id="rb-in" type="button" title="Zoom in (+)">＋</button>
            </div>
            <span class="rb-sep"></span>
            <div class="rb-group">
              <button class="rb-btn on" id="rb-fitw" type="button" title="Fit width">Fit width</button>
              <button class="rb-btn" id="rb-fitp" type="button" title="Fit page">Fit page</button>
            </div>
            <span class="rb-sep"></span>
            <div class="rb-group">
              <button class="rb-btn" id="rb-thumbs" type="button" title="Thumbnails"><svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/></svg></button>
              <button class="rb-btn" id="rb-find" type="button" title="Search in this catalog"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg></button>
              <button class="rb-btn" id="rb-full" type="button" title="Fullscreen"><svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 15v5h-5M20 9V4h-5M4 15v5h5"/></svg></button>
            </div>
          </div>
          <div class="reader-stage" id="reader-stage"></div>
        </div>
      </div>`;

    let meta;
    try {
      const res = await fetch(`data/pdf/${sheetMeta.id}.json`);
      if (!res.ok) throw new Error(res.status);
      meta = await res.json();
    } catch (err) {
      $("#reader-stage").innerHTML = `<div class="t-empty" style="color:#cfe6e1">Failed to load catalog (${escapeHtml(err.message)})</div>`;
      return;
    }
    if (state.current?.key !== key) return;

    const pageInput = $("#rb-page");
    const zoomLabel = $("#rb-zoom");
    const stage = $("#reader-stage");

    state.reader = new PdfReader(stage, meta, {
      startPage: page || 1,
      onPage: (n) => {
        pageInput.value = String(n);
        history.replaceState(null, "", `#/p/${group.id}/${sheetMeta.id}/${n}`);
        updateCrumbs(group, sheetMeta, `Page ${n}`);
      },
      onZoom: (pct) => {
        zoomLabel.textContent = `${pct}%`;
      },
    });

    const reader = state.reader;
    $("#rb-prev").addEventListener("click", () => reader.goto(reader.current - 1));
    $("#rb-next").addEventListener("click", () => reader.goto(reader.current + 1));
    $("#rb-in").addEventListener("click", () => reader.zoomBy(1.12));
    $("#rb-out").addEventListener("click", () => reader.zoomBy(1 / 1.12));
    $("#rb-fitw").addEventListener("click", (e) => {
      reader.setMode("width");
      $("#rb-fitw").classList.add("on");
      $("#rb-fitp").classList.remove("on");
    });
    $("#rb-fitp").addEventListener("click", (e) => {
      reader.setMode("page");
      $("#rb-fitp").classList.add("on");
      $("#rb-fitw").classList.remove("on");
    });
    $("#rb-thumbs").addEventListener("click", (e) => {
      const open = reader.toggleThumbs();
      e.currentTarget.classList.toggle("on", open);
    });
    $("#rb-find").addEventListener("click", (e) => {
      const open = reader.toggleSearch();
      e.currentTarget.classList.toggle("on", open);
    });
    $("#rb-full").addEventListener("click", () => {
      const el = $(".panel");
      if (!document.fullscreenElement) el.requestFullscreen?.();
      else document.exitFullscreen?.();
    });
    pageInput.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      const n = Number(pageInput.value.replace(/\D/g, ""));
      if (n) reader.goto(n);
      pageInput.blur();
    });
    pageInput.addEventListener("focus", () => pageInput.select());

    updateCrumbs(group, sheetMeta, `Page ${reader.current}`);
  } else if (state.reader && page > 0) {
    state.reader.goto(page);
  }
}

/* -------------------------------------------------------------- 全局搜索 */
async function ensureSearchIndex() {
  if (state.searchData) return state.searchData;
  if (!state.searchPromise) {
    state.searchPromise = fetch("data/search.json")
      .then((r) => r.json())
      .then((d) => {
        state.searchData = d;
        return d;
      })
      .catch(() => {
        state.searchData = { tables: [], pages: [] };
        return state.searchData;
      });
  }
  return state.searchPromise;
}

function snippet(text, q, len = 90) {
  const low = text.toLowerCase();
  const at = low.indexOf(q);
  const start = Math.max(0, at - 34);
  const raw = (start > 0 ? "…" : "") + text.slice(start, start + len) + (at + q.length + len < text.length ? "…" : "");
  const safe = escapeHtml(raw);
  const idx = safe.toLowerCase().indexOf(escapeHtml(q).toLowerCase());
  if (idx < 0) return safe;
  return safe.slice(0, idx) + "<mark>" + safe.slice(idx, idx + escapeHtml(q).length) + "</mark>" + safe.slice(idx + escapeHtml(q).length);
}

const runGlobalSearch = debounce(async (q) => {
  const panel = $("#search-panel");
  if (!q) {
    panel.hidden = true;
    panel.innerHTML = "";
    return;
  }
  panel.hidden = false;
  panel.innerHTML = `<div class="sp-empty">正在检索…</div>`;
  const data = await ensureSearchIndex();
  const low = q.toLowerCase();

  const tables = [];
  for (const t of data.tables) {
    if (t.t.toLowerCase().includes(low)) {
      tables.push(t);
      if (tables.length >= 24) break;
    }
  }
  const pages = [];
  for (const p of data.pages) {
    if (p.t.toLowerCase().includes(low)) {
      pages.push(p);
      if (pages.length >= 16) break;
    }
  }

  if (!tables.length && !pages.length) {
    panel.innerHTML = `<div class="sp-empty">没有找到「${escapeHtml(q)}」</div>`;
    return;
  }

  const groupTitle = (kind) => state.manifest.groups.find((g) => g.kind === kind)?.title || "";
  const pdfGroupTitle = groupTitle("pdf");
  let html = "";
  if (tables.length) {
    html += `<div class="sp-group">产品清单 · ${tables.length}</div>`;
    html += tables
      .map(
        (t, i) => `<button class="sp-item" type="button" data-i="${i}" data-type="t">
          <span class="sp-title">${escapeHtml(t.t.split(" ").slice(0, 2).join(" ") || t.sn)}</span>
          <span class="sp-where">${escapeHtml(t.sn)}</span>
          <span class="sp-snip">${snippet(t.t, q)}</span>
        </button>`
      )
      .join("");
  }
  if (pages.length) {
    html += `<div class="sp-group">Catalog pages · ${pages.length}</div>`;
    html += pages
      .map(
        (p, i) => `<button class="sp-item" type="button" data-i="${i}" data-type="p">
          <span class="sp-title">${escapeHtml(p.pn)} · Page ${p.n}</span>
          <span class="sp-where">${escapeHtml(pdfGroupTitle)}</span>
          <span class="sp-snip">${snippet(p.t || "", q)}</span>
        </button>`
      )
      .join("");
  }
  html += `<div class="sp-foot"><span>Items ${tables.length}</span><span>Pages ${pages.length}</span></div>`;
  panel.innerHTML = html;

  $$(".sp-item", panel).forEach((btn) => {
    btn.addEventListener("click", () => {
      const i = Number(btn.dataset.i);
      if (btn.dataset.type === "t") {
        const t = tables[i];
        location.hash = `#/t/${t.b}/${t.s}?row=${t.r}`;
      } else {
        const p = pages[i];
        location.hash = `#/p/home/${p.p}/${p.n}`;
      }
      panel.hidden = true;
      $("#global-search").value = "";
      $("#global-search").blur();
    });
  });
}, 140);

/* -------------------------------------------------------------- 事件绑定 */
function bindChrome() {
  // 侧边栏筛选
  const navFilter = $("#nav-filter");
  navFilter.addEventListener(
    "input",
    debounce(() => {
      state.navFilter = navFilter.value;
      $("#filter-clear").hidden = !navFilter.value;
      renderTree();
    }, 90)
  );
  $("#filter-clear").addEventListener("click", () => {
    navFilter.value = "";
    state.navFilter = "";
    $("#filter-clear").hidden = true;
    renderTree();
    navFilter.focus();
  });

  // 移动端抽屉
  $("#menu-btn").addEventListener("click", () => $("#app").classList.add("nav-open"));
  $("#sidebar-backdrop").addEventListener("click", () => $("#app").classList.remove("nav-open"));

  // 全局搜索
  const gs = $("#global-search");
  gs.addEventListener("input", () => runGlobalSearch(gs.value.trim()));
  gs.addEventListener("focus", () => {
    if (gs.value.trim()) runGlobalSearch(gs.value.trim());
  });
  gs.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      gs.value = "";
      $("#search-panel").hidden = true;
      gs.blur();
    } else if (e.key === "Enter") {
      const first = $(".sp-item", $("#search-panel"));
      first?.click();
    }
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#search-wrap")) $("#search-panel").hidden = true;
  });
  document.addEventListener("keydown", (e) => {
    const tag = (e.target.tagName || "").toLowerCase();
    if (e.key === "/" && tag !== "input" && tag !== "textarea") {
      e.preventDefault();
      gs.focus();
    }
  });

  // 灯箱
  $("#lb-close").addEventListener("click", closeLightbox);
  $("#lightbox").addEventListener("click", (e) => {
    if (e.target.id === "lightbox") closeLightbox();
  });
  $("#lb-prev").addEventListener("click", () => stepLightbox(-1));
  $("#lb-next").addEventListener("click", () => stepLightbox(1));
  document.addEventListener("keydown", (e) => {
    if ($("#lightbox").hidden) return;
    if (e.key === "Escape") closeLightbox();
    else if (e.key === "ArrowLeft") stepLightbox(-1);
    else if (e.key === "ArrowRight") stepLightbox(1);
  });

  window.addEventListener("hashchange", () => {
    $("#app").classList.remove("nav-open");
    route();
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") $("#app").classList.remove("nav-open");
  });
}

bindChrome();
boot();
