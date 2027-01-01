import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { handleAI, readJson, routeFor, worstCost, TASKS } from "../src/ai.js";

// D1 de mentira, sobre SQLite de verdad: las mismas instrucciones que en producción.
function d1() {
  const db = new DatabaseSync(":memory:");
  return { raw: db, prepare(sql) { const st = db.prepare(sql); let a = []; return { bind(...v) { a = v; return this; }, async run() { const r = st.run(...a); return { meta: { changes: Number(r.changes) } }; }, async first() { return st.get(...a) || null; }, async all() { return { results: st.all(...a) }; } }; } };
}
const NOW = Date.UTC(2026, 11, 29, 12), user = { id: "u1", email: "Dueno@Ejemplo.com" };
const env = (x = {}) => ({ DB: d1(), STUDIO_AI_ACCOUNTS: "otro@ejemplo.com, dueno@ejemplo.com", STUDIO_ANTHROPIC_API_KEY: "clave-inventada-a", STUDIO_OPENAI_API_KEY: "clave-inventada-b", ...x });
const post = (b) => new Request("https://x/api/ai", { method: "POST", body: JSON.stringify(b) }), get = () => new Request("https://x/api/ai");
const J = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
const claude = (text, stop = "end_turn", out = 1000) => J({ id: "m", type: "message", role: "assistant", content: [{ type: "thinking", thinking: "", signature: "x" }, { type: "text", text }], stop_reason: stop, usage: { input_tokens: 500, output_tokens: out } });
const openai = (text) => J({ choices: [{ finish_reason: "stop", message: { content: text } }], usage: { prompt_tokens: 500, completion_tokens: 1000 } });
const net = (a, b) => { const calls = []; const f = async (u, o) => { const c = String(u).includes("anthropic") ? "claude" : "openai"; calls.push({ c, body: JSON.parse(o.body) }); const r = (c === "claude" ? a : b)?.(); if (r instanceof Error || !r) throw r || new Error("inesperado"); return r; }; return { f, calls }; };
const go = (e, b, n, u = user, now = NOW) => handleAI(b ? post(b) : get(), e, u, { now: () => now, fetch: n?.f });
const M = { task: "melodia", prompt: "más alegre" };

