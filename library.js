// library.js (loaded lazily: only when the visitor opens the Library or Saved view)
import { db, collection, getDocs, doc, setDoc, deleteDoc, serverTimestamp } from "./firebase-config.js";
import { fetchPublicCollections } from "./js/public-image-loader.js";
import { getArticleImageUrl, getStoryUrl } from "./schema-validator.js";
import { getCachedAuthUser } from "./js/auth-system.js";
import { openAuthModal } from "./js/auth-ui.js";
import { filterAndSortChapters, prefetchBookPage, saveBookChapterListCache } from "./js/book-data.js";
import { getBookChapterIds } from "./book-data.js";
import { isExcludedPublicRecord, isPubliclyPublished } from "./js/public-status.js";
import { formatCategoryDisplayName } from "./js/category-store.js";
import { FALLBACK_ARTICLE_ITEMS, FALLBACK_ARTICLES, FALLBACK_BOOKS } from "./fallback-data.js";
import {
  migrateLocalSavesToFirestore,
  removeLocalSavedItem,
  removeSavedItemFromFirestore,
  resolveSavedLibraryItems
} from "./js/saved-items.js";

const MAX_BOOKS = 6, MAX_PAPERS = 5;
const CACHE_KEY = "nuqtha:library:v5", CACHE_MS = 5 * 60 * 1000;
let pendingLibraryDestination = "";
let currentLibraryTab = "3d"; // "3d" or "my-library"
let activeMountRoot = null;

function isValidShelfBook(book) {
  if (!book || book.visible !== true || !isPubliclyPublished(book) || isExcludedPublicRecord(book)) {
    return false;
  }
  const title = String(book.title || book.bookTitle || book.bookName || "").trim();
  return Boolean(title && !/^(?:untitled(?:\s+book)?|no title|തലക്കെട്ടില്ല(?:\s*\(untitled\))?)$/i.test(title));
}

window.addEventListener("nuqtha_auth_changed", (event) => {
  if (event.detail?.user) {
    void migrateLocalSavesToAccount(event.detail.user.uid);
    if (activeMountRoot && currentLibraryTab === "my-library") {
      void renderMyLibrary(activeMountRoot);
    }
  }
  if (!pendingLibraryDestination || !event.detail?.user) return;
  const destination = pendingLibraryDestination;
  pendingLibraryDestination = "";
  window.location.assign(destination);
});

window.addEventListener("nuqtha:auth-modal-closed", () => {
  if (!getCachedAuthUser()) pendingLibraryDestination = "";
});

async function migrateLocalSavesToAccount(uid) {
  try {
    let articles = FALLBACK_ARTICLES || [];
    let books = FALLBACK_BOOKS || [];
    try {
      const collections = await fetchPublicCollections();
      if (Array.isArray(collections?.articles) && collections.articles.length > 0) articles = collections.articles;
      if (Array.isArray(collections?.books) && collections.books.length > 0) books = collections.books;
    } catch (_) {}
    await migrateLocalSavesToFirestore({
      db,
      doc,
      setDoc,
      serverTimestamp,
      uid,
      articles,
      books,
      getImageUrl: getArticleImageUrl
    });
  } catch (err) {
    console.warn("[Library] Migration of local saves failed:", err);
  }
}

const articleUrl = (a) => {
  if (typeof a === "object" && a !== null) {
    try {
      const u = getStoryUrl(a);
      if (u) return u;
    } catch (_) {}
    return `/article.html?id=${encodeURIComponent(a.itemId || a.id || "")}`;
  }
  return `/article.html?id=${encodeURIComponent(a)}`;
};

const COLORS = ["#7b2d26", "#2f4a3a", "#2d3e5c", "#5c3a21", "#6b2f4f", "#8a6a2a"];
const ROT = [-4, 2.5, -2, 3.5, -2.5];

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const lite = reduced || (navigator.deviceMemory && navigator.deviceMemory <= 2) ||
  (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 3);
