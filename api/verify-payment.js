/**
 * NUQTHA — Client Payment Verification Endpoint
 *
 * Verifies the caller's Firebase ID token, validates Razorpay's HMAC SHA-256
 * checkout signature (orderId|paymentId), and persists a deterministic UID-bound
 * purchase record in Firestore `purchases/{uid}__{bookId}`.
 */

import crypto from "crypto";
import {
    applyApiSecurityHeaders,
    getRazorpayServerConfig,
    normalizeIndianMobile,
    parseJsonRequestBody,
    resolveBookForCheckout,
    sanitizeBuyerText,
    sanitizeServerString,
    timingSafeHexEquals,
    tryGetAuthenticatedAdmin,
    upsertPurchaseRecord,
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
        const { keySecret, diagnostics } = getRazorpayServerConfig();
        if (!keySecret) {
            console.error("[VerifyPayment] Razorpay verification is not configured on the server.", {
                missing: ["RAZORPAY_KEY_SECRET"],
                presentEnvNames: diagnostics.presentRazorpayEnvNames,
                placeholderVars: diagnostics.placeholderVars,
                vercelEnv: diagnostics.vercelEnv
            });
            const { isAdmin } = await tryGetAuthenticatedAdmin(req);
            if (isAdmin) {
                return res.status(503).json({
                    error: "Razorpay secret is not configured on the server (missing RAZORPAY_KEY_SECRET)."
                });
            }
            return res.status(503).json({
                error: "Payment verification is temporarily unavailable. Please contact support."
            });
        }

        const authUser = await verifyFirebaseIdToken(req);
        if (authUser.emailVerified !== true && authUser.email_verified !== true) {
            return res.status(403).json({
                error: "പെയ്‌മെന്റ് സ്ഥിരീകരിക്കുന്നതിന് മുമ്പ് ദയവായി നിങ്ങളുടെ ഇമെയിൽ വെരിഫൈ ചെയ്യൂ.",
                code: "EMAIL_NOT_VERIFIED"
            });
        }

        const body = await parseJsonRequestBody(req);
        const cleanPaymentId = sanitizeServerString(body.paymentId, 100);
        const cleanOrderId = sanitizeServerString(body.orderId, 100);
        const cleanSignature = sanitizeServerString(body.signature, 200);
        const cleanBookId = sanitizeServerString(body.bookId, 120);

        if (!cleanPaymentId || !cleanOrderId || !cleanSignature || !cleanBookId) {
            return res.status(400).json({
                error: "Missing required paymentId, orderId, signature, or bookId."
            });
        }

        if (!/^pay_[a-zA-Z0-9]+$/.test(cleanPaymentId) || !/^order_[a-zA-Z0-9]+$/.test(cleanOrderId)) {
            return res.status(400).json({ error: "Invalid Razorpay paymentId or orderId format." });
        }

        const expectedSig = crypto
            .createHmac("sha256", keySecret)
            .update(`${cleanOrderId}|${cleanPaymentId}`)
            .digest("hex");

        if (!timingSafeHexEquals(expectedSig, cleanSignature)) {
            console.warn("[VerifyPayment] Signature verification failed for order:", cleanOrderId);
            return res.status(400).json({ error: "Payment signature verification failed." });
        }

        const book = await resolveBookForCheckout(cleanBookId, authUser.idToken);
        const authoritativeTitle = book?.title || sanitizeServerString(body.bookTitle, 150, "Premium Book");
        const authoritativeAmount = book?.price || (Number(body.amount) || 0);

        const rawBuyer = body?.buyerDetails || body || {};
        const buyerName = sanitizeBuyerText(rawBuyer.buyerName || rawBuyer.name || authUser.name || "", 60);
        const mobileCheck = normalizeIndianMobile(rawBuyer.buyerMobile || rawBuyer.mobile || "");
        const buyerMobile = mobileCheck.valid ? mobileCheck.mobile : "";
        const buyerPlace = sanitizeBuyerText(rawBuyer.buyerPlace || rawBuyer.place || "", 80);
        const buyerDistrict = sanitizeBuyerText(rawBuyer.buyerDistrict || rawBuyer.district || "", 50);

        const persistResult = await upsertPurchaseRecord({
            uid: authUser.uid,
            bookId: book?.id || cleanBookId,
            bookTitle: authoritativeTitle,
            userEmail: authUser.email || sanitizeServerString(body.userEmail, 150).toLowerCase(),
            userName: authUser.name || sanitizeServerString(body.userName, 100, "വായനക്കാരൻ"),
            amount: authoritativeAmount,
            currency: "INR",
            paymentId: cleanPaymentId,
            orderId: cleanOrderId,
            source: "client_verified",
            verified: true,
            userIdToken: authUser.idToken,
            buyerName,
            buyerMobile,
            buyerPlace,
            buyerDistrict
        });

        return res.status(200).json({
            success: true,
            verified: true,
            bookId: book?.id || cleanBookId,
            userId: authUser.uid,
            paymentId: cleanPaymentId,
            orderId: cleanOrderId,
            purchaseId: persistResult.purchaseId,
            alreadyExists: persistResult.alreadyExists
        });
    } catch (err) {
        const status = Number(err?.status) || 500;
        if (status >= 500) {
            console.error("[VerifyPayment] Error:", err);
            const { isAdmin } = await tryGetAuthenticatedAdmin(req);
            return res.status(status).json({
                error: isAdmin
                    ? (err?.message || "Internal Server Error")
                    : "Payment verification is temporarily unavailable. Please contact support."
            });
        }
        return res.status(status).json({ error: err?.message || "Request could not be processed." });
    }
}
