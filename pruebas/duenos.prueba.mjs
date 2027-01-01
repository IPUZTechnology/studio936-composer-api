import test from "node:test";
import assert from "node:assert/strict";
import { base, almacen } from "./ayuda-escenario.mjs";
import { handleOwners } from "../src/duenos.js";
import { handleAI, schema } from "../src/ai.js";
import { handleLyrics } from "../src/oido.js";
import { handleMotor } from "../src/motor.js";
import { handleStage } from "../src/escenario.js";

const NOW = Date.UTC(2027, 0, 18, 12), JAN = Date.UTC(2027, 0, 1), jefe = { id: "u1", name: "Jefe", email: "jefe@ejemplo.com" }, ana = { id: "u2", name: "Ana", email: "ana@ejemplo.com" };
function env(x = {}) {
  const DB = base(); DB.raw.exec(`CREATE TABLE "user" (id TEXT, name TEXT, email TEXT)`); for (const u of [jefe, ana]) DB.raw.prepare('INSERT INTO "user" VALUES (?, ?, ?)').run(u.id, u.name, u.email);
  return { DB, MEDIA: almacen(), AI: {}, STUDIO_OWNERS: jefe.email, STUDIO_AI_ACCOUNTS: ana.email, STUDIO_ANTHROPIC_API_KEY: "secreto-inventado", BETTER_AUTH_SECRET: "x", ...x };
}
const go = (e, way, path, b, u = jefe, fetch) => handleOwners(new Request("https://x/api/duenos" + path, { method: way, ...(b ? { body: JSON.stringify(b) } : {}) }), e, u, { now: () => NOW, fetch });
const use = async (e, user, task, micro, at, tokens = 0) => { await schema(e.DB); e.DB.raw.prepare("INSERT INTO ai_usage (id, user_id, task, status, in_tokens, credits, cost_micro, created_at) VALUES (?, ?, ?, 'listo', ?, 1, ?, ?)").run(crypto.randomUUID(), user.id, task, tokens, micro, at); };
const ia = (e, u, body) => handleAI(new Request("https://x/api/ai", body ? { method: "POST", body: JSON.stringify(body) } : {}), e, u, { now: () => NOW, fetch: () => { throw new Error("no debía llamar"); } });
const link = async (e, id) => (await go(e, "GET", "/conexiones")).body.links.find((l) => l.id === id);