const D = (n) => (reduced ? 1 : n);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const hash = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
const safeColor = (c, i) => (/^#[0-9a-f]{6}$/i.test(c || "") ? c : COLORS[i % COLORS.length]);
const warmBookPage = (book) => {
  const slug = book.slug || book.bookSlug || book.id;
  prefetchBookPage({ ...book, slug: slug || book.slug || book.id }, book.contents?.length || 0);
};

/* ---------- data loading for 3d library ---------- */
async function loadData() {
  try {
    const c = JSON.parse(sessionStorage.getItem(CACHE_KEY));
    if (c && Date.now() - c.t < CACHE_MS && Array.isArray(c.d?.books) && Array.isArray(c.d?.papers)) {
      return {
        books: c.d.books.filter(isValidShelfBook),
        papers: c.d.papers.filter(a => a && !isExcludedPublicRecord(a))
      };
    }
  } catch (error) {
    console.warn("[Library] Could not restore session cache.", error);
  }

  const { books: allBooks, articles: allArticles } = await fetchPublicCollections();
  const visibleBooks = allBooks.filter(isValidShelfBook);
  const bookChapterIds = getBookChapterIds([...visibleBooks, ...allBooks]);
  const isChapterOrBookPaper = (a) =>
    !a ||
    isExcludedPublicRecord(a) ||
    bookChapterIds.has(a.id) ||
    a.isBook === true ||
    ["BOOK", "FREE", "PREMIUM", "CHAPTER"].includes(String(a.type || "").trim().toUpperCase()) ||
    a.isChapter === true ||
    ["chapter", "book", "books", "premium book"].includes(String(a.category || "").trim().toLowerCase()) ||
    (a.chapterIndex !== undefined && a.chapterIndex !== null && a.chapterIndex !== "") ||
    Boolean(a.bookId || a.parentBookId || a.bookSlug || a.bookName || a.bookTitle || a.playlistName || a.book) ||
    /^story\/[^/]+\/[^/]+/i.test(String(a.slug || "").trim().replace(/^\/+|\/+$/g, ""));
  const articleRecords = allArticles.filter((a) => isPubliclyPublished(a) && !isChapterOrBookPaper(a));
  visibleBooks.forEach((book) => {
    const slug = book.slug || book.bookSlug || book.id;
    if (slug) saveBookChapterListCache(slug, filterAndSortChapters(book, allArticles));
  });
  let books = visibleBooks
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).slice(0, MAX_BOOKS)
    .map((b) => ({
      id: b.id,
      title: b.title,
      author: b.author,
      date: b.date,
      pages: b.pages,
      color: b.color,
      description: b.description,
      introduction: b.introduction || b.description,
      category: b.category || "",
      type: b.type || "BOOK",
      isBook: true,
      isPremium: b.isPremium === true,
      bookType: b.bookType || "",
      price: b.price,
      tags: b.tags || [],
      imageUrl: getArticleImageUrl(b, ""),
      slug: b.slug,
      contents: b.contents || b.chapters?.map(chapter => chapter.title || chapter) || []
    }));
  let papers = articleRecords.slice(0, MAX_PAPERS).map((a) => ({
    ...a,
    id: a.id,
    title: a.title,
    author: a.author,
    category: a.category,
    readTime: a.readTime,
    slug: a.slug,
    bookSlug: a.bookSlug,
    isChapter: a.isChapter,
    excerpt: a.excerpt || a.description || ""
  }));

  const mapFallbackBook = (b, i) => ({
    ...b,
    id: b.id,
    title: b.title,
    author: b.author,
    pages: 180 + (i * 25),
    color: COLORS[(books.length + i) % COLORS.length],
    description: b.excerpt,
    imageUrl: getArticleImageUrl(b, ""),
    slug: b.slug,
    date: b.date,
    introduction: b.introduction || b.description,
    type: b.type || "BOOK",
    isBook: true,
    contents: (b.chapters || b.contents || []).map(c => typeof c === "string" ? c : c.title)
  });

  if (books.length === 0) {
    books = FALLBACK_BOOKS.filter(isValidShelfBook).slice(0, MAX_BOOKS).map(mapFallbackBook);
  }
  if (papers.length === 0) {
    papers = FALLBACK_ARTICLE_ITEMS.filter(a => isPubliclyPublished(a) && !isChapterOrBookPaper(a)).slice(0, MAX_PAPERS).map(a => ({
      id: a.id,
      title: a.title,
      author: a.author,
      category: a.category,
      readTime: "5 min",
      slug: a.slug,
      bookSlug: a.bookSlug || "",
      isChapter: a.isChapter === true,
      excerpt: a.excerpt || a.description || String(a.content || "").replace(/<[^>]*>/g, " ").slice(0, 220)
    }));
  }

  const data = { books, papers };
  try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), d: data })); } catch {}
  return data;
}

/* ---------- reader (book / paper opening) ---------- */
let R = null, cur = null, busy = false, sheet = false;
const EASE = "cubic-bezier(.2,.8,.2,1)", IO = "ease-in-out";

function ensureReader() {
  if (R) return R;
  const w = document.createElement("div");
  w.innerHTML = `<div id="lib-reader" role="dialog" aria-modal="true" aria-label="Reader"><div id="lib-stage">
    <div id="lib-pageR"></div><div id="lib-flyer"><div id="lib-cover">
    <div class="face front" id="lib-fr"><div class="ft" id="lib-ft"></div></div><div class="face pg" id="lib-bk"></div>
    </div></div></div></div><button id="lib-close" type="button">Back to Library</button>`;
  document.body.append(...w.children);
  R = { reader: $("lib-reader"), stage: $("lib-stage"), pageR: $("lib-pageR"), flyer: $("lib-flyer"),
        cover: $("lib-cover"), fr: $("lib-fr"), ft: $("lib-ft"), bk: $("lib-bk"), closeBtn: $("lib-close") };
  R.closeBtn.addEventListener("click", closeItem);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeItem(); });
  return R;
}

const fromTo = (s, t) => `translate(${s.left - t.left}px,${s.top - t.top}px) scale(${s.width / t.width},${s.height / t.height})`;
const clearAnims = () => Object.values(R).forEach((e) => e && e.getAnimations && e.getAnimations().forEach((a) => a.cancel()));

