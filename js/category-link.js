import { getCachedCategoryName, slugifyCategory } from "./category-store.js";

/**
 * NUQTHA Category Link Helper (js/category-link.js)
 * Provides centralized category URL generation, slug normalization,
 * and safe accessible clickable markup site-wide.
 */

function escapeCategoryHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

function normalizeCategoryName(raw) {
    if (!raw) return '';
    const cleaned = String(raw).trim().replace(/^\[|\]$/g, '').trim();
    if (!cleaned) return '';
    const upper = cleaned.toUpperCase();
    if (upper === 'GENERAL') {
        return 'HISTORY';
    }
    if (upper === 'BOOK' || upper === 'BOOKS' || upper === 'PREMIUM BOOK' || upper.includes('PREMIUM')) {
        return 'BOOKS';
    }
    return cleaned;
}

function categorySlug(raw) {
    const norm = normalizeCategoryName(raw);
    if (!norm || norm.toUpperCase() === 'ALL') return '';
    if (norm.toUpperCase() === 'BOOKS') return 'books';
    return slugifyCategory(norm);
}

function isCurrentPageHome() {
    if (typeof window === 'undefined' || !window.location) return false;
    const path = (window.location.pathname || '').toLowerCase();
    return path === '/' || path.endsWith('/index.html') || path.endsWith('/index') || path === '';
}

function getIndexBaseUrl() {
    if (typeof window !== 'undefined' && window.location) {
        if (window.location.protocol === 'file:') return 'index.html';
        return '/';
    }
    return '/';
}

function categoryUrl(name) {
    const norm = normalizeCategoryName(name);
    if (!norm || norm.toUpperCase() === 'ALL') {
        return isCurrentPageHome() ? '#home' : getIndexBaseUrl();
    }
    const slug = (norm.toUpperCase() === 'BOOKS') ? 'books' : categorySlug(norm);
    if (!slug) return isCurrentPageHome() ? '#home' : getIndexBaseUrl();
    if (isCurrentPageHome()) {
        return `#${slug}`;
    }
    const base = getIndexBaseUrl();
    return base === '/' ? `/#${slug}` : `${base}#${slug}`;
}

function getCategoryDisplayLabel(cat) {
    if (typeof window !== 'undefined' && typeof window.categoryLabel === 'function') {
        return window.categoryLabel(cat);
    }
    const c = normalizeCategoryName(cat);
    if (!c) return 'HISTORY';
    if (c.toUpperCase() === 'BOOKS') return 'Books';
    return getCachedCategoryName(c) || c;
}

function handleCategoryLinkClick(event, cat) {
    if (event) {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        if (typeof event.stopPropagation === 'function') event.stopPropagation();
    }
    const norm = normalizeCategoryName(cat);
    const upper = norm ? norm.toUpperCase() : 'ALL';
    if (typeof window !== 'undefined' && typeof window.switchToCategory === 'function') {
        window.switchToCategory(upper);
        return false;
    }
    return true;
}

/**
 * Generates an accessible, styled clickable anchor tag for any category.
 *
 * @param {string} name - Raw category name (e.g. "HISTORY", "STUDY", "BOOKS")
 * @param {object} [options]
 * @param {string} [options.variant] - 'bracket' | 'pill' | 'featured-pill' | 'category-featured-badge' | 'section-header' | 'carousel' | 'article-badge'
 * @param {string} [options.className] - Additional CSS classes
 * @param {object} [options.theme] - Theme styling object with { color, badgeBorder, badgeText }
 * @param {string} [options.displayText] - Custom display label override
 * @returns {string} HTML markup for category tag
 */
function categoryTag(name, options = {}) {
    const raw = name || 'HISTORY';
    const norm = normalizeCategoryName(raw);
    const upper = norm.toUpperCase();
    const url = categoryUrl(norm);
    const displayText = options.displayText || (options.variant === 'section-header' && upper === 'ALL' ? 'പുതിയ ലേഖനങ്ങൾ' : getCategoryDisplayLabel(norm));
    const safeText = escapeCategoryHtml(displayText);
    const ariaLabel = `${escapeCategoryHtml(norm || safeText)} വിഭാഗത്തിലെ ലേഖനങ്ങൾ`;
    const theme = options.theme || null;
    const customClass = options.className || '';
    const variant = options.variant || 'default';

    let innerContent = safeText;
    let variantClasses = '';
    let extraStyles = '';

    if (variant === 'bracket') {
        innerContent = `[${safeText}]`;
        variantClasses = 'category-tag-bracket';
    } else if (variant === 'featured-pill') {
        innerContent = safeText;
        variantClasses = 'featured-category-pill';
    } else if (variant === 'category-featured-badge') {
        const dotColor = (theme && theme.color) ? theme.color : '#f59e0b';
        innerContent = `<span class="w-1.5 h-1.5 rounded-full inline-block flex-shrink-0" style="background-color: ${dotColor};"></span><span>FEATURED · ${safeText}</span>`;
        variantClasses = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] sm:text-[11px] font-black uppercase tracking-wider bg-black/75 backdrop-blur-md text-white border border-white/25 shadow-sm font-english';
    } else if (variant === 'section-header') {
        const dotColor = (theme && theme.color) ? theme.color : '#923e1b';
        const textCls = (theme && theme.badgeText) ? theme.badgeText : 'text-[#923e1b] dark:text-[#f87171]';
        innerContent = `<span class="w-2 h-2 rounded-full inline-block flex-shrink-0" style="background-color: ${dotColor};"></span><span class="font-english text-xs font-black tracking-wider uppercase ${textCls}">${safeText}</span>`;
        variantClasses = 'category-section-title-link';
    } else if (variant === 'carousel') {
        innerContent = safeText;
        variantClasses = 'carousel-card-cat category-badge-pill';
    } else if (variant === 'article-badge') {
        innerContent = safeText;
        variantClasses = 'category-badge font-english uppercase';
    } else {
        variantClasses = 'category-badge-pill';
    }

    if (theme && theme.color && !variantClasses.includes('bg-black/75')) {
        const darkAccent = theme.darkColor || '#f87171';
        extraStyles = `style="--cat-accent: ${theme.color}; --cat-accent-dark: ${darkAccent};"`;
    }

    return `<a href="${escapeCategoryHtml(url)}" class="category-pill-link ${variantClasses} ${customClass}" data-category="${escapeCategoryHtml(upper)}" aria-label="${ariaLabel}" title="${safeText} വിഭാഗത്തിലെ ലേഖനങ്ങൾ" onclick="if(window.handleCategoryLinkClick) return window.handleCategoryLinkClick(event, '${escapeCategoryHtml(upper)}'); event.stopPropagation();" ${extraStyles}>${innerContent}</a>`;
}

// Global window registration
if (typeof window !== 'undefined') {
    window.escapeCategoryHtml = escapeCategoryHtml;
    window.normalizeCategoryName = normalizeCategoryName;
    window.categorySlug = categorySlug;
    window.categoryUrl = categoryUrl;
    window.getCategoryDisplayLabel = getCategoryDisplayLabel;
    window.handleCategoryLinkClick = handleCategoryLinkClick;
    window.categoryTag = categoryTag;
}

// ES module exports for bundlers
export {
    escapeCategoryHtml,
    normalizeCategoryName,
    categorySlug,
    categoryUrl,
    getCategoryDisplayLabel,
    handleCategoryLinkClick,
    categoryTag
};
