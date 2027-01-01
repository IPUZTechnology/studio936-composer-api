import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { handleVoice, VOCES } from "../src/voz.js";
import { handleAI } from "../src/ai.js";
import { turn } from "../src/ajustes.js";
import { ACCIONES, BOTONES, BOTONES_CABINA, CUADERNO, DE_CABINA, FORMA } from "../src/caliope.js";

function d1() { const db = new DatabaseSync(":memory:"); return { raw: db, prepare(sql) { const st = db.prepare(sql); let a = []; return { bind(...v) { a = v; return this; }, async run() { return { meta: { changes: Number(st.run(...a).changes) } }; }, async first() { return st.get(...a) || null; }, async all() { return { results: st.all(...a) }; } }; } }; }
const NOW = Date.UTC(2027, 0, 1, 12), user = { id: "u1", email: "dueno@ejemplo.com" }, mp3 = new Uint8Array(2000).fill(7);
const env = (run = async () => new Response(mp3).body, x = {}) => { const calls = []; return { DB: d1(), STUDIO_AI_ACCOUNTS: "dueno@ejemplo.com", AI: { run: async (m, o) => { calls.push({ m, o }); return run(m, o); } }, calls, ...x }; };
const go = (e, b = { texto: "Súbele a la voz." }, u = user, now = NOW) => handleVoice(new Request("https://x/api/ai/voz", { method: "POST", body: typeof b === "string" ? b : JSON.stringify(b) }), e, u, { now: () => now });
const filas = (e) => e.DB.raw.prepare("SELECT * FROM ai_usage").all();

test("dice el texto con su voz, en español y en inglés, y cobra por letra", async () => {
  const e = env(), r = await go(e, { texto: "  Súbele \n a la voz. ", voz: "serena" }); assert.equal(r.status, 200); assert.equal(r.audio.byteLength, 2000);
  assert.deepEqual(e.calls[0], { m: "@cf/deepgram/aura-2-es", o: { text: "Súbele a la voz.", speaker: "selena", encoding: "mp3" } });
  await go(e, { texto: "Hi", lang: "en" }); assert.equal(e.calls[1].m, "@cf/deepgram/aura-2-en"); assert.equal(e.calls[1].o.speaker, VOCES.clara.en);
  assert.deepEqual([filas(e)[0].task, filas(e)[0].status, filas(e)[0].cost_micro, filas(e)[0].credits], ["voz", "listo", 480, 1]);
});
test("no habla sin sesión, sin permiso, sin Workers AI ni con un pedido raro", async () => {
  const e = env(); assert.equal((await go(e, undefined, null)).status, 401); assert.equal((await go(e, undefined, { id: "u2", email: "x@ejemplo.com" })).status, 403); assert.equal((await go(env(undefined, { AI: undefined }))).status, 503);
  for (const [b, s] of [["{", 400], [{}, 400], [{ texto: " " }, 400], [{ texto: "a", voz: "constructor" }, 400], [{ texto: "a", lang: "fr" }, 400], [{ texto: 5 }, 400], [{ texto: "a".repeat(701) }, 413]]) assert.equal((await go(e, b)).status, s); assert.equal(e.calls.length, 0);
});
test("si falla no cuesta créditos, pero su costo cuenta en el tope", async () => {
  for (const run of [async () => { throw new Error("x"); }, async () => new Response("").body]) { const e = env(run); assert.equal((await go(e)).status, 502); assert.deepEqual([filas(e)[0].status, filas(e)[0].credits, filas(e)[0].cost_micro], ["fallo", 0, 480]); }
});
test("respeta los créditos, el tope del estudio y las veces por minuto", async () => {
  const mete = (e, user, credits, cost) => e.DB.raw.prepare("INSERT INTO ai_usage (id, user_id, task, status, credits, cost_micro, created_at) VALUES (?, ?, 'caliope', 'listo', ?, ?, ?)").run(crypto.randomUUID(), user, credits, cost, NOW - 120000);
  let e = env(); await go(e); mete(e, "u1", 1e6, 0); assert.equal((await go(e)).body.error, "sin_creditos"); e = env(); await go(e); mete(e, "u2", 0, 1e7); assert.equal((await go(e)).body.error, "tope_estudio");
  e = env(); for (let i = 0; i < 20; i++) assert.equal((await go(e, { texto: "a" })).status, 200); assert.equal((await go(e, { texto: "a" })).body.error, "despacio"); assert.equal((await go(e, { texto: "a" }, user, NOW + 61000)).status, 200);
});
test("avisa que hay voz solo cuando Calíope puede responder", async () => {
  const t = async (x) => (await handleAI(new Request("https://x/api/ai"), env(undefined, x), user)).body.tasks; assert.ok((await t({ STUDIO_ANTHROPIC_API_KEY: "x" })).includes("voz")); assert.ok(!(await t({})).includes("voz")); assert.ok(!(await t({ STUDIO_ANTHROPIC_API_KEY: "x", AI: undefined })).includes("voz"));
});
test("el cuaderno explica cada acción y cada botón de la cabina, y la forma los acepta", () => {
  for (const x of [...DE_CABINA, ...BOTONES_CABINA]) assert.match(CUADERNO, new RegExp("\\b" + x + "\\b"), x);
  assert.deepEqual(FORMA.properties.cambios.items.properties.accion.enum.length, new Set([...ACCIONES, ...DE_CABINA]).size); assert.equal(FORMA.properties.senala.items.properties.boton.enum.length, new Set([...BOTONES, ...BOTONES_CABINA]).size);
});
test("si los dueños apagan a Calíope, tampoco habla", async () => { const e = env(undefined, { STUDIO_ANTHROPIC_API_KEY: "x" }); await turn(e.DB, "caliope", false, "x", NOW); assert.equal((await go(e)).body.error, "apagada"); assert.ok(!(await handleAI(new Request("https://x/api/ai"), e, user)).body.tasks.includes("voz")); assert.equal(e.calls.length, 0); });