test("sin sesión, sin plan o sin el secreto no hay IA ni gasto", async () => {
  const n = net();
  assert.equal((await go(env(), M, n, null)).status, 401);
  assert.equal((await go(env(), M, n, { id: "u2", email: "x@ejemplo.com" })).status, 403);
  assert.equal((await go(env({ STUDIO_AI_ACCOUNTS: undefined }), M, n)).status, 403);
  assert.equal((await go(env({ STUDIO_AI_ACCOUNTS: "" }), M, n, { id: "u3" })).status, 403);
  assert.deepEqual((await go(env(), null, n, { id: "u2", email: "x@ejemplo.com" })).body, { ready: false, reason: "sin_plan" });
  assert.equal(n.calls.length, 0);
});
test("responde Claude, cobra lo real y lo muestra", async () => {
  const e = env(), n = net(() => claude('{"notas":[[0,1,60,0.8]]}')), r = await go(e, M, n);
  assert.equal(r.status, 200); assert.deepEqual(r.body.data, { notas: [[0, 1, 60, .8]] });
  assert.deepEqual(r.body.credits, { spent: 2, used: 2, limit: 500 }); // 500·2 + 1000·10 = 11.000 micro
  assert.equal(n.calls[0].body.model, "claude-sonnet-5-6"); assert.ok(!("temperature" in n.calls[0].body)); assert.ok(!("thinking" in n.calls[0].body));
  assert.deepEqual((await go(e)).body.credits, { used: 2, limit: 500 });
});
test("lo sencillo va al modelo económico", async () => { const n = net(() => claude("{}")); const r = await go(env(), { task: "bateria", prompt: "suave" }, n); assert.equal(n.calls[0].body.model, "claude-haiku-5-5"); assert.equal(r.body.credits.spent, 1); });
test("si Claude falla, se corta o no da JSON, responde OpenAI", async () => {
  for (const bad of [() => J({ error: { type: "overloaded_error" } }, 529), () => claude('{"no', "max_tokens"), () => claude("hola"), () => claude("", "refusal"), () => new Error("red")]) {
    const n = net(bad, () => openai('{"ok":1}')), r = await go(env(), M, n); assert.equal(r.status, 200); assert.deepEqual(r.body.data, { ok: 1 }); assert.deepEqual(n.calls.map((c) => c.c), ["claude", "openai"]); assert.equal(r.body.credits.spent, 1);
  }
});
test("si fallan las dos, no cuesta créditos y el gasto queda anotado", async () => {
  const e = env(), r = await go(e, M, net(() => claude("hola"), () => J({}, 500))); assert.equal(r.status, 502); assert.deepEqual(r.body, { error: "no_respondio" });
  const row = e.DB.raw.prepare("SELECT * FROM ai_usage").get(); assert.equal(row.status, "fallo"); assert.equal(row.credits, 0); assert.equal(row.cost_micro, 11000);
});
test("con una sola clave funciona; sin claves avisa", async () => {
  assert.equal((await go(env({ STUDIO_ANTHROPIC_API_KEY: "" }), M, net(null, () => openai("{}")))).status, 200);
  const e = env({ STUDIO_ANTHROPIC_API_KEY: "", STUDIO_OPENAI_API_KEY: "" }); assert.equal((await go(e, M)).status, 503); assert.equal((await go(e)).body.reason, "sin_clave");
});
test("muchos pedidos a la vez no pasan el tope de créditos", async () => {
  const e = env(); await go(e); const w = Math.ceil(worstCost(TASKS.melodia.main, 11, 12000) / 10000);
  e.DB.raw.prepare("INSERT INTO ai_usage (id,user_id,task,status,credits,cost_micro,created_at) VALUES ('v','u1','melodia','listo',?,0,?)").run(500 - 2 * w, NOW - 3600000);
  const n = net(() => claude("{}")), all = await Promise.all(Array.from({ length: 5 }, () => go(e, M, n)));
  assert.equal(all.filter((r) => r.status === 200).length, 2); assert.ok(all.filter((r) => r.status === 429).every((r) => r.body.error === "sin_creditos"));
});
test("diez por minuto, tope de dinero del estudio y mes nuevo", async () => {
  const e = env(), n = net(() => claude("{}", "end_turn", 10)); for (let i = 0; i < 10; i++) assert.equal((await go(e, M, n)).status, 200);
  assert.equal((await go(e, M, n)).body.error, "despacio"); assert.equal((await go(e, M, n, user, NOW + 61000)).status, 200);
  e.DB.raw.prepare("INSERT INTO ai_usage (id,user_id,task,status,credits,cost_micro,created_at) VALUES ('g','u9','melodia','listo',0,9990000,?)").run(NOW);
  assert.equal((await go(e, M, n, user, NOW + 122000)).body.error, "tope_estudio"); assert.equal((await go(e, M, n, user, Date.UTC(2027, 0, 1, 1))).status, 200);
});
test("un pedido que nunca terminó suelta sus créditos", async () => {
  const e = env(); await go(e); e.DB.raw.prepare("INSERT INTO ai_usage (id,user_id,task,status,credits,cost_micro,created_at) VALUES ('p','u1','melodia','pidiendo',499,0,?)").run(NOW - 600000);
  assert.equal((await go(e, M, net(() => claude("{}")))).status, 200);
});
test("lo que llega se revisa", async () => {
  for (const b of [null, {}, { task: "constructor", prompt: "x" }, { task: "melodia" }, { task: "melodia", prompt: 5 }, { task: ["melodia"], prompt: "x" }]) assert.equal((await go(env(), b === null ? [] : b)).status, 400);
  assert.equal((await go(env(), { task: "melodia", prompt: "x".repeat(24001) })).status, 413);
  assert.deepEqual(readJson('```json\n{"a":1}\n```'), { a: 1 }); assert.throws(() => readJson("5")); assert.equal(routeFor(env(), "bateria").length, 2);
});
test("Calíope responde con su cuaderno guardado, su forma y sin respaldo", async () => {
  const buena = JSON.stringify({ texto: "Bájala.", oficio: "produccion", cambios: [{ accion: "velocidad", parte: "", compas: 0, nota: 0, valor: "88" }], senala: [], tema: "" }), C = { task: "caliope", prompt: "CANCIÓN…" };
  const e = env(), n = net(() => J({ id: "m", type: "message", role: "assistant", content: [{ type: "text", text: buena }], stop_reason: "end_turn", usage: { input_tokens: 2000, cache_read_input_tokens: 8000, output_tokens: 800 } })), r = await go(e, C, n), b = n.calls[0].body;
  assert.equal(r.status, 200); assert.equal(r.body.data.cambios[0].valor, "88"); assert.equal(r.body.credits.spent, 2); // (2000 + 400)·2 + 800·10 = 12.800
  assert.equal(b.model, "claude-sonnet-5-6"); assert.deepEqual(b.system[0].cache_control, { type: "ephemeral" }); assert.match(b.system[0].text, /Eres Calíope/); assert.equal(b.output_config.format.type, "json_schema"); assert.equal(b.output_config.effort, "medium");
  const mal = net(() => claude(buena, "schema_enforcement_failed"), () => openai(buena)), z = await go(env(), C, mal); assert.equal(z.status, 502); assert.deepEqual(mal.calls.map((c) => c.c), ["claude"]);
  assert.equal((await go(env({ STUDIO_ANTHROPIC_API_KEY: "" }), C)).status, 503); assert.ok(!(await go(env({ STUDIO_ANTHROPIC_API_KEY: "" }))).body.tasks.includes("caliope"));
});
test("el cuaderno de Calíope no lleva marcas ni secretos, y su forma es estricta", async () => {
  const { CUADERNO, FORMA, ACCIONES, BOTONES } = await import("../src/caliope.js"); assert.ok(!/undefined|sk-|@\w+\.\w/.test(CUADERNO)); assert.ok(CUADERNO.length < 40000, String(CUADERNO.length));
  for (const b of BOTONES) assert.ok(CUADERNO.includes(b), b); for (const a of ACCIONES) assert.ok(CUADERNO.includes(a), a);
  const ve = (o) => { if (o.type === "object") { assert.equal(o.additionalProperties, false); assert.deepEqual(o.required, Object.keys(o.properties)); Object.values(o.properties).forEach(ve); } if (o.items) ve(o.items); }; ve(FORMA);
});
