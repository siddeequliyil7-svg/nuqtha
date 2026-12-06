/**
 * NUQTHA — Dynamic Open Graph (OG) & Twitter Card Meta Tag Injector
 * Serverless function for Vercel. Fetches article or book from Firestore and injects
 * dynamic metadata for social media crawlers (WhatsApp, Facebook, Twitter, Telegram, etc.)
 */

import fs from "fs";
import path from "path";
import { resolveFirebaseProjectId } from "../js/firebase-project.js";
import { isExcludedPublicRecord } from "../js/public-status.js";

const FIRESTORE_PROJECT_ID = resolveFirebaseProjectId(process.env.VITE_FIREBASE_PROJECT_ID);
const FIRESTORE_API_KEY = "AIzaSyBTKoMKudzOtgv-BY5jlgs7dNl62S9e3HE";
const DEFAULT_SITE_TITLE = "NUQTHA - നുഖ്ത | Malayalam Publishing Platform";
const DEFAULT_SITE_DESC = "A modern Malayalam personal publishing platform and newsroom with realtime articles, category feeds, reader mode, and admin publisher.";
const DEFAULT_BANNER = "https://nuqtha.vercel.app/og-cover.svg";
const DOMAIN = "https://nuqtha.vercel.app";
const ALLOWED_COLLECTIONS = new Set(["articles", "books", "authors", "categories"]);
const CONTENT_COLLECTIONS = new Set(["articles", "books"]);
const ALLOWED_PAGE_REDIRECT_HOSTS = new Set(["nuqtha.vercel.app", "nuqtha-official.vercel.app"]);
const ALLOWED_IMAGE_HOSTS = new Set([
    "firebasestorage.googleapis.com",
    "nuqtha.vercel.app",
    "nuqtha-c0900.firebasestorage.app",
    "storage.googleapis.com",
    "nuqtha-official.vercel.app"
]);

function isAllowedUrlHost(hostname = "", allowedHosts = ALLOWED_IMAGE_HOSTS) {
    const lower = String(hostname || "").trim().toLowerCase();
    if (allowedHosts.has(lower)) return true;
    if (allowedHosts === ALLOWED_IMAGE_HOSTS) {
        return lower.endsWith(".public.blob.vercel-storage.com") || lower.endsWith(".blob.vercel-storage.com");
    }
    return false;
}

function validateHttpsAllowlistUrl(rawUrl, allowedHosts = ALLOWED_IMAGE_HOSTS) {
    if (!rawUrl || typeof rawUrl !== "string") return "";
    const trimmed = rawUrl.trim();
    if (!trimmed) return "";
    try {
        const parsed = trimmed.startsWith("/") && !trimmed.startsWith("//")
            ? new URL(trimmed, DOMAIN)
            : new URL(trimmed);
        if (parsed.protocol !== "https:") return "";
        if (parsed.username || parsed.password) return "";
        if (!isAllowedUrlHost(parsed.hostname, allowedHosts)) return "";
        return parsed.href;
    } catch (_) {
        return "";
    }
}

function stripLeadingPrefix(value = "", prefix = "") {
    const text = String(value || "");
    if (!prefix) return text;
    return text.startsWith(prefix) ? text.slice(prefix.length) : text;
}