test("solo los dueños, en todas las puertas", async () => {
  const e = env();
  for (const [w, p, b] of [["GET", ""], ["GET", "/conexiones"], ["GET", "/gasto"], ["GET", "/planes"], ["GET", "/negocio"], ["PUT", "/negocio", { invested: 1 }], ["PUT", "/conexiones", { id: "letra", on: false }], ["PUT", "/tope", { dolares: 900 }], ["PUT", "/planes", {}], ["POST", "/probar", { id: "caliope" }]]) { assert.equal((await go(e, w, p, b, ana)).status, 403, p); assert.equal((await go(e, w, p, b, null)).status, 401, p); }
  assert.equal((await go(env({ STUDIO_OWNERS: undefined }), "GET", "")).status, 403); assert.equal((await go(e, "GET", "/otra")).status, 404); assert.equal((await go(e, "DELETE", "/tope", {})).status, 405);
});
test("el resumen dice qué espera y cuánto va", async () => {
  const e = env(); await use(e, ana, "caliope", 2e6, NOW); await use(e, ana, "caliope", 9e6, JAN - 1);
  assert.deepEqual((await go(e, "GET", "")).body, { waiting: 0, reports: 0, pays: 0, missing: 5, spent: 2e6, cap: 10e6 }); // RoEx, Music AI, Autopilot, Too Lost y los correos
});
test("las claves nunca salen: solo si están puestas", async () => {
  const e = env(), t = JSON.stringify((await go(e, "GET", "/conexiones")).body); assert.ok(!t.includes("secreto-inventado"));
  assert.deepEqual((await link(e, "melodias")).keys, [{ name: "STUDIO_ANTHROPIC_API_KEY", set: true }, { name: "STUDIO_OPENAI_API_KEY", set: false, backup: true }]); assert.equal((await link(e, "melodias")).state, "lista"); assert.equal((await link(e, "master")).state, "falta"); for (const id of ["separar", "cobros", "tiendas"]) assert.equal((await link(e, id)).state, "falta"); assert.equal((await link(env({ STUDIO_MUSICAI_API_KEY: "secreto-inventado" }), "separar")).state, "lista"); assert.equal((await link(env({ STUDIO_ANTHROPIC_API_KEY: "" }), "caliope")).state, "falta");
});
test("el gasto de cada servicio suma sus tareas", async () => {
  const e = env(); await use(e, ana, "melodia", 300, NOW); await use(e, ana, "bateria", 200, NOW); await use(e, ana, "letra", 7, NOW); assert.equal((await link(e, "melodias")).micro, 500); assert.equal((await link(e, "letra")).micro, 7);
});
test("apagar vale de una vez y para todos, también para el dueño", async () => {
  const e = env(); assert.deepEqual((await ia(e, ana)).body.tasks, ["bateria", "melodia", "caliope", "voz", "letra", "canales"]);
  for (const id of ["caliope", "letra"]) assert.equal((await go(e, "PUT", "/conexiones", { id, on: false })).status, 200);
  for (const u of [ana, jefe]) { assert.deepEqual((await ia(e, u)).body.tasks, ["bateria", "melodia", "canales"]); assert.deepEqual(await ia(e, u, { task: "caliope", prompt: "a" }), { status: 503, body: { error: "apagada" } }); }
  assert.deepEqual(await handleLyrics(new Request("https://x/api/ai/letra", { method: "POST", body: "x" }), e, ana), { status: 503, body: { error: "apagada" } });
  await go(e, "PUT", "/conexiones", { id: "melodias", on: false }); await go(e, "PUT", "/conexiones", { id: "separar", on: false }); const s = (await ia(e, ana)).body; assert.deepEqual([s.ready, s.reason, s.tasks], [false, "apagada", []]); assert.deepEqual(s.off, ["bateria", "melodia", "caliope", "letra", "canales"]);
  await go(e, "PUT", "/conexiones", { id: "caliope", on: true }); assert.deepEqual((await ia(e, ana)).body.tasks, ["caliope", "voz"]); assert.equal((await link(e, "letra")).on, false);
  for (const b of [{ id: "cobros", on: true }, { id: "__proto__", on: true }, { id: "letra", on: 1 }, { on: true }]) assert.equal((await go(e, "PUT", "/conexiones", b)).status, 400);
});
test("el máster apagado no recibe mezclas nuevas", async () => {
  const e = env({ STUDIO_ROEX_API_KEY: "x" }), m = (way, p) => handleMotor(new Request("https://x/api/motor" + p, { method: way }), e, ana, { now: () => NOW }); assert.equal((await m("GET", "")).body.ready, true);
  await go(e, "PUT", "/conexiones", { id: "master", on: false }); assert.equal((await m("GET", "")).body.ready, false); assert.equal((await m("POST", "/muestra")).body.error, "sin_motor"); assert.equal((await m("GET", "/abcdefghijklmnop")).status, 404);
});
test("el tope que ponen los dueños es el que se cumple", async () => {
  const e = env(); await use(e, jefe, "melodia", 1e6 - 10, NOW); await go(e, "PUT", "/tope", { dolares: 1 }); assert.deepEqual((await ia(e, ana, { task: "caliope", prompt: "a" })).body, { error: "tope_estudio" });
  const r = (await go(e, "PUT", "/tope", { dolares: 25 })).body; assert.equal(r.cap, 25e6); for (const dolares of [0, -1, 2.5, 1001, "20", null]) assert.equal((await go(e, "PUT", "/tope", { dolares })).status, 400); assert.equal((await go(e, "GET", "")).body.cap, 25e6);
});
test("el gasto por día, tarea y persona cuadra", async () => {
  const e = env(); await use(e, jefe, "caliope", 500, JAN); await use(e, ana, "caliope", 300, NOW); await use(e, ana, "letra", 50, NOW, 120); await use(e, { id: "borrado" }, "melodia", 20, NOW); await use(e, ana, "melodia", 999, JAN - 1);
  const g = (await go(e, "GET", "/gasto")).body; assert.equal(g.days.length, 18); assert.equal(g.days[0], 500); assert.equal(g.days[17], 370); assert.equal(g.spent, 870);
  assert.deepEqual(g.tasks.map((t) => [t.task, t.micro, t.n, t.seconds]), [["caliope", 800, 2, undefined], ["letra", 50, 1, 120], ["melodia", 20, 1, undefined]]); assert.deepEqual(g.people, [{ name: "Jefe", group: "dueno", micro: 500 }, { name: "Ana", group: "equipo", micro: 350 }, { name: "", group: "", micro: 20 }]); assert.deepEqual(g.master, { n: 0, top: 30 });
});
test("los planes se guardan enteros o no se guardan", async () => {
  const e = env(), good = { musico: { credits: 200, minutes: 60, songs: 0 }, pro: { credits: 900, minutes: 300, songs: 4 } }; assert.equal((await go(e, "GET", "/planes")).body.plans.pro.credits, 1000);
  for (const b of [{ pro: good.pro }, { ...good, pro: { ...good.pro, credits: -1 } }, { ...good, pro: { credits: 1, minutes: 1 } }, { ...good, pro: { ...good.pro, songs: 1e4 } }]) assert.equal((await go(e, "PUT", "/planes", b)).status, 400); assert.equal((await go(e, "PUT", "/planes", { ...good, musico: { ...good.musico, songs: 1 } })).body.error, "solo_pro");
  await go(e, "PUT", "/planes", { ...good, extra: 1 }); assert.deepEqual((await go(e, "GET", "/planes")).body.plans, good);
});
test("probar dice por qué no, sin enseñar la clave", async () => {
  const e = env(), say = async (id, f) => (await go(e, "POST", "/probar", { id }, jefe, f)).body, r = (s) => async () => new Response("{}", { status: s });
  assert.deepEqual(await say("caliope", r(200)), { ok: true }); for (const [s, why] of [[401, "clave_mala"], [402, "saldo"], [429, "limite"], [500, "servicio"]]) assert.deepEqual(await say("caliope", r(s)), { ok: false, why }); assert.deepEqual(await say("caliope", async () => { throw new TypeError("x"); }), { ok: false, why: "red" });
  assert.deepEqual(await say("master", () => { throw Error("no debía llamar"); }), { ok: false, why: "clave_falta" }); assert.equal((await go(e, "POST", "/probar", { id: "letra" })).status, 400);
});
test("el dueño ve y resuelve los reportes", async () => {
  const e = env(), st = (way, p, u, b) => handleStage(new Request("https://x/api/escenario" + p, { method: way, ...(b ? { body: JSON.stringify(b) } : {}) }), e, u, { now: () => NOW }); await st("GET", "/mio", jefe);
  e.DB.raw.prepare("INSERT INTO stage_songs (id, user_id, title, see, who, reports, hidden, created_at, updated_at) VALUES ('abcdefghijklmnopqrst', 'u9', 'Último bus', 'portada', 'todos', 3, 1, 1, 1)").run(); assert.equal((await go(e, "GET", "")).body.reports, 1);
  assert.equal((await st("GET", "/mio", jefe)).body.reported.length, 1); assert.equal((await st("GET", "/mio", ana)).body.reported, undefined); await st("PUT", "/abcdefghijklmnopqrst", ana, { hidden: false }); assert.equal((await go(e, "GET", "")).body.reports, 1); await st("PUT", "/abcdefghijklmnopqrst", jefe, { hidden: false }); assert.equal((await go(e, "GET", "")).body.reports, 0);
});