async function openItem(el, it) {
  if (busy) return;
  busy = true; cur = el; sheet = it.sheet;
  const { reader, stage, pageR, flyer, cover, fr, ft, bk, closeBtn } = ensureReader();
  fr.style.setProperty("--c", it.color); fr.style.setProperty("--fc", it.fc);
  ft.innerHTML = `<span>✦</span><h3>${esc(it.title)}</h3><span>${esc(it.author)}</span>`;
  bk.innerHTML = it.left; pageR.innerHTML = it.right; pageR.scrollTop = 0; pageR.style.opacity = 0;
  stage.classList.toggle("sheet", sheet); stage.classList.remove("lea");
  reader.classList.add("on"); document.body.style.overflow = "hidden";
  stage.style.transform = sheet || lite ? "none" : "translateX(-25%)"; cover.style.transform = "none";

  if (lite) {
    if (sheet) fr.style.opacity = 0; else { cover.style.transform = "rotateY(-180deg)"; stage.classList.add("lea"); }
    pageR.style.opacity = 1;
    reader.animate({ opacity: [0, 1] }, { duration: D(200) });
    closeBtn.classList.add("on"); closeBtn.focus(); busy = false; return;
  }

  const s = el.getBoundingClientRect(), t = flyer.getBoundingClientRect();
  el.classList.add("out");
  reader.animate({ opacity: [0, 1] }, { duration: D(300) });
  ft.animate({ opacity: [0, 0, 1] }, { duration: D(750) });
  await flyer.animate({ transform: [fromTo(s, t), "none"] }, { duration: D(750), easing: EASE }).finished;
  pageR.style.opacity = 1;
  if (sheet) {
    await fr.animate({ opacity: [1, 0] }, { duration: D(400), fill: "forwards" }).finished;
  } else {
    stage.classList.add("lea");
    stage.animate({ transform: ["translateX(-25%)", "translateX(0)"] }, { duration: D(1000), easing: IO, fill: "forwards" });
    await cover.animate({ transform: ["rotateY(0deg)", "rotateY(-180deg)"] }, { duration: D(1000), easing: IO, fill: "forwards" }).finished;
  }
  closeBtn.classList.add("on"); closeBtn.focus(); busy = false;
}

function endClose() {
  const { reader, stage, cover, fr } = R;
  reader.classList.remove("on"); clearAnims();
  stage.style.transform = ""; cover.style.transform = ""; fr.style.opacity = "";
  document.body.style.overflow = "";
  if (cur) {
    cur.classList.remove("out");
    cur.focus();
    cur = null;
  }
  busy = false;
}

async function closeItem() {
  if (busy || !cur) return;
  busy = true;
  const { reader, stage, pageR, flyer, cover, fr, closeBtn } = R;
  closeBtn.classList.remove("on"); stage.classList.remove("lea");
  if (lite) { await reader.animate({ opacity: [1, 0] }, { duration: D(200) }).finished; return endClose(); }
  if (sheet) await fr.animate({ opacity: [0, 1] }, { duration: D(350), fill: "forwards" }).finished;
  else await Promise.all([
    cover.animate({ transform: ["rotateY(-180deg)", "rotateY(0deg)"] }, { duration: D(800), easing: IO, fill: "forwards" }).finished,
    stage.animate({ transform: ["translateX(0)", "translateX(-25%)"] }, { duration: D(800), easing: IO, fill: "forwards" }).finished,
  ]);
  pageR.style.opacity = 0;
  const s = cur.getBoundingClientRect(), t = flyer.getBoundingClientRect();
  await flyer.animate({ transform: ["none", fromTo(s, t)] }, { duration: D(650), easing: EASE, fill: "forwards" }).finished;
  await reader.animate({ opacity: [1, 0] }, { duration: D(250) }).finished;
  endClose();
}

/* ---------- navigation helper ---------- */
function openLibraryItem(item) {
  const destination = new URL(articleUrl(item), window.location.origin);
  if (destination.origin !== window.location.origin) {
    console.error("[Library] Refusing to navigate to external item URL.", destination.href);
    return;
  }
  const activeUser = getCachedAuthUser();
  if (activeUser && activeUser.uid) {
    window.location.assign(destination.href);
    return;
  }
  pendingLibraryDestination = destination.href;
  openAuthModal("signup");
}

function openSavedItem(item) {
  const destination = new URL(articleUrl(item), window.location.origin);
  if (destination.origin !== window.location.origin) return;
  window.location.assign(destination.href);
}

/* ---------- Render 3D Library ---------- */
function renderShelf(books) {
  const shelf = $("lib-shelf");
  if (!shelf) return;
  shelf.innerHTML = "";
  if (!books.length) { shelf.innerHTML = '<p class="lib-msg">No books on the shelf yet.</p>'; return; }
  const row = document.createElement("div"); row.className = "row";
  books.forEach((b, i) => {
    const h = hash(b.id), el = document.createElement("button");
    el.type = "button"; el.className = "book" + (i === 3 ? " lean" : "");
    el.style.setProperty("--c", safeColor(b.color, i));
    el.style.setProperty("--h", 156 + (h % 36) + "px");
    el.style.setProperty("--w", 46 + ((h >> 3) % 14) + "px");
    el.setAttribute("aria-label", "Open book: " + b.title);
    el.innerHTML = `<span>${esc(b.title)}</span>`;
    el.addEventListener("pointerenter", () => warmBookPage(b), { once: true });
    el.addEventListener("focusin", () => warmBookPage(b), { once: true });
    el.addEventListener("touchstart", () => warmBookPage(b), { once: true, passive: true });
    el.addEventListener("click", () => {
      warmBookPage(b);
      openLibraryItem(b);
    });
    row.appendChild(el);
  });
  const plank = document.createElement("div"); plank.className = "plank";
  shelf.append(row, plank);
}

