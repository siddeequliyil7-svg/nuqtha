/**
 * Regression tests for Direct Audio Upload & HTML5 Audio Player feature (replacing SpeechSynthesis TTS)
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateAndSanitizeArticleForSave, normalizeArticleDoc } from "../schema-validator.js";

console.log("==================================================");
console.log("RUNNING ARTICLE HTML5 AUDIO PLAYER & UPLOAD TESTS");
console.log("==================================================");

const articleHtml = fs.readFileSync("article.html", "utf8");
const adminHtml = fs.readFileSync("admin.html", "utf8");
const adminJs = fs.readFileSync("admin.js", "utf8");

assert.ok(!articleHtml.includes('id="tts-player-widget"'), "article.html must remove automatic #tts-player-widget");
assert.ok(!articleHtml.includes("speechSynthesis"), "article.html must not use automatic SpeechSynthesis TTS");
assert.ok(articleHtml.includes('id="article-audio-player-container"'), "article.html must contain #article-audio-player-container");
assert.ok(articleHtml.includes('id="article-html5-audio"'), "article.html must contain HTML5 <audio id=\"article-html5-audio\">");
assert.ok(articleHtml.includes("renderArticleAudioPlayer"), "article.html must define renderArticleAudioPlayer");

assert.ok(adminHtml.includes('id="art-audio-input"'), "admin.html must contain #art-audio-input");
assert.ok(adminHtml.includes('id="art-audio-preview"'), "admin.html must contain #art-audio-preview");
assert.ok(adminHtml.includes('id="remove-art-audio-btn"'), "admin.html must contain #remove-art-audio-btn");
assert.ok(adminJs.includes("initAudioUpload"), "admin.js must initialize initAudioUpload");
assert.ok(adminJs.includes("audioUrl: resolvedAudioUrl"), "admin.js must pass resolved audioUrl when saving article");

const saved = validateAndSanitizeArticleForSave({
    title: "Audio Test Article",
    category: "history",
    content: "Some article body content here.",
    audioUrl: "https://firebasestorage.googleapis.com/v0/b/example/o/audio.mp3"
});
assert.equal(saved.audioUrl, "https://firebasestorage.googleapis.com/v0/b/example/o/audio.mp3");

const savedCleared = validateAndSanitizeArticleForSave({
    title: "No Audio Article",
    category: "history",
    content: "Some article body content here.",
    audioUrl: ""
});
assert.equal(savedCleared.audioUrl, "");

const normalized = normalizeArticleDoc({
    title: "Audio Normalized",
    audioUrl: "https://cdn.example.com/clip.mp3"
}, "art-audio-1");
assert.equal(normalized.audioUrl, "https://cdn.example.com/clip.mp3");

console.log("  [OK] Direct audio upload, schema audioUrl persistence, and HTML5 audio reader verified.");
console.log("==================================================");
console.log("PASS: ALL ARTICLE AUDIO TESTS PASSED!");
console.log("==================================================");