test("Negocio: cuenta lo real y guarda solo lo que se toca", async () => {
  const e = env({ STUDIO_PAY_SECRET: "secreto-de-mentira-123" }); await go(e, "GET", "/negocio"); // crea las tablas
  for (const [i, m] of [["u3", "leo@ejemplo.com"], ["u4", "sara@ejemplo.com"], ["u5", "tomas@ejemplo.com"]]) e.DB.raw.prepare('INSERT INTO "user" VALUES (?, ?, ?)').run(i, i, m);
  const pay = (ref, who, plan, amount, at, state = "activo") => e.DB.raw.prepare("INSERT INTO plan_pays (ref, account, payer, plan, months, state, amount, receipt, paid_at, from_at, starts, ends) VALUES (?, ?, ?, ?, 1, ?, ?, '', ?, ?, ?, ?)").run(ref, who, who, plan, state, amount, at, at, at, at + 31 * 864e5);
  pay("a", "leo@ejemplo.com", "musico", "12 USD", NOW - 1000); pay("b", "sara@ejemplo.com", "pro", "96000 COP", NOW - 1000); pay("c", "nadie@ejemplo.com", "pro", "24 USD", NOW - 1000); pay("d", "leo@ejemplo.com", "pro", "24 USD", NOW - 1000, "devuelto"); pay("v", "sara@ejemplo.com", "musico", "12 USD", JAN - 1);
  await use(e, jefe, "caliope", 500, NOW); await use(e, ana, "melodia", 200, NOW); await use(e, { id: "u3" }, "caliope", 70, NOW); await use(e, { id: "borrado" }, "caliope", 5, NOW);
  assert.deepEqual((await go(e, "GET", "/negocio")).body.real, { free: 1, musico: 1, pro: 1, own: 700, clients: 75, dollars: 36, pays: 2, others: 1 }); assert.equal((await go(e, "GET", "")).body.pays, 1);
  await go(e, "PUT", "/negocio", { invested: 4500, free: 900 }); await go(e, "PUT", "/negocio", { use: .4, free: null }); assert.deepEqual((await go(e, "GET", "/negocio")).body.saved, { invested: 4500, use: .4 });
  for (const b of [{}, { otra: 1 }, { use: 2 }, { invested: -1 }, { invested: "9" }, { __proto__: null, toString: 1 }]) assert.equal((await go(e, "PUT", "/negocio", b)).status, 400); assert.deepEqual((await go(e, "GET", "/negocio")).body.saved, { invested: 4500, use: .4 });
});
