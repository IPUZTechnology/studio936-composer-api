import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { base } from "./ayuda-escenario.mjs";
import { accessOf, handleAccounts } from "../src/cuentas.js";
import { addMonths, GRACE, handlePayNotice, handlePays, schedule } from "../src/planes.js";
import { save } from "../src/ajustes.js";
import { schema } from "../src/ai.js";

const KEY = "secreto-de-mentira-123", T = Date.UTC(2027, 0, 10, 12), DAY = 864e5, jefe = { id: "u1", name: "Jefe", email: "jefe@ejemplo.com" }, ana = { id: "u2", email: "ana@ejemplo.com" };
function env(x = {}) {
  const DB = base(); DB.raw.exec(`CREATE TABLE "user" (id TEXT, name TEXT, email TEXT, createdAt TEXT); CREATE TABLE session (userId TEXT, updatedAt TEXT)`);
  for (const u of [jefe, ana]) DB.raw.prepare('INSERT INTO "user" VALUES (?, ?, ?, ?)').run(u.id, u.name || "Ana", u.email, "2026-12-01T00:00:00.000Z");
  return { DB, STUDIO_OWNERS: jefe.email, STUDIO_PAY_SECRET: KEY, ...x };
}
const bill = (ref, sku = "S936-MUSICO-MES", x = {}) => ({ type: "payment.received", mode: "live", occurredAt: new Date(T).toISOString(), payment: { ref, payerEmail: "Ana@Ejemplo.com", amount: 12, currency: "USD", paidAt: new Date(x.at || T).toISOString(), receiptNo: "R-1", ...x.payment }, record: { lines: [{ sku, qty: x.qty || 1 }] }, ...x.top });
const sign = (t, k = KEY) => "sha256=" + createHmac("sha256", k).update(t).digest("hex");
const tell = (e, b, now = T, s) => { const t = JSON.stringify(b); return handlePayNotice(new Request("https://x/api/pagos/autopilot", { method: "POST", body: t, headers: { "X-Autopilot-Signature": s ?? sign(t) } }), e, { now }); };
const pays = (e, way = "GET", b) => handlePays(new Request("https://x/api/cuentas/pagos", { method: way, ...(b ? { body: JSON.stringify(b) } : {}) }), e, jefe, { now: T });
const can = async (e, t = T + 1000, u = ana) => { const a = await accessOf(e, u, t); return a.plan ? a.plan.id : null; };

