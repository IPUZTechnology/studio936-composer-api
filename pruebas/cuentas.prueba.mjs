import test from "node:test";
import assert from "node:assert/strict";
import { base } from "./ayuda-escenario.mjs";
import { accessOf, handleAccounts } from "../src/cuentas.js";
import { handleAI, monthStart, schema } from "../src/ai.js";
import { handleLyrics } from "../src/oido.js";

const NOW = Date.UTC(2026, 11, 30, 12), owner = { id: "u1", name: "Dueño", email: "Dueno@Ejemplo.com" };
function env(x = {}) {
  const DB = base(); DB.raw.exec(`CREATE TABLE "user" (id TEXT, name TEXT, email TEXT, createdAt TEXT); CREATE TABLE session (userId TEXT, updatedAt TEXT)`);
  for (const [i, n, e] of [["u1", "Dueño", "dueno@ejemplo.com"], ["u2", "Camila", "camila@ejemplo.com"], ["u3", "Laura", "laura@ejemplo.com"]]) DB.raw.prepare('INSERT INTO "user" (id, name, email) VALUES (?, ?, ?)').run(i, n, e);
  DB.raw.prepare("INSERT INTO session VALUES ('u2', '2026-12-30T10:00:00.000Z')").run();
  return { DB, AI: {}, STUDIO_OWNERS: "dueno@ejemplo.com", STUDIO_AI_ACCOUNTS: "camila@ejemplo.com", STUDIO_ANTHROPIC_API_KEY: "clave-inventada", ...x };
}
const go = (e, method = "GET", q = "", b, u = owner) => handleAccounts(new Request("https://x/api/cuentas" + q, { method, ...(b ? { body: JSON.stringify(b) } : {}) }), e, u, { since: monthStart(NOW), schema, now: NOW });
const P = (x) => ({ email: "laura@ejemplo.com", grupo: "cliente", ia: true, letra: true, canales: false, creditos: 20, minutos: 5, ...x }), state = (e, u) => handleAI(new Request("https://x/api/ai"), e, u, { now: () => NOW }).then((r) => r.body);

