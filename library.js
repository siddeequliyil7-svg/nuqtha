// library.js (loaded lazily: only when the visitor opens the Library view)
import { db, collection, getDocs, doc, setDoc, deleteDoc, serverTimestamp, getDocsFromCache } from "./firebase-config.js";
import { fetchPublicCollections } from "./js/public-image-loader.js";
import { getArticleImageUrl, getStoryUrl } from "./schema-validator.js";
import { getCachedAuthUser } from "./js/auth-system.js";
import { openAuthModal } from "./js/auth-ui.js";
import { filterAndSortChapters, prefetchBookPage, saveBookChapterListCache } from "./js/book-data.js";
import { getBookChapterIds } from "./book-data.js";
import { isExcludedPublicRecord, isPubliclyPublished } from "./js/public-status.js";
import { FALLBACK_ARTICLE_ITEMS, FALLBACK_BOOKS } from "./fallback-data.js";

const MAX_BOOKS = 6, MAX_PAPERS = 5;
const CACHE_KEY = "nuqtha:library:v5", CACHE_MS = 5 * 60 * 1000;
let pendingLibraryDestination = "";
let currentLibraryTab = "3d"; // "3d" or "my-library"

window.addEventListener("nuqtha_auth_changed", (event) => {
  if (event.detail?.user) {
    // Migrate legacy local saves on login
    void migrateLocalSavesToAccount(event.detail.user.uid);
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
    const rawBooks = JSON.parse(localStorage.getItem("nuqtha_saved_books") || "[]");
    const rawArticles = JSON.parse(localStorage.getItem("nuqtha_saved_articles") || "[]");
    const allIds = [...new Set([...rawBooks, ...rawArticles])];
    if (allIds.length === 0) return;

    for (const id of allIds) {
      if (!id) continue;
      const ref = doc(db, "users", uid, "saved", `item_${id}`);
      // Write if not already migrated
      await setDoc(ref, {
        itemType: "article",
        itemId: id,
        slug: id,
        title: "Saved Item",
        author: "NUQTHA",
        coverThumbUrl: "",
        category: "",
        savedAt: serverTimestamp()
      }, { merge: true }).catch(() => {});
    }
    localStorage.removeItem("nuqtha_saved_books");
    localStorage.removeItem("nuqtha_saved_articles");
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
const ROT = [-6, 4, -3, 7, -5];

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
    if (c && Date.now() - c.t < CACHE_MS && Array.isArray(c.d?.books) && Array.isArray(c.d?.papers)) return c.d;
  } catch (error) {
    console.warn("[Library] Could not restore session cache.", error);
  }

  const { books: allBooks, articles: allArticles } = await fetchPublicCollections();
  const visibleBooks = allBooks.filter((book) => book && book.visible === true && isPubliclyPublished(book) && !isExcludedPublicRecord(book));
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
    contents: (b.chapters || b.contents || []).map(c => typeof c === "string" ? c : c.title)
  });

  if (books.length === 0) {
    books = FALLBACK_BOOKS.filter(b => isPubliclyPublished(b) && !isExcludedPublicRecord(b)).slice(0, MAX_BOOKS).map(mapFallbackBook);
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
    </div></div></div></div><button id="lib-close" type="button">Back to library</button>`;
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
    el.style.setProperty("--h", 150 + (h % 40) + "px");
    el.style.setProperty("--w", 44 + ((h >> 3) % 14) + "px");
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
    p.setAttribute("aria-label", "Open printed article: " + a.title);
    p.innerHTML = `<h4>${esc(a.title)}</h4><i></i><b>${esc(a.author || "NUQTHA")}${a.readTime ? " · " + esc(a.readTime) : ""}</b>`;
    p.addEventListener("click", () => openLibraryItem(a));
    table.appendChild(p);
  });
}

/* ---------- Render My Library (എന്റെ ലൈബ്രറി) ---------- */
async function renderMyLibrary(root) {
  const shelf = $("lib-shelf");
  const table = $("lib-table");
  if (!shelf || !table) return;

  const activeUser = getCachedAuthUser();
  if (!activeUser || !activeUser.uid) {
    shelf.innerHTML = `
      <div class="py-16 text-center space-y-4 max-w-sm mx-auto">
        <div class="text-4xl">🔐</div>
        <h3 class="text-lg font-bold text-[#1e1b18] dark:text-white font-['Anek_Malayalam']">എന്റെ ലൈബ്രറി (My Library)</h3>
        <p class="text-xs text-[#8c7a6b] dark:text-slate-400 font-['Anek_Malayalam'] leading-relaxed">നിങ്ങൾ സേവ് ചെയ്ത പുസ്തകങ്ങളും ലേഖനങ്ങളും എവിടെയും കാണാൻ ലോഗിൻ ചെയ്യൂ.</p>
        <button type="button" id="my-lib-login-btn" class="px-5 py-2.5 rounded-full bg-[#b4532c] hover:bg-[#923e1b] text-white text-xs font-bold font-['Anek_Malayalam'] transition shadow-md cursor-pointer">
          ലോഗിൻ ചെയ്യൂ (Sign In)
        </button>
      </div>`;
    table.innerHTML = "";
    root.querySelector("#my-lib-login-btn")?.addEventListener("click", () => openAuthModal("signup"));
    return;
  }

  shelf.innerHTML = '<p class="lib-msg">സേവ് ചെയ്ത പുസ്തകങ്ങൾ ലോഡ് ചെയ്യുന്നു…</p>';
  table.innerHTML = '<p class="lib-msg" style="color:#f3e8dc">സേവ് ചെയ്ത ലേഖനങ്ങൾ ലോഡ് ചെയ്യുന്നു…</p>';

  try {
    const savedRef = collection(db, "users", activeUser.uid, "saved");
    const snap = await getDocs(savedRef);
    const items = [];
    snap.forEach((d) => items.push({ id: d.id, ...d.data() }));

    // Sort by savedAt desc
    items.sort((a, b) => {
      const aTime = a.savedAt?.toMillis ? a.savedAt.toMillis() : (Date.parse(a.savedAt) || 0);
      const bTime = b.savedAt?.toMillis ? b.savedAt.toMillis() : (Date.parse(b.savedAt) || 0);
      return bTime - aTime;
    });

    const savedBooks = items.filter(it => it.itemType === "book");
    const savedArticles = items.filter(it => it.itemType !== "book");

    // Render Shelf for saved books
    shelf.innerHTML = "";
    if (savedBooks.length === 0) {
      shelf.innerHTML = '<p class="lib-msg font-[\'Anek_Malayalam\']">സേവ് ചെയ്ത പുസ്തകങ്ങൾ ഒന്നുമില്ല.</p>';
    } else {
      const row = document.createElement("div"); row.className = "row";
      savedBooks.forEach((b, i) => {
        const h = hash(b.itemId || b.id), el = document.createElement("button");
        el.type = "button"; el.className = "book" + (i === 3 ? " lean" : "");
        el.style.setProperty("--c", safeColor(b.color || "#7b2d26", i));
        el.style.setProperty("--h", "160px");
        el.style.setProperty("--w", "48px");
        el.setAttribute("aria-label", "Open saved book: " + b.title);
        el.innerHTML = `<span>${esc(b.title)}</span>`;
        el.addEventListener("click", () => openLibraryItem(b));
        row.appendChild(el);
      });
      const plank = document.createElement("div"); plank.className = "plank";
      shelf.append(row, plank);
    }

    // Render Desk Table for saved articles
    table.innerHTML = "";
    if (savedArticles.length === 0) {
      table.innerHTML = `
        <div class="py-12 text-center space-y-3 max-w-md mx-auto">
          <p class="text-xs text-[#f3e8dc] font-['Anek_Malayalam'] font-bold">ഇതുവരെ ഒന്നും സേവ് ചെയ്തിട്ടില്ല - ഇഷ്ടപ്പെട്ട ലേഖനത്തിലെ സേവ് ബട്ടൺ അമർത്തൂ</p>
          <button type="button" id="browse-articles-btn" class="px-4 py-2 rounded-full bg-white text-[#1e1b18] text-xs font-bold font-['Anek_Malayalam'] transition shadow cursor-pointer">
            ലേഖനങ്ങൾ കാണുക
          </button>
        </div>`;
      table.querySelector("#browse-articles-btn")?.addEventListener("click", () => {
        if (typeof window.showNuqthaView === "function") {
          window.showNuqthaView("articles");
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
      });
    } else {
      savedArticles.forEach((a, i) => {
        const p = document.createElement("button");
        p.type = "button"; p.className = "paper"; p.style.setProperty("--r", ROT[i % ROT.length] + "deg");
        p.setAttribute("aria-label", "Open saved article: " + a.title);
        p.innerHTML = `<h4>${esc(a.title)}</h4><i></i><b>${esc(a.author || "NUQTHA")}</b>`;
        p.addEventListener("click", () => openLibraryItem(a));
        table.appendChild(p);
      });
    }

  } catch (err) {
    console.error("[MyLibrary] Load error:", err);
    shelf.innerHTML = '<p class="lib-msg">എന്റെ ലൈബ്രറി ലോഡ് ചെയ്യാൻ കഴിഞ്ഞില്ല.</p>';
    table.innerHTML = "";
  }
}

export async function mountLibrary(root, initialTab = "") {
  const isMyLib = initialTab === "my-library" || window.location.hash === "#my-library";
  currentLibraryTab = isMyLib ? "my-library" : "3d";

  root.innerHTML = `<div class="max-w-md mx-auto px-4 pt-4 pb-1 flex items-center justify-between">
    <button type="button" id="lib-back-btn" class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-black/5 dark:bg-white/10 hover:bg-[#b4532c]/15 text-xs font-bold text-[#b4532c] dark:text-[#f87171] transition cursor-pointer font-english shadow-2xs">
      <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M10 19l-7-7m0 0l7-7m-7 7h18"/></svg>
      <span>Back to Articles</span>
    </button>
    <div class="inline-flex items-center p-1 rounded-xl bg-black/10 dark:bg-white/10 text-xs font-bold font-['Anek_Malayalam']">
      <button type="button" id="tab-btn-3d" class="px-3 py-1 rounded-lg transition cursor-pointer ${currentLibraryTab === '3d' ? 'bg-white dark:bg-[#1e2030] text-[#1e1b18] dark:text-white shadow-xs' : 'text-[#8c7a6b] dark:text-slate-400'}">3D ലൈബ്രറി</button>
      <button type="button" id="tab-btn-my" class="px-3 py-1 rounded-lg transition cursor-pointer ${currentLibraryTab === 'my-library' ? 'bg-white dark:bg-[#1e2030] text-[#1e1b18] dark:text-white shadow-xs' : 'text-[#8c7a6b] dark:text-slate-400'}">എന്റെ ലൈബ്രറി</button>
    </div>
  </div>
  <div class="lib-case"><div class="wallbg" id="lib-shelf"><p class="lib-msg">Loading library…</p></div></div>
  <div class="lib-table" id="lib-table" aria-label="Table with printed articles"></div>`;

  const backBtn = root.querySelector("#lib-back-btn");
  if (backBtn) {
    backBtn.addEventListener("click", () => {
      if (typeof window.showNuqthaView === "function") {
        window.showNuqthaView("articles");
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    });
  }

  const tab3d = root.querySelector("#tab-btn-3d");
  const tabMy = root.querySelector("#tab-btn-my");

  const switchTab = async (tab) => {
    currentLibraryTab = tab;
    if (tab === "my-library") {
      tabMy.className = "px-3 py-1 rounded-lg transition cursor-pointer bg-white dark:bg-[#1e2030] text-[#1e1b18] dark:text-white shadow-xs";
      tab3d.className = "px-3 py-1 rounded-lg transition cursor-pointer text-[#8c7a6b] dark:text-slate-400";
      history.replaceState(null, null, "#my-library");
      await renderMyLibrary(root);
    } else {
      tab3d.className = "px-3 py-1 rounded-lg transition cursor-pointer bg-white dark:bg-[#1e2030] text-[#1e1b18] dark:text-white shadow-xs";
      tabMy.className = "px-3 py-1 rounded-lg transition cursor-pointer text-[#8c7a6b] dark:text-slate-400";
      history.replaceState(null, null, "#library");
      try {
        const { books, papers } = await loadData();
        renderShelf(books); renderTable(papers);
      } catch (err) {
        console.error(err);
      }
    }
  };

  tab3d?.addEventListener("click", () => switchTab("3d"));
  tabMy?.addEventListener("click", () => switchTab("my-library"));

  try {
    if (currentLibraryTab === "my-library") {
      await renderMyLibrary(root);
    } else {
      const { books, papers } = await loadData();
      renderShelf(books); renderTable(papers);
    }
  } catch (err) {
    console.error(err);
    root.innerHTML = '<div class="lib-msg">Couldn’t load the library.<br><button type="button">Try again</button></div>';
    root.querySelector("button")?.addEventListener("click", () => mountLibrary(root, currentLibraryTab));
  }
}