test("sin el secreto está apagado, y sin la firma buena no entra nada", async () => {
  assert.equal((await tell(env({ STUDIO_PAY_SECRET: "" }), bill("p1"))).status, 503); const e = env();
  for (const s of ["", "sha256=00", sign("otra cosa"), sign(JSON.stringify(bill("p1")), "otro-secreto-de-mentira")]) assert.equal((await tell(e, bill("p1"), T, s)).status, 401);
  assert.equal(await can(e), null);
});
test("al pagar se prende con lo que los dueños pusieron, y vence solo", async () => {
  const e = env(); await save(e.DB, "planes", { musico: { credits: 350, minutes: 90, songs: 0 } }, "Jefe", T); assert.equal((await tell(e, bill("p1"))).status, 200);
  const a = await accessOf(e, ana, T + 1000); assert.deepEqual([a.ia, a.letra, a.canales, a.credits, a.minutes, a.plan.until], [true, true, false, 350, 90, addMonths(T, 1)]);
  assert.equal(await can(e, addMonths(T, 1) + DAY), "musico", "unos días de espera mientras entra el cobro"); assert.equal(await can(e, addMonths(T, 1) + GRACE), null); assert.equal(await can(e, T + 1000, { email: "otra@ejemplo.com" }), null);
});
test("un aviso repetido no suma, y renovar suma al final", async () => {
  const e = env(); await tell(e, bill("p1")); await tell(e, bill("p1")); assert.equal((await accessOf(e, ana, T + 1)).plan.until, addMonths(T, 1));
  await tell(e, bill("p2", "S936-MUSICO-ANO", { at: T - DAY })); assert.ok(Math.abs((await accessOf(e, ana, T + 1)).plan.until - addMonths(T, 13)) < 2 * DAY);
});
test("una devolución apaga, aunque llegue antes que su pago", async () => {
  const e = env(), back = (ref) => bill(ref, undefined, { top: { type: "payment.refunded" } }); await tell(e, bill("p1")); await tell(e, back("p1")); assert.equal(await can(e), null);
  await tell(e, back("p2")); await tell(e, bill("p2")); assert.equal(await can(e), null);
});
test("un pago de prueba se ve pero no abre nada; lo que no es un plan nuestro no estorba", async () => {
  const e = env(); assert.equal((await tell(e, bill("p1", undefined, { top: { mode: "test" } }))).body.prueba, true); assert.equal(await can(e), null); assert.equal((await pays(e)).body.pays[0].state, "prueba");
  assert.equal((await tell(e, bill("p9", "CAMISETA"))).body.sinCambios, "otro_producto"); await tell(e, bill("p3", "S936-ORO-MES")); await tell(e, bill("p4", "S936-PRO-MES", { qty: 2 })); assert.equal(await can(e), null); assert.deepEqual((await pays(e)).body.pays.map((p) => p.state).sort(), ["prueba", "revisar", "revisar"]);
});
test("subir de plan es ya, y lo que quedaba del otro sigue después", () => {
  const [a, b] = schedule([{ ref: "a", plan: "musico", months: 1, from: T }, { ref: "b", plan: "pro", months: 1, from: T + 10 * DAY }]); assert.equal(b.starts, T + 10 * DAY); assert.equal(a.ends, addMonths(T, 1) + (b.ends - b.starts));
  const [, c] = schedule([{ ref: "a", plan: "pro", months: 1, from: T }, { ref: "b", plan: "musico", months: 1, from: T + DAY }]); assert.equal(c.starts, addMonths(T, 1), "bajar espera a que se acabe el mayor"); assert.equal(new Date(addMonths(Date.UTC(2027, 0, 31), 1)).getUTCDate(), 28);
});
test("quien paga antes de registrarse no pierde días, y el dueño arregla un correo equivocado", async () => {
  const e = env(), later = T + 5 * DAY, x = { payment: { payerEmail: "leo@ejemplo.com" } }; await tell(e, bill("p1", undefined, x)); assert.equal((await pays(e)).body.pays[0].state, "espera");
  const leo = { email: "leo@ejemplo.com" }; e.DB.raw.prepare('INSERT INTO "user" VALUES (?, ?, ?, ?)').run("u3", "Leo", leo.email, new Date(later).toISOString()); assert.equal((await accessOf(e, leo, later + 1)).plan.until, addMonths(later, 1));
  assert.equal((await pays(e, "PUT", { ref: "p1", accion: "asignar", email: "nadie@ejemplo.com" })).body.error, "sin_cuenta"); assert.equal((await pays(e, "PUT", { ref: "p1", accion: "asignar", email: ana.email })).body.pay.email, ana.email); assert.equal(await can(e), "musico"); assert.equal(await can(e, later + 1, leo), null);
  await pays(e, "PUT", { ref: "p1", accion: "terminar" }); assert.equal(await can(e), null); await pays(e, "PUT", { ref: "p1", accion: "seguir" }); assert.equal(await can(e), "musico");
});
test("separar: un cliente con Pro lo tiene solo con el motor con licencia y canciones en su plan", async () => {
  const e = env(); await tell(e, bill("p1", "S936-PRO-MES")); const see = async () => { const a = await accessOf(e, ana, T + 1); return [a.canales, a.songs]; };
  assert.deepEqual(await see(), [false, 0]); e.STUDIO_MUSICAI_API_KEY = "inventada"; assert.equal((await see())[0], false); await save(e.DB, "planes", { pro: { credits: 1000, minutes: 600, songs: 4 } }, "Jefe", T); assert.deepEqual(await see(), [true, 4]);
  delete e.STUDIO_MUSICAI_API_KEY; assert.equal((await see())[0], false);
  const l = (await handleAccounts(new Request("https://x/api/cuentas?grupo=plan"), e, jefe, { since: 0, schema, now: T + 1 })).body; assert.deepEqual([l.counts.plan, l.accounts[0].plan.id, l.accounts[0].plan.songs], [1, "pro", 4]);
});
