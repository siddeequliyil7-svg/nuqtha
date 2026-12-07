/**
 * NUQTHA — Secure Chapter Content API Endpoint
 *
 * Verifies authenticated Firebase ID token via Firebase Admin, checks whether the book
 * is free, whether the user is an admin, or whether a confirmed purchase record
 * exists in Firestore (`purchases/{uid}__{bookId}`). Only returns full chapter
 * text content if authorized.
 */

import {
    applyApiSecurityHeaders,
    FIRESTORE_PROJECT_ID,
    getServiceAccountAccessToken,
    parseJsonRequestBody,
    resolveBookForCheckout,
    sanitizeServerString,
    verifyFirebaseIdToken
} from "../js/server-firebase.js";

export default async function handler(req, res) {
    applyApiSecurityHeaders(res, "POST, OPTIONS");

    if (req.method === "OPTIONS") {
        if (typeof res.end === "function" && typeof res.status === "function") {
            return res.status(204).end();
        }
        return res.status(204).json({});
    }

    if (req.method !== "POST") {
        return res.status(405).json({ error: "Method Not Allowed" });
    }

    try {
        const authUser = await verifyFirebaseIdToken(req);
        if (!authUser || !authUser.uid) {
            return res.status(401).json({ error: "Authentication required." });
        }
        if (authUser.emailVerified !== true && authUser.email_verified !== true) {
            return res.status(403).json({
                error: "അധ്യായം വായിക്കാൻ ദയവായി നിങ്ങളുടെ ഇമെയിൽ വെരിഫൈ ചെയ്യൂ.",
                code: "EMAIL_NOT_VERIFIED"
            });
        }

        const body = await parseJsonRequestBody(req);
        const bookId = sanitizeServerString(body.bookId, 120);
        const chapterId = sanitizeServerString(body.chapterId || body.slug, 120);

        if (!bookId || !chapterId) {
            return res.status(400).json({ error: "Missing required bookId or chapterId parameter." });
        }

        const serviceToken = await getServiceAccountAccessToken().catch(() => null);
        const book = await resolveBookForCheckout(bookId, serviceToken || authUser.idToken);
        if (!book) {
            return res.status(404).json({ error: "Book edition not found." });
        }

        // Check if book is free or user is admin
        const isPremium = /^(PAID|PREMIUM)$/i.test(String(book.type || book.bookType || book.accessType || ""));
        const price = Number(book.price) || (isPremium ? 49 : 0);
        const isFree = !isPremium || price === 0;

        const email = String(authUser.email || "").toLowerCase().trim();
        const isAdmin = authUser.email_verified === true && [
            "sayyidsalman314@gmail.com",
            "aboobakersiddeequliyil@gmail.com",
            "admin@nuqtha.com",
            "nuqtha.editor@gmail.com"
        ].includes(email);

        let isAuthorized = isFree || isAdmin;

        if (!isAuthorized) {
            // Check Firestore purchases collection for deterministic doc: purchases/{uid}__{bookId}
            const cleanUid = authUser.uid.replace(/[^a-zA-Z0-9_-]/g, "_");
            const cleanBookId = bookId.replace(/[^a-zA-Z0-9_-]/g, "_");
            const docId = `${cleanUid}__${cleanBookId}`;

            try {
                const projectId = FIRESTORE_PROJECT_ID;
                const token = serviceToken || authUser.idToken;
                const firestoreRes = await fetch(`https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/purchases/${docId}`, {
                    method: "GET",
                    headers: token ? { Authorization: `Bearer ${token}` } : {}
                });
                if (firestoreRes.ok) {
                    const docData = await firestoreRes.json();
                    const fields = docData?.fields || {};
                    const status = fields.status?.stringValue || "";
                    const verified = fields.verified?.booleanValue === true;
                    if (status === "completed" || verified) {
                        isAuthorized = true;
                    }
                }
            } catch (err) {
                console.warn("[GetChapter] Purchase check error:", err?.message || err);
            }
        }

        if (!isAuthorized) {
            return res.status(403).json({
                error: "Access denied. Book is premium and has not been unlocked by this account.",
                locked: true
            });
        }

        // Fetch chapter content from Firestore
        let chapterContent = "";
        let chapterTitle = "";
        let chapterDate = "";

        try {
            const projectId = FIRESTORE_PROJECT_ID;
            const token = serviceToken || authUser.idToken;
            
            // Try fetching chapter by ID or slug from articles/books collection
            const articleRes = await fetch(`https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/articles/${chapterId}`, {
                method: "GET",
                headers: token ? { Authorization: `Bearer ${token}` } : {}
            });
            if (articleRes.ok) {
                const artData = await articleRes.json();
                const fields = artData?.fields || {};
                chapterContent = fields.content?.stringValue || fields.text?.stringValue || "";
                chapterTitle = fields.title?.stringValue || "";
                chapterDate = fields.date?.stringValue || fields.createdAt?.stringValue || "";
            } else if (book.chapters && Array.isArray(book.chapters)) {
                const matched = book.chapters.find(c => c.id === chapterId || c.slug === chapterId);
                if (matched) {
                    chapterContent = matched.content || matched.text || "";
                    chapterTitle = matched.title || "";
                    chapterDate = matched.date || matched.createdAt || "";
                }
            }
        } catch (e) {
            console.warn("[GetChapter] Content fetch error:", e);
        }

        return res.status(200).json({
            bookId,
            chapterId,
            title: chapterTitle,
            content: chapterContent,
            date: chapterDate,
            authorized: true
        });
    } catch (err) {
        const status = Number(err?.status) || 500;
        console.error("[GetChapter] Error:", err);
        return res.status(status).json({ error: err?.message || "Failed to retrieve chapter content." });
    }
}