function escapeHtml(str = "") {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

function cleanText(text = "", maxLen = 200) {
    if (!text) return "";
    const clean = text.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
    if (clean.length <= maxLen) return clean;
    return clean.slice(0, maxLen).trim() + "…";
}

function getRemoteImage(fields) {
    for (const name of ["thumbnailUrl", "ogImage", "imageUrl", "coverImage", "coverUrl", "thumbnail", "thumbUrl", "image", "cover"]) {
        const value = fields?.[name]?.stringValue?.trim();
        const validated = validateHttpsAllowlistUrl(value, ALLOWED_IMAGE_HOSTS);
        if (validated) return validated;
    }
    return "";
}

function hasInlineImage(fields) {
    if (!fields) return false;
    for (const name of ["imageUrl", "ogImage", "thumbnailUrl", "thumbUrl", "imageBase64", "coverBase64", "coverImage", "thumbnail", "image", "cover"]) {
        const val = fields[name]?.stringValue?.trim();
        if (val && (val.startsWith("data:image/") || val.length > 100)) return true;
    }
    return false;
}

function isPubliclyPublished(fields = {}, docId = "") {
    if (!fields || typeof fields !== "object") return false;
    if (fields.visible?.booleanValue === false) return false;
    const status = fields.status?.stringValue;
    if (typeof status !== "string") return false;
    const normalized = status.trim().toLowerCase();
    if (normalized !== "published" && normalized !== "approved") return false;
    return !isExcludedPublicRecord({
        id: docId,
        slug: fields.slug?.stringValue || "",
        bookSlug: fields.bookSlug?.stringValue || "",
        title: fields.title?.stringValue || "",
        bookTitle: fields.bookTitle?.stringValue || "",
        bookName: fields.bookName?.stringValue || "",
        type: fields.type?.stringValue || "",
        category: fields.category?.stringValue || "",
        isBook: fields.isBook?.booleanValue === true
    });
}

function slugifyText(str = "") {
    if (!str) return "";
    return String(str)
        .normalize("NFC")
        .replace(/\u0D23\u0D4D\u200D/g, "\u0D7A")
        .replace(/\u0D28\u0D4D\u200D/g, "\u0D7B")
        .replace(/\u0D30\u0D4D\u200D/g, "\u0D7C")
        .replace(/\u0D32\u0D4D\u200D/g, "\u0D7D")
        .replace(/\u0D33\u0D4D\u200D/g, "\u0D7E")
        .replace(/\u0D15\u0D4D\u200D/g, "\u0D7F")
        .replace(/[\u200B-\u200D\uFEFF]/g, "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9\u0D00-\u0D7F]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

async function fetchArticle(idOrSlug, bookSlug = "", includeDrafts = false) {
    if (!idOrSlug) return null;
    const cleanId = decodeURIComponent(idOrSlug).trim();
    const cleanNoPrefix = cleanId.replace(/^(?:story|book|article)[\/\\]+/gi, "").replace(/^\/+|\/+$/g, "");
    const bSlug = bookSlug ? decodeURIComponent(bookSlug).trim().replace(/^(?:story|book|article)[\/\\]+/gi, "") : "";

    const candidateSlugs = Array.from(new Set([
        cleanId,
        cleanNoPrefix,
        bSlug ? `story/${bSlug}/${cleanNoPrefix}` : "",
        bSlug ? `${bSlug}/${cleanNoPrefix}` : "",
        `story/${cleanNoPrefix}`,
        `book/${cleanNoPrefix}`,
        slugifyText(cleanNoPrefix),
        slugifyText(cleanId)
    ])).filter(Boolean);

    const collections = ["articles", "books"];
    const isSafeDocId = Boolean(cleanId) && cleanId.length <= 200 && !cleanId.includes("/") && !cleanId.includes("..");

    // 1. Direct fetch by ID across articles and books
    let directMatch = null;
    let directDraft = null;
    if (isSafeDocId) {
        for (const col of collections) {
            if (!ALLOWED_COLLECTIONS.has(col) || !CONTENT_COLLECTIONS.has(col)) continue;
            try {
                const docUrl = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/${col}/${encodeURIComponent(cleanId)}?key=${FIRESTORE_API_KEY}`;
                const res = await fetch(docUrl);
                if (res.ok) {
                    const data = await res.json();
                    if (data && data.fields) {
                        const match = { id: cleanId, fields: data.fields, collection: col };
                        if (isPubliclyPublished(data.fields, cleanId)) directMatch = directMatch || match;
                        else directDraft = directDraft || match;
                    }
                }
            } catch (_) {}
        }
    }
    if (directDraft) return includeDrafts ? directDraft : null;
    if (directMatch) return directMatch;

    // 2. Structured query with IN filter for candidates across articles and books
    let slugMatch = null;
    let slugDraft = null;
    for (const col of collections) {
        try {
            const queryUrl = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents:runQuery?key=${FIRESTORE_API_KEY}`;
            const queryBody = {
                structuredQuery: {
                    from: [{ collectionId: col }],
                    where: {
                        compositeFilter: {
                            op: "AND",
                            filters: [
                                {
                                    fieldFilter: {
                                        field: { fieldPath: "slug" },
                                        op: "IN",
                                        value: {
                                            arrayValue: {
                                                values: candidateSlugs.map(s => ({ stringValue: s }))
                                            }
                                        }
                                    }
                                },
                                {
                                    fieldFilter: {
                                        field: { fieldPath: "status" },
                                        op: "EQUAL",
                                        value: { stringValue: "published" }
                                    }
                                }
                            ]
                        }
                    },
                    limit: 1
                }
            };
            const res = await fetch(queryUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(queryBody)
            });
            if (res.ok) {
                const results = await res.json();
                const matched = Array.isArray(results) ? results.find(r => r && r.document)?.document : null;
                if (matched) {
                    const docId = matched.name ? matched.name.split("/").pop() : cleanId;
                    const match = { id: docId, fields: matched.fields || {}, collection: col };
                    if (isPubliclyPublished(matched.fields || {}, docId)) slugMatch = slugMatch || match;
                    else slugDraft = slugDraft || match;
                }
            }
        } catch (_) {}
    }
    if (slugDraft) return includeDrafts ? slugDraft : null;
    if (slugMatch) return slugMatch;

    // 3. Scan recent documents across articles and books as fallback
    let fallbackMatch = null;
    let fallbackDraft = null;
    for (const col of collections) {
        try {
            const listUrl = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents:runQuery?key=${FIRESTORE_API_KEY}`;
            const res = await fetch(listUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    structuredQuery: {
                        from: [{ collectionId: col }],
                        where: {
                            fieldFilter: {
                                field: { fieldPath: "status" },
                                op: "EQUAL",
                                value: { stringValue: "published" }
                            }
                        },
                        limit: 100
                    }
                })
            });
            if (res.ok) {
                const results = await res.json();
                const documents = (results || []).map(result => result.document).filter(Boolean);
                if (documents.length) {
                    const targetSlug = slugifyText(cleanNoPrefix);
                    for (const doc of documents) {
                        const fields = doc.fields || {};
                        const titleSlug = slugifyText(fields.title?.stringValue || "");
                        const docId = doc.name ? doc.name.split("/").pop() : "";
                        const itemSlug = fields.slug?.stringValue || "";
                        const itemNoPrefix = itemSlug.split("/").pop();

                        if (
                            (
                                candidateSlugs.includes(itemSlug) ||
                                itemNoPrefix === cleanNoPrefix ||
                                itemNoPrefix === targetSlug ||
                                itemSlug.endsWith(`/${cleanNoPrefix}`) ||
                                itemSlug.endsWith(`/${targetSlug}`) ||
                                titleSlug === targetSlug ||
                                docId === cleanId ||
                                docId === cleanNoPrefix
                            )
                        ) {
                            const match = { id: docId, fields, collection: col };
                            if (isPubliclyPublished(fields, docId)) fallbackMatch = fallbackMatch || match;
                            else fallbackDraft = fallbackDraft || match;
                        }
                    }
                }
            }
        } catch (_) {}
    }

    if (fallbackDraft) return includeDrafts ? fallbackDraft : null;
    return fallbackMatch;
}

export default async function handler(req, res) {
    let rawId = (req.query?.slug || req.query?.id || req.query?.chapterSlug || req.query?.articleId || "").trim();
    let bookSlug = (req.query?.bookSlug || "").trim();
    let isEdition = req.query?.edition === "true" || req.query?.edition === true;

    // Parse URL query if req.query is incomplete (common with custom vercel rewrites)
    if ((!rawId || !bookSlug) && req.url) {
        try {
            const u = new URL(req.url, DOMAIN);
            if (!rawId) rawId = (u.searchParams.get("slug") || u.searchParams.get("id") || u.searchParams.get("chapterSlug") || u.searchParams.get("articleId") || "").trim();
            if (!bookSlug) bookSlug = (u.searchParams.get("bookSlug") || "").trim();
            if (!isEdition) isEdition = u.searchParams.get("edition") === "true";
        } catch (_) {}
    }

    const userAgent = req.headers["user-agent"] || "";

    // Check if requester is a bot/crawler
    const isBot = /facebookexternalhit|Facebot|Twitterbot|WhatsApp|TelegramBot|LinkedInBot|Slackbot|Discordbot|SkypeUriPreview|Googlebot|bingbot|crawler|spider|bot/i.test(userAgent);

    // Resolve clean share path
    let cleanPath = "/";
    if (rawId) {
        if (bookSlug) {
            cleanPath = `/story/${encodeURIComponent(bookSlug)}/${encodeURIComponent(rawId)}`;
        } else if (isEdition) {
            cleanPath = `/book/${encodeURIComponent(rawId)}`;
        } else {
            cleanPath = `/story/${encodeURIComponent(rawId)}`;
        }
    }

    // If a human visits /api/og directly in their browser, redirect to the clean story path
    if (!isBot && rawId && !req.query?.debug) {
        const redirectTarget = validateHttpsAllowlistUrl(`${DOMAIN}${cleanPath}`, ALLOWED_PAGE_REDIRECT_HOSTS);
        if (!redirectTarget) {
            return res.status(404).send("Not found");
        }
        return res.redirect(302, redirectTarget);
    }

    let title = DEFAULT_SITE_TITLE;
    let description = DEFAULT_SITE_DESC;
    let imageUrl = DEFAULT_BANNER;
    let imageMime = "image/png";
    let shareUrl = `${DOMAIN}${cleanPath}`;
    let articleId = rawId;

    if (rawId) {
        let article = await fetchArticle(rawId, bookSlug);

        if (article?.fields) {
            const linkedBookId = article.fields.bookId?.stringValue ||
                article.fields.parentBookId?.stringValue ||
                article.fields.bookName?.stringValue;
            if (linkedBookId) {
                const linkedBook = await fetchArticle(linkedBookId, "", true);
                if (linkedBook?.fields && !isPubliclyPublished(linkedBook.fields, linkedBook.id)) article = null;
            }
        }

        if (article && article.fields) {
            articleId = article.id || rawId;
            const f = article.fields;

            if (f.title?.stringValue) {
                title = cleanText(f.title.stringValue, 120);
            }
            if (f.excerpt?.stringValue) {
                description = cleanText(f.excerpt.stringValue, 200);
            } else if (f.content?.stringValue) {
                description = cleanText(f.content.stringValue, 200);
            } else if (f.introduction?.stringValue) {
                description = cleanText(f.introduction.stringValue, 200);
            }

            // Image resolution
            let rawImage = getRemoteImage(f);
            let hasInline = hasInlineImage(f);

            // Fallback: If chapter has no own image, inherit from published parent book
            if (!rawImage && !hasInline && (f.bookId?.stringValue || f.bookName?.stringValue || f.parentBookId?.stringValue)) {
                const parentKey = f.parentBookId?.stringValue || f.bookId?.stringValue || f.bookName?.stringValue;
                const bookDoc = await fetchArticle(parentKey, "", false);
                if (bookDoc && bookDoc.fields) {
                    rawImage = getRemoteImage(bookDoc.fields);
                    if (!rawImage && hasInlineImage(bookDoc.fields)) {
                        hasInline = true;
                    }
                }
            }

            const safeRemoteImage = validateHttpsAllowlistUrl(rawImage, ALLOWED_IMAGE_HOSTS);
            if (safeRemoteImage) {
                imageUrl = safeRemoteImage;
                imageMime = imageUrl.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
            } else if (hasInline) {
                imageUrl = `${DOMAIN}/api/image?id=${encodeURIComponent(articleId)}`;
                imageMime = "image/jpeg";
            } else {
                imageUrl = DEFAULT_BANNER;
                imageMime = "image/svg+xml";
            }

            // Refine clean share path based on resolved article type & bookName
            const artSlug = f.slug?.stringValue || slugifyText(f.title?.stringValue) || articleId;
            const isBookDoc = article.collection === "books" || f.type?.stringValue === "BOOK" || isEdition;
            if (isBookDoc) {
                shareUrl = `${DOMAIN}/book/${encodeURIComponent(stripLeadingPrefix(artSlug, "book/"))}`;
            } else if (f.bookName?.stringValue || bookSlug) {
                const bSlug = bookSlug || f.bookSlug?.stringValue || slugifyText(f.bookName.stringValue);
                const strippedStory = stripLeadingPrefix(artSlug, "story/");
                const cSlug = stripLeadingPrefix(strippedStory, bSlug ? `${bSlug}/` : "");
                shareUrl = `${DOMAIN}/story/${encodeURIComponent(bSlug)}/${encodeURIComponent(cSlug)}`;
            } else {
                shareUrl = `${DOMAIN}/story/${encodeURIComponent(stripLeadingPrefix(artSlug, "story/"))}`;
            }
            shareUrl = validateHttpsAllowlistUrl(shareUrl, ALLOWED_PAGE_REDIRECT_HOSTS) || DOMAIN;
        }
    }

    const metaTagsBlock = `
    <!-- Dynamically Injected Open Graph (OG) & Twitter Cards by NUQTHA Serverless -->
    <title>${escapeHtml(title)} | NUQTHA</title>
    <meta name="description" content="${escapeHtml(description)}" />
    <link rel="canonical" href="${escapeHtml(shareUrl)}" />

    <!-- Open Graph / WhatsApp / Facebook -->
    <meta property="og:site_name" content="NUQTHA - നുഖ്ത" />
    <meta property="og:type" content="article" />
    <meta property="og:url" content="${escapeHtml(shareUrl)}" />
    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:description" content="${escapeHtml(description)}" />
    <meta property="og:image" content="${escapeHtml(imageUrl)}" />
    <meta property="og:image:secure_url" content="${escapeHtml(imageUrl)}" />
    <meta property="og:image:type" content="${escapeHtml(imageMime)}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="${escapeHtml(title)}" />

    <!-- Twitter Card -->
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:url" content="${escapeHtml(shareUrl)}" />
    <meta name="twitter:title" content="${escapeHtml(title)}" />
    <meta name="twitter:description" content="${escapeHtml(description)}" />
    <meta name="twitter:image" content="${escapeHtml(imageUrl)}" />
    <meta name="twitter:image:alt" content="${escapeHtml(title)}" />
    `;

    // Try reading article.html or dist/article.html to deliver full page
    let baseHtml = "";
    const possiblePaths = [
        path.join(process.cwd(), "dist", "article.html"),
        path.join(process.cwd(), "article.html")
    ];

    for (const p of possiblePaths) {
        if (fs.existsSync(p)) {
            try {
                baseHtml = fs.readFileSync(p, "utf8");
                break;
            } catch (_) {}
        }
    }

    let finalHtml = "";
    if (baseHtml) {
        // Strip out existing generic title and og meta tags in <head>
        let cleanedHead = baseHtml
            .replace(/<title>.*?<\/title>/gi, "")
            .replace(/<meta\s+name=["']description["'][^>]*>/gi, "")
            .replace(/<link\s+rel=["']canonical["'][^>]*>/gi, "")
            .replace(/<meta\s+property=["']og:[^"']*["'][^>]*>/gi, "")
            .replace(/<meta\s+name=["']twitter:[^"']*["'][^>]*>/gi, "");

        // Inject dynamic meta block right inside <head>
        finalHtml = cleanedHead.replace("<head>", `<head>\n${metaTagsBlock}`);
    } else {
        // High-fidelity fallback HTML for bots & redirect for browsers
        finalHtml = `<!DOCTYPE html>
<html lang="ml">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    ${metaTagsBlock}
    <script>
        // Smoothly redirect human visitors to the client reader view
        if (!navigator.userAgent.match(/bot|crawler|spider|facebook|twitter|whatsapp|telegram/i)) {
            window.location.replace("${escapeHtml(shareUrl)}");
        }
    </script>
</head>
<body style="font-family: sans-serif; padding: 2rem; text-align: center; background: #FAF9F5; color: #1F1A14;">
    <h2>${escapeHtml(title)}</h2>
    <p>${escapeHtml(description)}</p>
    <p><a href="${escapeHtml(shareUrl)}" style="color: #b4532c; font-weight: bold;">ലേഖനം വായിക്കുക (Read on NUQTHA) &rarr;</a></p>
</body>
</html>`;
    }

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, max-age=0");
    return res.status(200).send(finalHtml);
}
