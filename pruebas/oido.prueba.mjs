import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { handleLyrics, wavSeconds, wordsOf } from "../src/oido.js";
import { LIMITS } from "../src/cuentas.js";
const MONTH_SECONDS = LIMITS.minutes * 60;
import { handleAI } from "../src/ai.js";

function d1() { const db = new DatabaseSync(":memory:"); return { raw: db, prepare(sql) { const st = db.prepare(sql); let a = []; return { bind(...v) { a = v; return this; }, async run() { return { meta: { changes: Number(st.run(...a).changes) } }; }, async first() { return st.get(...a) || null; }, async all() { return { results: st.all(...a) }; } }; } }; }
function wav(sec, rate = 16000, ch = 1) { const n = Math.round(sec * rate) * 2, b = Buffer.alloc(44 + n); b.write("RIFF", 0); b.writeUInt32LE(36 + n, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(ch, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n, 40); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); }
const NOW = Date.UTC(2026, 11, 29, 12), user = { id: "u1", email: "dueno@ejemplo.com" };
const good = { transcription_info: { language: "es" }, segments: [{ words: [{ word: " Hola", start: .5, end: .9 }, { word: " luna", start: 1, end: 1.6 }] }] };
const env = (run = async () => good, x = {}) => { const calls = []; return { DB: d1(), STUDIO_AI_ACCOUNTS: "dueno@ejemplo.com", AI: { run: async (m, o) => { calls.push({ m, o }); return run(m, o); } }, calls, ...x }; };
const go = (e, body = wav(10), q = "?lang=es", u = user, now = NOW) => handleLyrics(new Request("https://x/api/ai/letra" + q, { method: "POST", body }), e, u, { now: () => now });

test("devuelve cada palabra con su tiempo, sin gastar créditos", async () => {
  const e = env(), r = await go(e); assert.equal(r.status, 200); assert.deepEqual(r.body, { lang: "es", words: [["Hola", .5, .9], ["luna", 1, 1.6]] });
  assert.equal(e.calls[0].m, "@cf/openai/whisper-large-v3-turbo"); assert.equal(e.calls[0].o.language, "es"); assert.equal(e.calls[0].o.condition_on_previous_text, false); assert.equal(Buffer.from(e.calls[0].o.audio, "base64").length, wav(10).byteLength);
  const row = e.DB.raw.prepare("SELECT * FROM ai_usage").get(); assert.deepEqual([row.task, row.status, row.credits, row.in_tokens, row.cost_micro], ["letra", "listo", 0, 10, 86]);
});
test("sin idioma, lo descubre el modelo", async () => { const e = env(); await go(e, wav(3), ""); assert.ok(!("language" in e.calls[0].o)); });
test("sin sesión, sin plan o sin Workers AI no se oye nada", async () => {
  const e = env(); assert.equal((await go(e, wav(3), "", null)).status, 401); assert.equal((await go(e, wav(3), "", { id: "u2", email: "x@ejemplo.com" })).status, 403); assert.equal(e.calls.length, 0); assert.equal((await go(env(undefined, { AI: undefined }))).status, 503);
});
test("solo acepta el audio que espera", async () => {
  const e = env(); for (const [b, s] of [[new ArrayBuffer(10), 400], [new TextEncoder().encode("x".repeat(500)).buffer, 400], [wav(3, 44100), 400], [wav(3, 16000, 2), 400], [wav(.1), 400], [wav(41), 413]]) assert.equal((await go(e, b)).status, s);
  assert.equal((await go(e, wav(3), "?lang=klingon")).status, 400); assert.equal(e.calls.length, 0); assert.equal(wavSeconds(wav(40)), 40);
});
test("límite de minutos al mes, y vuelve al mes siguiente", async () => {
  const e = env(); await go(e); e.DB.raw.prepare("UPDATE ai_usage SET in_tokens = ?").run(MONTH_SECONDS - 5); const r = await go(e, wav(10), "", user, NOW + 90000); assert.equal(r.status, 429); assert.equal(r.body.error, "sin_minutos"); assert.equal((await go(e, wav(10), "", user, Date.UTC(2027, 0, 2))).status, 200);
});
test("respeta el tope de dinero del estudio y el de pedidos por minuto", async () => {
  const e = env(); await go(e); e.DB.raw.prepare("UPDATE ai_usage SET cost_micro = 10000000").run(); assert.equal((await go(e, wav(10), "", user, NOW + 90000)).body.error, "tope_estudio");
  const f = env(), all = await Promise.all(Array.from({ length: 45 }, () => go(f, wav(1)))); assert.equal(all.filter((r) => r.status === 200).length, 40); assert.equal(all.find((r) => r.status === 429).body.error, "despacio");
});
test("los pedazos de letra no frenan los otros pedidos de IA", async () => {
  const f = env(undefined, { STUDIO_ANTHROPIC_API_KEY: "clave-inventada" }); await Promise.all(Array.from({ length: 20 }, () => go(f, wav(1))));
  const r = await handleAI(new Request("https://x/api/ai", { method: "POST", body: JSON.stringify({ task: "bateria", prompt: "suave" }) }), f, user, { now: () => NOW, fetch: async () => new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", content: [{ type: "text", text: "{}" }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 5 } }), { headers: { "content-type": "application/json" } }) }); assert.equal(r.status, 200);
});
test("la letra se ofrece aunque falten las claves de Claude y OpenAI", async () => { const r = await handleAI(new Request("https://x/api/ai"), env(), user, { now: () => NOW }); assert.deepEqual(r.body.tasks, ["letra", "canales"]); assert.equal(r.body.ready, true); assert.equal(r.body.reason, "sin_clave"); });
test("si el modelo falla lo dice", async () => { const e = env(async () => { throw new Error("x"); }); assert.equal((await go(e)).status, 502); assert.equal(e.DB.raw.prepare("SELECT status FROM ai_usage").get().status, "fallo"); });
test("una respuesta rara no rompe nada", () => { assert.deepEqual(wordsOf(null, 5), []); assert.deepEqual(wordsOf({ segments: [{}, { words: [{ word: "", start: 0, end: 1 }, { word: "a", start: "x", end: 1 }, { word: "b", start: 9, end: 10 }, { word: "c", start: -.1, end: -.2 }] }] }, 5), [["c", 0, .05]]); });
test("cuando le hablan a Calíope, oye con palabras del oficio", async () => { const e = env(); await go(e, wav(3), "?lang=es&uso=charla"); assert.match(e.calls[0].o.initial_prompt, /Calíope/); assert.equal(e.calls[0].o.vad_filter, true); await go(e); assert.ok(!("initial_prompt" in e.calls[1].o)); assert.equal(e.calls[1].o.vad_filter, false); });
