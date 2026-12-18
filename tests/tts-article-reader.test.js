/**
 * Regression tests for Listen to Article TTS feature in article.html
 */
import assert from "node:assert/strict";
import fs from "node:fs";

console.log("==================================================");
console.log("RUNNING LISTEN TO ARTICLE TTS TESTS");
console.log("==================================================");

const articleHtml = fs.readFileSync("article.html", "utf8");

assert.ok(articleHtml.includes('id="tts-player-widget"'), "article.html must contain #tts-player-widget");
assert.ok(articleHtml.includes('id="tts-play-btn"'), "article.html must contain #tts-play-btn");
assert.ok(articleHtml.includes('id="tts-voice-select"'), "article.html must contain #tts-voice-select");
assert.ok(articleHtml.includes("setupTTSPlayer"), "article.html must define setupTTSPlayer function");
assert.ok(articleHtml.includes("SpeechSynthesisUtterance"), "article.html must use SpeechSynthesisUtterance");
assert.ok(articleHtml.includes("[\\u0D00-\\u0D7F]"), "article.html must detect Unicode Malayalam range (\\u0D00-\\u0D7F)");
assert.ok(articleHtml.includes("speechSynthesis.cancel()"), "article.html must cancel active utterances on cleanup/stop");

console.log("  [OK] Listen to Article TTS feature, UI elements, Malayalam Unicode detection, and cleanup verified successfully.");
console.log("==================================================");
console.log("PASS: ALL TTS TESTS PASSED!");
console.log("==================================================");
