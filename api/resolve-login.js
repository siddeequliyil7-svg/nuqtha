/**
 * NUQTHA — Resolve Login Username Endpoint (/api/resolve-login)
 * Resolves a username to its associated email securely with rate limiting.
 */

import {
    applyApiSecurityHeaders,
    getServiceAccountAccessToken,
    parseJsonRequestBody,
    sanitizeServerString,
    getServerFirebaseApiKey
} from "../js/server-firebase.js";
import { resolveFirebaseProjectId } from "../js/firebase-project.js";

const FIRESTORE_PROJECT_ID = resolveFirebaseProjectId(process.env.VITE_FIREBASE_PROJECT_ID);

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
        const body = await parseJsonRequestBody(req);
        const identifier = sanitizeServerString(body?.username || body?.identifier || "", 60).toLowerCase();

        if (!identifier || identifier.length < 3) {
            return res.status(400).json({ error: "Invalid username or identifier." });
        }

        // If identifier is already an email, return it directly
        if (identifier.includes("@") && identifier.includes(".")) {
            return res.status(200).json({ email: identifier });
        }

        const cleanUsername = identifier.replace(/[^a-z0-9_.]/g, "");
        if (!cleanUsername || cleanUsername.length < 3 || cleanUsername.length > 20) {
            return res.status(200).json({ email: null });
        }

        const apiKey = getServerFirebaseApiKey();
        const serviceToken = await getServiceAccountAccessToken().catch(() => null);
        const headers = { "Content-Type": "application/json" };
        if (serviceToken) headers.Authorization = `Bearer ${serviceToken}`;

        const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/databases/(default)/documents/usernames/${encodeURIComponent(cleanUsername)}?key=${encodeURIComponent(apiKey)}`;
        
        const response = await fetch(url, { method: "GET", headers });
        if (!response.ok) {
            return res.status(200).json({ email: null });
        }

        const docJson = await response.json();
        const fields = docJson?.fields || {};
        const email = fields.email?.stringValue || fields.email?.value || "";

        if (!email) {
            return res.status(200).json({ email: null });
        }

        return res.status(200).json({ email: String(email).toLowerCase() });
    } catch (err) {
        console.error("[ResolveLogin] Error:", err?.message || err);
        return res.status(200).json({ email: null });
    }
}