function renderTable(papers) {
  const table = $("lib-table");
  if (!table) return;
  table.innerHTML = "";
  if (!papers.length) { table.innerHTML = '<p class="lib-msg" style="color:#f3e8dc">No papers on the table yet.</p>'; return; }
  papers.forEach((a, i) => {
    const p = document.createElement("button");
    p.type = "button"; p.className = "paper"; p.style.setProperty("--r", ROT[i % ROT.length] + "deg");
    p.setAttribute("aria-label", "Open article: " + a.title);
    p.innerHTML = `<h4>${esc(a.title)}</h4><i></i><b>${esc(a.author || "NUQTHA")}${a.readTime ? " · " + esc(a.readTime) : ""}</b>`;
    p.addEventListener("click", () => openLibraryItem(a));
    table.appendChild(p);
  });
}

function showSavedFeedback(root, message) {
  const banner = root.querySelector("#lib-saved-feedback");
  if (!banner) return;
  banner.textContent = message;
  banner.classList.remove("hidden");
  clearTimeout(banner._timer);
  banner._timer = setTimeout(() => {
    banner.classList.add("hidden");
  }, 2600);
}

function renderSavedSkeleton(container) {
  container.innerHTML = `
    <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5" aria-busy="true" aria-label="Loading saved items">
      ${[0, 1, 2].map(() => `
        <div class="rounded-2xl border border-[#E3DDCF] dark:border-white/10 bg-white dark:bg-[#141724] overflow-hidden animate-pulse">
          <div class="aspect-[16/9] bg-black/5 dark:bg-white/5"></div>
          <div class="p-4 space-y-3">
            <div class="h-3 w-24 rounded bg-black/10 dark:bg-white/10"></div>
            <div class="h-5 w-4/5 rounded bg-black/10 dark:bg-white/10"></div>
            <div class="h-4 w-3/5 rounded bg-black/10 dark:bg-white/10"></div>
          </div>
        </div>
      `).join("")}
    </div>
  `;
}

