import test from "node:test";
import assert from "node:assert/strict";
import { base } from "./ayuda-escenario.mjs";
import { handleEarnings } from "../src/ganancias.js";
import { schema } from "../src/tiendas.js";
const ana = { id: "u1", name: "Ana" }, leo = { id: "u2", name: "Leo" }, jefe = { id: "u3", name: "Jefe", email: "jefe@ejemplo.com" }, H = (c) => c.repeat(64), P1 = "persona-00000001", P2 = "persona-00000002"; let clock = 1e12;
async function env() {
  const e = { DB: base(), STUDIO_OWNERS: jefe.email }, put = (q, ...a) => e.DB.raw.prepare(q).run(...a); await schema(e.DB);
  for (const [u, p, n] of [["u1", P1, "Ana"], ["u2", P2, "Leo"]]) put("INSERT INTO stage_people (user_id, id, name, created_at) VALUES (?, ?, ?, 0)", u, p, n);
  for (const [id, u, t, isrc, link, cut] of [["r1", "u1", "Faro de sal", "XX-AA1-27-00001", "toolost:real", 1500], ["r2", "u2", "Calle nueve", "XXAA12700002", "toolost:real", 2000], ["r3", "u1", "Ensayo", "XXAA12700003", "toolost:prueba", 1500]]) { put("INSERT INTO store_sends (id, link, release_id, n, user_id, state, data, remote, created_at, updated_at) VALUES (?, ?, ?, 1, ?, 'publicada', ?, ?, 0, 0)", "s" + id, link, id, u, JSON.stringify({ title: t }), JSON.stringify({ isrc, upc: "19" + id })); put("INSERT INTO store_deals VALUES (?, ?, ?, 0)", id, u, cut); }
  return e;
}
const go = async (e, way, path, user, b) => handleEarnings(new Request("https://x/api/ganancias" + path, { method: way, ...(b ? { body: JSON.stringify(b) } : {}) }), e, user, { now: () => (clock += 1000) });
const filas = [["xxaa12700001", "Spotify", "2026-11", 1200, 4000000], ["XXAA12700001", "Spotify", "2026-11", 300, 1000000], ["XXAA12700001", "Apple Music", "2026-12", 100, 700001], ["19r2", "Spotify", "2026-12", 50, 200000], ["XXAA12700003", "Spotify", "2026-12", 9, 90000], ["OTRO", "Spotify", "2026-12", 1, 5000]], rep = (y) => ({ nombre: "Diciembre", huella: H("a"), filas, seguro: true, ...y });

test("el reporte se une con cada canción, con el reparto que aceptó su artista", async () => {
  const e = await env(), see = (await go(e, "POST", "/reporte", jefe, rep({ seguro: false }))).body; assert.deepEqual([see.songs, see.gross, see.missed, see.lost.map((x) => x.codigo)], [2, 5900001, 95000, ["XXAA12700003", "OTRO"]]); assert.equal((await go(e, "GET", "/mias", ana)).body.earned, 0, "revisar no guarda nada");
  const r = (await go(e, "POST", "/reporte", jefe, rep())).body; assert.equal(r.people.length, 2); const m = (await go(e, "GET", "/mias", ana)).body; assert.deepEqual([m.earned, m.due, m.songs.length, m.songs[0].plays], [4250000 + 595001, 4845001, 1, 1600], "el centavo suelto es del artista"); assert.deepEqual(m.songs[0].stores.map((x) => x.store), ["Spotify", "Apple Music"]); assert.deepEqual(m.months.map((x) => x.month), ["2026-12", "2026-11"]);
  assert.equal((await go(e, "GET", "/mias", leo)).body.earned, 160000); assert.equal((await go(e, "POST", "/reporte", jefe, rep())).body.error, "repetido"); assert.equal((await go(e, "GET", "/mias", ana)).body.earned, 4845001);
});
test("no se paga de más, y un reporte ya pagado no se deshace", async () => {
  const e = await env(), id = (await go(e, "POST", "/reporte", jefe, rep())).body.reports[0].id, pay = (micro, p = P1) => go(e, "POST", "/pago", jefe, { id: p, micro, nota: "Transferencia" }); assert.equal((await pay(4845002)).body.error, "de_mas"); const r = await pay(4845001); assert.equal(r.body.people.find((p) => p.id === P1).due, 0); assert.equal((await pay(1)).body.error, "de_mas");
  assert.equal((await go(e, "DELETE", "/reporte/" + id, jefe)).body.error, "ya_pagado"); assert.equal((await go(e, "DELETE", "/pago/" + r.body.payouts[0].id, jefe)).status, 200); assert.equal((await go(e, "DELETE", "/reporte/" + id, jefe)).status, 200); assert.equal((await go(e, "GET", "/mias", ana)).body.earned, 0); assert.equal((await go(e, "POST", "/reporte", jefe, rep())).status, 200, "deshecho, se puede cargar otra vez");
});
test("la comisión empieza sin decidir, y cada puerta pide a quien es", async () => {
  const e = await env(); assert.equal((await go(e, "GET", "", jefe)).body.corte, null); for (const c of [-1, 9001, 1.5, "15"]) assert.equal((await go(e, "PUT", "/comision", jefe, { corte: c })).status, 400); assert.equal((await go(e, "PUT", "/comision", jefe, { corte: 1500 })).body.corte, 1500); assert.equal((await go(e, "PUT", "/comision", jefe, { corte: null })).body.corte, null);
  for (const [w, p] of [["GET", ""], ["PUT", "/comision"], ["POST", "/reporte"], ["POST", "/pago"]]) { assert.equal((await go(e, w, p, ana, w === "GET" ? null : {})).status, 403); assert.equal((await go(e, w, p, null, w === "GET" ? null : {})).status, 401); } assert.equal((await go(e, "POST", "/reporte", jefe, rep({ filas: [["A", "Spotify", "2026-13", 1, 1]] }))).body.error, "filas");
});