test("solo el dueño entra, y sin el secreto no hay dueño", async () => {
  const e = env(); assert.equal((await go(e, "GET", "", null, null)).status, 401);
  for (const m of ["GET", "PUT", "DELETE"]) assert.equal((await go(e, m, "?email=laura@ejemplo.com", m === "PUT" ? P() : null, { id: "u2", email: "camila@ejemplo.com" })).status, 403);
  assert.equal((await go(env({ STUDIO_OWNERS: undefined }))).status, 403); assert.equal((await go(env({ STUDIO_OWNERS: "" }), "GET", "", null, { id: "x" })).status, 403);
});
test("la lista dice lo mismo que el permiso de verdad", async () => {
  const e = env(); await go(e, "PUT", "", P()); await go(e, "PUT", "", P({ email: "nueva@ejemplo.com", letra: false }));
  const { accounts, counts } = (await go(e)).body; assert.deepEqual(accounts.map((a) => a.email), ["dueno@ejemplo.com", "camila@ejemplo.com", "laura@ejemplo.com", "nueva@ejemplo.com"]); assert.deepEqual({ ...counts }, { todas: 4, equipo: 2, clientes: 2, plan: 0, ninguno: 0 });
  for (const a of accounts) { const t = await accessOf(e, { email: a.email }); assert.deepEqual([a.group, a.ia, a.letra, a.canales, a.credits, a.minutes], [t.group, t.ia, t.letra, t.canales, t.credits, t.minutes]); }
  assert.equal(accounts[1].seen, Date.UTC(2026, 11, 30, 10)); assert.equal(accounts[3].id, null); assert.equal(accounts[2].changedBy, "Dueño");
});
test("lo guardado manda sobre la lista de Cloudflare", async () => {
  const e = env(), c = { id: "u2", email: "camila@ejemplo.com" }; assert.deepEqual((await state(e, c)).tasks, ["bateria", "melodia", "caliope", "voz", "letra", "canales"]); assert.ok(!("owner" in await state(e, c))); assert.equal((await state(e, owner)).owner, true);
  await go(e, "PUT", "", P({ email: "camila@ejemplo.com", grupo: "equipo", ia: false, letra: false })); assert.deepEqual(await state(e, c), { ready: false, reason: "sin_plan" });
  await go(e, "PUT", "", P({ email: "camila@ejemplo.com", grupo: "equipo", ia: false, letra: false, canales: true })); const s = await state(e, c); assert.deepEqual(s.tasks, ["canales"]); assert.ok(!s.credits && !s.reason);
  assert.equal((await handleAI(new Request("https://x/api/ai", { method: "POST", body: JSON.stringify({ task: "melodia", prompt: "a" }) }), e, c, { now: () => NOW })).status, 403);
  assert.equal((await handleLyrics(new Request("https://x/api/ai/letra", { method: "POST", body: "x" }), e, c)).status, 403);
});
test("los límites de cada cuenta se cumplen", async () => {
  const e = env(), l = { id: "u3", email: "laura@ejemplo.com" }; await go(e, "PUT", "", P({ creditos: 2, minutos: 0 })); assert.equal((await state(e, l)).credits.limit, 2);
  assert.deepEqual((await handleAI(new Request("https://x/api/ai", { method: "POST", body: JSON.stringify({ task: "melodia", prompt: "a" }) }), e, l, { now: () => NOW, fetch: () => { throw new Error("no debía llamar"); } })).body, { error: "sin_creditos" });
  const wav = new DataView(new ArrayBuffer(44 + 32000)), t = (i, s) => [...s].forEach((c, k) => wav.setUint8(i + k, c.charCodeAt(0))); t(0, "RIFF"); t(8, "WAVE"); t(12, "fmt "); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true); wav.setUint32(24, 16000, true); wav.setUint16(34, 16, true); t(36, "data");
  assert.deepEqual((await handleLyrics(new Request("https://x/api/ai/letra", { method: "POST", body: wav.buffer }), e, l, { now: () => NOW })).body, { error: "sin_minutos" });
});
test("separar canales no se le puede dar a un cliente, ni escribiendo en la base", async () => {
  const e = env(); assert.deepEqual((await go(e, "PUT", "", P({ canales: true }))).body, { error: "sin_licencia" }); await go(e, "PUT", "", P());
  e.DB.raw.exec("UPDATE ai_access SET canales = 1"); assert.equal((await accessOf(e, { email: "laura@ejemplo.com" })).canales, false); assert.equal((await go(e, "GET", "?q=laura")).body.accounts[0].canales, false);
});
test("a un dueño no se le cambia nada, y lo raro no entra", async () => {
  const e = env(); assert.deepEqual((await go(e, "PUT", "", P({ email: "DUENO@ejemplo.com " }))).body, { error: "dueno" });
  for (const x of [{ email: "no" }, { email: "a@b" }, { email: 5 }, { email: "a b@ejemplo.com" }, { grupo: "dueno" }, { ia: 1 }, { creditos: -1 }, { creditos: 1.5 }, { creditos: 99999 }, { minutos: "5" }]) assert.equal((await go(e, "PUT", "", P(x))).status, 400, JSON.stringify(x));
  assert.equal((await go(e, "GET", "?grupo=toString")).status, 400); assert.equal((await go(e, "GET", "?desde=-1")).status, 400); assert.equal((await go(e, "POST")).status, 405);
  assert.equal((await go(e, "GET", "?q=" + encodeURIComponent("%' OR 1=1 --"))).body.accounts.length, 0);
});
test("agregar no pisa una cuenta que ya está, y solo se borra la que no ha entrado", async () => {
  const e = env(); assert.deepEqual((await go(e, "PUT", "", P({ nueva: true }))).body, { error: "ya_esta" }); assert.equal((await go(e, "PUT", "", P({ nueva: true, email: "Sara@Ejemplo.com" }))).body.account.email, "sara@ejemplo.com");
  assert.equal((await go(e, "DELETE", "?email=sara@ejemplo.com")).status, 200); await go(e, "PUT", "", P()); assert.equal((await go(e, "DELETE", "?email=laura@ejemplo.com")).status, 409);
});
test("de a 50 y sin perder a nadie", async () => {
  const e = env(); for (let i = 0; i < 60; i++) e.DB.raw.prepare('INSERT INTO "user" (id, name, email) VALUES (?, ?, ?)').run("v" + i, "V", "v" + i + "@ejemplo.com");
  const a = (await go(e)).body, b = (await go(e, "GET", "?desde=50")).body; assert.equal(a.accounts.length, 50); assert.ok(a.more && !b.more); assert.equal(new Set([...a.accounts, ...b.accounts].map((x) => x.email)).size, 63); assert.equal((await go(e, "GET", "?grupo=ninguno")).body.counts.ninguno, 61);
});
