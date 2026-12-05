/**
 * NUQTHA — Razorpay Server-Side Webhook Handler
 *
 * Reads the exact raw request body stream for HMAC SHA-256 verification and
 * records verified purchases under deterministic UID-bound documents in Firestore.
 */

import crypto from "crypto";
import {
    applyApiSecurityHeaders,
    getRazorpayServerConfig,
    sanitizeServerString,
    timingSafeHexEquals,
    upsertPurchaseRecord
} from "../js/server-firebase.js";

export const config = {
    api: {
        bodyParser: false
    }
};

async function readRawRequestBody(req) {
    if (Buffer.isBuffer(req.rawBody)) return req.rawBody;
    if (typeof req.rawBody === "string") return Buffer.from(req.rawBody, "utf8");
    if (typeof req.body === "string") return Buffer.from(req.body, "utf8");

    if (req && typeof req[Symbol.asyncIterator] === "function") {
        const chunks = [];
        for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        if (chunks.length > 0) {
            return Buffer.concat(chunks);
        }
    }

    if (req?.body && typeof req.body === "object") {
        return Buffer.from(JSON.stringify(req.body), "utf8");
    }
    return Buffer.alloc(0);
}

export default async function handler(req, res) {
    applyApiSecurityHeaders(res, "POST");

    if (req.method !== "POST") {
        return res.status(405).json({ error: "Method Not Allowed" });
    }

    try {
        const { webhookSecret, diagnostics } = getRazorpayServerConfig();

        if (!webhookSecret) {
            console.error("[Webhook] Razorpay webhook secret is not configured on the server.", {
                presentEnvNames: diagnostics.presentRazorpayEnvNames,
                placeholderVars: diagnostics.placeholderVars,
                vercelEnv: diagnostics.vercelEnv
            });
            return res.status(503).json({
                error: "Payment webhook service is temporarily unavailable."
            });
        }

        const signature = sanitizeServerString(req.headers["x-razorpay-signature"], 200);
        if (!signature) {
            return res.status(400).json({ error: "Missing webhook signature" });
        }

        const rawBuffer = await readRawRequestBody(req);
        if (!rawBuffer.length) {
            return res.status(400).json({ error: "Empty webhook payload" });
        }

        const expectedSignature = crypto
            .createHmac("sha256", webhookSecret)
            .update(rawBuffer)
            .digest("hex");

        if (!timingSafeHexEquals(expectedSignature, signature)) {
            console.warn("[Webhook] Invalid signature mismatch");
            return res.status(400).json({ error: "Invalid signature" });
        }

        const payload = JSON.parse(rawBuffer.toString("utf8"));
        const event = payload.event;

        if (event === "payment.captured" || event === "order.paid") {
            const payment = payload.payload?.payment?.entity;
            if (!payment) {
                return res.status(200).json({ status: "ignored_missing_entity" });
            }

            const paymentId = payment.id;
            const orderId = payment.order_id || "";
            const amount = (Number(payment.amount) || 0) / 100;
            const currency = payment.currency || "INR";
            const userEmail = payment.email || payment.notes?.userEmail || "";
            const userName = payment.notes?.userName || "";
            const bookId = payment.notes?.bookId || payment.notes?.book_id || "";
            const bookTitle = payment.notes?.bookTitle || payment.notes?.book_title || "Premium Book";
            const userId = payment.notes?.userId || payment.notes?.user_id || "";

            if (!bookId || !userId) {
                console.warn("[Webhook] Payment captured without bookId or userId in notes:", paymentId);
                return res.status(200).json({ status: "ignored_missing_metadata" });
            }

            await upsertPurchaseRecord({
                uid: userId,
                bookId,
                bookTitle,
                userEmail,
                userName,
                amount,
                currency,
                paymentId,
                orderId,
                source: "webhook",
                verified: true,
                event
            });
        }

        return res.status(200).json({ status: "ok", received: true });
    } catch (err) {
        const status = Number(err?.status) || 500;
        console.error("[Webhook] Handler error:", err);
        return res.status(status).json({
            error: status >= 500 ? "Payment webhook service error." : (err?.message || "Invalid webhook request.")
        });
    }
}