function renderSavedEmptyState(container) {
  container.innerHTML = `
    <div class="py-14 sm:py-20 px-6 text-center max-w-md mx-auto space-y-4">
      <div class="w-14 h-14 mx-auto rounded-2xl bg-blue-50 dark:bg-blue-950/35 border border-blue-200/70 dark:border-blue-800/50 text-[#1d4ed8] dark:text-[#60a5fa] flex items-center justify-center">
        <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z"/>
        </svg>
      </div>
      <div class="space-y-1.5">
        <h3 class="text-lg sm:text-xl font-bold text-[#1F1A14] dark:text-white font-english">No saved items yet</h3>
        <p class="text-sm text-[#5E5648] dark:text-slate-400 font-english leading-relaxed">
          Save articles and stories to find them here whenever you need them.
        </p>
      </div>
      <div class="pt-2">
        <button type="button" id="saved-browse-articles-btn" class="min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#1d4ed8] hover:bg-[#1e40af] text-white text-xs sm:text-sm font-semibold font-english transition shadow-xs cursor-pointer whitespace-nowrap">
          <span>Browse Articles</span>
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14 5l7 7m0 0l-7 7m7-7H3"/>
          </svg>
        </button>
      </div>
    </div>
  `;
  container.querySelector("#saved-browse-articles-btn")?.addEventListener("click", () => {
    if (typeof window.showNuqthaView === "function") {
      window.showNuqthaView("articles");
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  });
}

/* ---------- Render Saved Tab (Minimalist Editorial Experience) ---------- */
async function renderMyLibrary(root) {
  const savedContainer = root.querySelector("#lib-saved-body");
  const countEl = root.querySelector("#lib-saved-count-label");
  const syncBannerEl = root.querySelector("#lib-saved-sync-note");
  if (!savedContainer) return;

  renderSavedSkeleton(savedContainer);

  const activeUser = getCachedAuthUser();
  if (syncBannerEl) {
    syncBannerEl.classList.toggle("hidden", Boolean(activeUser && activeUser.uid));
  }

  try {
    let articles = FALLBACK_ARTICLES || [];
    let books = FALLBACK_BOOKS || [];
    try {
      const collections = await fetchPublicCollections();
      if (Array.isArray(collections?.articles) && collections.articles.length > 0) articles = collections.articles;
      if (Array.isArray(collections?.books) && collections.books.length > 0) books = collections.books;
    } catch (_) {}

    const items = await resolveSavedLibraryItems({
      uid: activeUser?.uid || "",
      db,
      collection,
      getDocs,
      articles,
      books,
      getImageUrl: getArticleImageUrl,
      isExcluded: isExcludedPublicRecord
    });

    if (countEl) {
      countEl.textContent = items.length > 0 ? `${items.length} ${items.length === 1 ? "item" : "items"}` : "";
    }

    if (items.length === 0) {
      renderSavedEmptyState(savedContainer);
      return;
    }

    const grid = document.createElement("div");
    grid.className = "grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5";

    items.forEach((item) => {
      const card = document.createElement("article");
      card.className = "group rounded-2xl border border-[#E3DDCF] dark:border-white/10 bg-white dark:bg-[#141724] shadow-xs hover:shadow-md transition-shadow overflow-hidden flex flex-col";

      const isBook = item.itemType === "book";
      const displayCategory = item.category
        ? formatCategoryDisplayName(item.category.toLowerCase(), item.category)
        : (isBook ? "Book" : "Article");
      const metaText = `${displayCategory} · ${item.author || "NUQTHA"}`;
      const hasCover = Boolean(item.coverThumbUrl && !item.coverThumbUrl.includes("placeholder"));
      const monogram = esc((item.title || "N").trim().charAt(0).toUpperCase());

      card.innerHTML = `
        <a href="${esc(articleUrl(item))}" class="saved-card-open block focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb] rounded-t-2xl">
          <div class="relative aspect-[16/9] w-full bg-[#F5F3EC] dark:bg-[#1b2032] overflow-hidden border-b border-[#E3DDCF]/70 dark:border-white/10">
            <div class="absolute inset-0 flex items-center justify-center text-2xl font-bold text-[#1d4ed8]/30 dark:text-[#60a5fa]/30 select-none font-english">
              ${monogram}
            </div>
            ${hasCover ? `<img src="${esc(item.coverThumbUrl)}" alt="${esc(item.title)}" loading="lazy" decoding="async" class="relative z-[1] w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300" onerror="this.remove();">` : ""}
          </div>
          <div class="p-4 pb-3 space-y-1.5">
            <p class="text-xs font-semibold text-[#1d4ed8] dark:text-[#60a5fa] font-english truncate">${esc(metaText)}</p>
            <h3 class="text-base font-bold text-[#1F1A14] dark:text-white leading-snug line-clamp-2 font-['Anek_Malayalam','Plus_Jakarta_Sans',sans-serif] group-hover:text-[#1d4ed8] dark:group-hover:text-[#93c5fd] transition-colors">
              ${esc(item.title)}
            </h3>
            ${item.excerpt ? `<p class="text-xs text-[#5E5648] dark:text-slate-400 line-clamp-2 leading-relaxed">${esc(item.excerpt)}</p>` : ""}
          </div>
        </a>
        <div class="mt-auto px-4 py-2.5 border-t border-[#E3DDCF]/70 dark:border-white/10 flex items-center justify-between gap-2">
          <a href="${esc(articleUrl(item))}" class="saved-card-open min-h-[44px] inline-flex items-center gap-1.5 text-xs font-semibold text-[#1d4ed8] dark:text-[#60a5fa] hover:underline whitespace-nowrap">
            <span>${isBook ? "Open Book" : "Read"}</span>
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>
          </a>
          <button type="button" class="saved-remove-btn min-h-[44px] inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-[#5E5648] dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition cursor-pointer whitespace-nowrap" aria-label="Remove ${esc(item.title)} from Saved">
            <svg class="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z"/></svg>
            <span>Remove from Saved</span>
          </button>
        </div>
      `;

      card.querySelectorAll(".saved-card-open").forEach((linkEl) => {
        linkEl.addEventListener("click", (e) => {
          e.preventDefault();
          openSavedItem(item);
        });
      });

      const removeBtn = card.querySelector(".saved-remove-btn");
      removeBtn?.addEventListener("click", async () => {
        const remainingIds = removeLocalSavedItem(item.itemId);
        card.remove();
        if (countEl) {
          countEl.textContent = remainingIds.length > 0 ? `${remainingIds.length} ${remainingIds.length === 1 ? "item" : "items"}` : "";
        }
        showSavedFeedback(root, "Removed from Saved");
        if (activeUser && activeUser.uid) {
          void removeSavedItemFromFirestore({ db, doc, deleteDoc }, activeUser.uid, item.itemId, item.itemType);
        }
        if (grid.children.length === 0) {
          renderSavedEmptyState(savedContainer);
        }
      });

      grid.appendChild(card);
    });

    savedContainer.innerHTML = "";
    savedContainer.appendChild(grid);
  } catch (err) {
    console.error("[Saved] Load error:", err);
    savedContainer.innerHTML = `
      <div class="py-12 px-4 text-center space-y-3 max-w-md mx-auto">
        <p class="text-sm font-medium text-[#5E5648] dark:text-slate-300 font-english">Unable to load your saved items right now.</p>
        <button type="button" id="saved-retry-btn" class="min-h-[44px] px-4 py-2 rounded-xl border border-[#E3DDCF] dark:border-white/15 bg-white dark:bg-[#141724] text-xs font-semibold text-[#1d4ed8] dark:text-[#60a5fa] cursor-pointer">
          Try again
        </button>
      </div>`;
    savedContainer.querySelector("#saved-retry-btn")?.addEventListener("click", () => renderMyLibrary(root));
  }
}

/* ---------- Render Editorial Library View ---------- */
async function renderEditorialLibrary(root) {
  const container = root.querySelector("#lib-editorial-body");
  if (!container) return;

  container.innerHTML = `
    <div class="space-y-6" aria-busy="true" aria-label="Loading library">
      <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
        ${[0, 1, 2, 3, 4, 5].map(() => `
          <div class="rounded-2xl border border-white/10 bg-[#F6EFE3] dark:bg-[#141724] p-5 space-y-3 animate-pulse">
            <div class="h-4 w-20 rounded bg-black/10 dark:bg-white/10"></div>
            <div class="h-6 w-4/5 rounded bg-black/10 dark:bg-white/10"></div>
            <div class="h-4 w-3/5 rounded bg-black/10 dark:bg-white/10"></div>
          </div>
        `).join("")}
      </div>
    </div>
  `;

  try {
    const { books, papers } = await loadData();
    const allItems = [
      ...books.map(b => ({ ...b, itemType: "book" })),
      ...papers.map(p => ({ ...p, itemType: "article" }))
    ];

    let currentSearch = "";
    let activeFilter = "all"; // all, notes, study, favorites

    const updateDisplay = () => {
      const savedIds = new Set(getLocalSavedIds());
      const filtered = allItems.filter(item => {
        const title = String(item.title || "").toLowerCase();
        const author = String(item.author || "").toLowerCase();
        const category = String(item.category || "").toLowerCase();
        const matchSearch = !currentSearch || title.includes(currentSearch) || author.includes(currentSearch) || category.includes(currentSearch);
        
        if (!matchSearch) return false;

        if (activeFilter === "notes") {
          return !item.isBook;
        }
        if (activeFilter === "study") {
          return category.includes("study") || category.includes("history") || category.includes("scholar");
        }
        if (activeFilter === "favorites") {
          return savedIds.has(item.id);
        }
        return true;
      });

      if (filtered.length === 0) {
        container.innerHTML = `
          <div class="py-16 px-6 text-center max-w-md mx-auto space-y-3">
            <div class="w-12 h-12 mx-auto rounded-2xl bg-[#E7BC72]/20 border border-[#E7BC72]/40 text-[#E7BC72] flex items-center justify-center">
              <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"/></svg>
            </div>
            <h3 class="text-lg font-bold text-white font-english">No library items found</h3>
            <p class="text-xs text-slate-400 font-english">Try adjusting your search terms or filter selection.</p>
          </div>
        `;
        return;
      }

      container.innerHTML = `
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
          ${filtered.map((item) => {
            const isBook = item.itemType === "book";
            const categoryName = item.category ? formatCategoryDisplayName(item.category.toLowerCase(), item.category) : (isBook ? "Book" : "Article");
            const isSaved = savedIds.has(item.id);
            return `
              <article class="group rounded-2xl border border-white/15 bg-[#F6EFE3] dark:bg-[#121622] text-[#1F1A14] dark:text-slate-100 p-5 shadow-sm hover:shadow-md transition-all flex flex-col justify-between relative overflow-hidden">
                <div class="absolute top-0 right-0 w-24 h-24 bg-[#E7BC72]/10 rounded-bl-full pointer-events-none"></div>
                <div class="space-y-3">
                  <div class="flex items-center justify-between gap-2">
                    <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider font-english bg-[#07182B]/10 dark:bg-white/10 text-[#07182B] dark:text-[#E7BC72]">
                      <svg class="w-3.5 h-3.5 text-[#E7BC72]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"/></svg>
                      ${esc(categoryName)}
                    </span>
                    <span class="text-[11px] text-slate-500 dark:text-slate-400 font-english">${esc(item.author || "NUQTHA")}</span>
                  </div>
                  <h3 class="text-base sm:text-lg font-bold leading-snug line-clamp-2 font-['Anek_Malayalam','Plus_Jakarta_Sans',sans-serif] group-hover:text-[#1d4ed8] dark:group-hover:text-[#E7BC72] transition-colors">
                    ${esc(item.title)}
                  </h3>
                  ${item.excerpt || item.description ? `<p class="text-xs text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed font-['Anek_Malayalam','Plus_Jakarta_Sans',sans-serif]">${esc(item.excerpt || item.description)}</p>` : ""}
                </div>
                <div class="mt-5 pt-3 border-t border-black/10 dark:border-white/10 flex items-center justify-between gap-2">
                  <button type="button" class="lib-open-item-btn min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#07182B] dark:bg-[#E7BC72] text-white dark:text-[#07182B] text-xs font-bold font-english hover:opacity-90 transition cursor-pointer" data-id="${esc(item.id)}">
                    <span>${isBook ? "Open Book" : "Read Note"}</span>
                    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>
                  </button>
                  <button type="button" class="lib-toggle-fav-btn min-h-[40px] p-2.5 rounded-xl border border-black/10 dark:border-white/15 text-slate-600 dark:text-slate-300 hover:text-[#E7BC72] transition cursor-pointer" data-id="${esc(item.id)}" title="${isSaved ? "Remove from Favorites" : "Save to Favorites"}">
                    <svg class="w-4 h-4" fill="${isSaved ? "currentColor" : "none"}" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z"/></svg>
                  </button>
                </div>
              </article>
            `;
          }).join("")}
        </div>
      `;

      container.querySelectorAll(".lib-open-item-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.id;
          const target = allItems.find(it => it.id === id);
          if (target) openLibraryItem(target);
        });
      });

      container.querySelectorAll(".lib-toggle-fav-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.id;
          const target = allItems.find(it => it.id === id);
          if (!target) return;
          if (savedIds.has(id)) {
            removeLocalSavedItem(id);
            savedIds.delete(id);
          } else {
            saveLocalItemSnapshot(target);
            savedIds.add(id);
          }
          updateDisplay();
        });
      });
    };

    const searchInput = root.querySelector("#lib-search-input");
    searchInput?.addEventListener("input", (e) => {
      currentSearch = String(e.target.value || "").trim().toLowerCase();
      updateDisplay();
    });

    root.querySelectorAll(".lib-filter-chip").forEach(chip => {
      chip.addEventListener("click", () => {
        root.querySelectorAll(".lib-filter-chip").forEach(c => {
          c.classList.remove("bg-[#E7BC72]", "text-[#07182B]", "font-bold");
          c.classList.add("bg-white/10", "text-slate-200");
          c.setAttribute("aria-selected", "false");
        });
        chip.classList.add("bg-[#E7BC72]", "text-[#07182B]", "font-bold");
        chip.classList.remove("bg-white/10", "text-slate-200");
        chip.setAttribute("aria-selected", "true");
        activeFilter = chip.dataset.filter || "all";
        updateDisplay();
      });
    });

    updateDisplay();
  } catch (err) {
    console.error("[EditorialLibrary] Error loading library items:", err);
    container.innerHTML = `
      <div class="py-12 px-4 text-center space-y-3 max-w-md mx-auto">
        <p class="text-sm font-medium text-slate-300 font-english">Unable to load library items right now.</p>
        <button type="button" id="lib-retry-btn" class="min-h-[44px] px-4 py-2 rounded-xl border border-white/15 bg-white/10 text-xs font-semibold text-[#E7BC72] cursor-pointer">
          Try again
        </button>
      </div>`;
    container.querySelector("#lib-retry-btn")?.addEventListener("click", () => renderEditorialLibrary(root));
  }
}

export async function mountLibrary(root, initialTab = "") {
  activeMountRoot = root;
  const hashLower = window.location.hash.toLowerCase();
  const isSavedTab = initialTab === "saved" || initialTab === "my-library" || hashLower === "#saved" || hashLower === "#my-library";
  currentLibraryTab = isSavedTab ? "my-library" : "3d";

  root.innerHTML = `
  <div class="lib-shell">
    <div class="lib-topbar">
      <button type="button" id="lib-back-btn" class="min-h-[44px] inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-[#E3DDCF] dark:border-white/10 bg-white dark:bg-[#141724] hover:border-blue-300 dark:hover:border-blue-500/40 text-xs font-semibold text-[#4a433b] dark:text-slate-200 hover:text-[#1d4ed8] dark:hover:text-[#60a5fa] transition cursor-pointer font-english whitespace-nowrap shrink-0">
        <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 19l-7-7m0 0l7-7m-7 7h18"/></svg>
        <span>Back to Articles</span>
      </button>
      <div class="lib-tabs" role="tablist" aria-label="Library sections">
        <button type="button" id="tab-btn-3d" role="tab" aria-selected="${currentLibraryTab === "3d" ? "true" : "false"}" class="lib-tab-btn">Library</button>
        <button type="button" id="tab-btn-my" role="tab" aria-selected="${currentLibraryTab === "my-library" ? "true" : "false"}" class="lib-tab-btn">Saved</button>
      </div>
    </div>

    <div id="lib-panel-3d" class="lib-stage-wrap ${currentLibraryTab === "3d" ? "" : "hidden"}" ${currentLibraryTab === "3d" ? "" : "hidden"}>
      <div class="mb-6 space-y-4">
        <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-white/10">
          <div>
            <h1 class="text-2xl sm:text-3xl font-bold tracking-tight text-white font-english flex items-center gap-2.5">
              <span>NUQTHA Library</span>
              <span class="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-[#E7BC72]/20 text-[#E7BC72] border border-[#E7BC72]/40 font-english">Read · Learn · Grow</span>
            </h1>
            <p class="text-sm text-slate-400 font-english mt-1">Explore our curated collection of books, notes, and study essays.</p>
          </div>
          <div class="flex items-center gap-2.5">
            <button type="button" id="lib-add-note-btn" class="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#E7BC72] hover:bg-[#dfb15f] text-[#07182B] text-xs font-bold font-english transition shadow-xs cursor-pointer whitespace-nowrap">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
              <span>Add Note / Article</span>
            </button>
          </div>
        </div>

        <div class="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div class="relative flex-1 max-w-md">
            <span class="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
            </span>
            <input type="text" id="lib-search-input" placeholder="Search library notes and books" class="w-full min-h-[44px] pl-10 pr-4 rounded-xl border border-white/15 bg-[#121622] text-white text-xs sm:text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#E7BC72] transition font-english" />
          </div>

          <div class="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Library filters">
            <button type="button" role="tab" aria-selected="true" class="lib-filter-chip min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-bold font-english bg-[#E7BC72] text-[#07182B] transition cursor-pointer" data-filter="all">All</button>
            <button type="button" role="tab" aria-selected="false" class="lib-filter-chip min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold font-english bg-white/10 text-slate-200 hover:bg-white/20 transition cursor-pointer" data-filter="notes">Notes</button>
            <button type="button" role="tab" aria-selected="false" class="lib-filter-chip min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold font-english bg-white/10 text-slate-200 hover:bg-white/20 transition cursor-pointer" data-filter="study">Study</button>
            <button type="button" role="tab" aria-selected="false" class="lib-filter-chip min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold font-english bg-white/10 text-slate-200 hover:bg-white/20 transition cursor-pointer" data-filter="favorites">Favorites</button>
          </div>
        </div>
      </div>

      <div id="lib-editorial-body"></div>
    </div>

    <div id="lib-panel-saved" class="${currentLibraryTab === "my-library" ? "" : "hidden"}" ${currentLibraryTab === "my-library" ? "" : "hidden"}>
      <div class="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 class="text-2xl sm:text-3xl font-bold tracking-tight text-[#1F1A14] dark:text-white font-english">Saved</h1>
          <p class="text-sm text-[#5E5648] dark:text-slate-400 font-english mt-1">Your saved articles and stories, all in one place.</p>
        </div>
        <span id="lib-saved-count-label" class="text-xs font-semibold tabular-nums text-[#5E5648] dark:text-slate-400 font-english"></span>
      </div>

      <div id="lib-saved-sync-note" class="hidden mb-5 px-4 py-3 rounded-xl border border-blue-200/80 dark:border-blue-900/40 bg-blue-50/70 dark:bg-blue-950/25 flex flex-wrap items-center justify-between gap-3">
        <p class="text-xs sm:text-sm text-[#1e293b] dark:text-slate-200 font-english">Saved on this device. Sign in to keep your saved list synced across devices.</p>
        <button type="button" id="lib-saved-signin-btn" class="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-[#1d4ed8] hover:bg-[#1e40af] text-white text-xs font-semibold font-english transition cursor-pointer whitespace-nowrap">Sign In</button>
      </div>

      <div id="lib-saved-feedback" role="status" aria-live="polite" class="hidden mb-4 px-3.5 py-2 rounded-xl border border-[#E3DDCF] dark:border-white/10 bg-white dark:bg-[#141724] text-xs font-semibold text-[#1F1A14] dark:text-slate-200 font-english w-fit"></div>

      <div id="lib-saved-body"></div>
    </div>
  </div>`;

  root.querySelector("#lib-back-btn")?.addEventListener("click", () => {
    if (typeof window.showNuqthaView === "function") {
      window.showNuqthaView("articles");
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  });

  root.querySelector("#lib-saved-signin-btn")?.addEventListener("click", () => openAuthModal("signup"));
  root.querySelector("#lib-add-note-btn")?.addEventListener("click", () => {
    window.location.assign("/admin.html");
  });

  const tab3d = root.querySelector("#tab-btn-3d");
  const tabMy = root.querySelector("#tab-btn-my");
  const panel3d = root.querySelector("#lib-panel-3d");
  const panelSaved = root.querySelector("#lib-panel-saved");

  const syncDrawerActiveLink = (tab) => {
    const drawerLinks = document.querySelectorAll("#sidebar-drawer .drawer-link");
    drawerLinks.forEach((link) => link.removeAttribute("aria-current"));
    const target = tab === "my-library"
      ? document.getElementById("drawer-saved-link")
      : document.getElementById("drawer-library-link");
    target?.setAttribute("aria-current", "page");
  };

  const switchTab = async (tab) => {
    currentLibraryTab = tab;
    const isSaved = tab === "my-library";

    tab3d?.setAttribute("aria-selected", isSaved ? "false" : "true");
    tabMy?.setAttribute("aria-selected", isSaved ? "true" : "false");

    if (panel3d) {
      panel3d.hidden = isSaved;
      panel3d.classList.toggle("hidden", isSaved);
    }
    if (panelSaved) {
      panelSaved.hidden = !isSaved;
      panelSaved.classList.toggle("hidden", !isSaved);
    }

    syncDrawerActiveLink(tab);

    if (isSaved) {
      history.replaceState(null, null, "#saved");
      await renderMyLibrary(root);
    } else {
      history.replaceState(null, null, "#library");
      await renderEditorialLibrary(root);
    }
  };

  tab3d?.addEventListener("click", () => switchTab("3d"));
  tabMy?.addEventListener("click", () => switchTab("my-library"));

  try {
    syncDrawerActiveLink(currentLibraryTab);
    if (currentLibraryTab === "my-library") {
      await renderMyLibrary(root);
    } else {
      await renderEditorialLibrary(root);
    }
  } catch (err) {
    console.error(err);
    root.innerHTML = '<div class="lib-msg text-white">Couldn’t load the library.<br><button type="button" class="mt-2 px-4 py-2 bg-[#E7BC72] text-[#07182B] font-bold rounded-xl cursor-pointer">Try again</button></div>';
    root.querySelector("button")?.addEventListener("click", () => mountLibrary(root, currentLibraryTab));
  }
}
