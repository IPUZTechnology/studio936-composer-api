import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { handleCloud, SPACE, TOPS } from "../src/nube.js";
import { base, almacen } from "./ayuda-escenario.mjs";

const ana = { id: "u1", name: "Ana", email: "ana@ejemplo.com" }, leo = { id: "u2", name: "Leo", email: "leo@ejemplo.com" }, jefe = { id: "u3", name: "Jefe", email: "jefe@ejemplo.com" }, DAY = 864e5;
let clock = Date.UTC(2027, 0, 1); const env = () => ({ DB: base(), MEDIA: almacen(), STUDIO_OWNERS: "jefe@ejemplo.com" }), sha = (b) => createHash("sha256").update(b).digest("hex"), bytes = (n, v = 7) => new Uint8Array(n).fill(v);
const go = (e, way, path, user, data) => { const raw = data instanceof Uint8Array; return handleCloud(new Request("https://x/api/nube" + path, { method: way, headers: raw ? { "content-length": String(data.length) } : {}, ...(data !== undefined ? { body: raw ? data : JSON.stringify(data) } : {}) }), e, user, { now: () => (clock += 1000) }); };
const up = async (e, b, user = ana) => { const r = await go(e, "PUT", "/pieza/" + sha(b), user, b); assert.equal(r.status, 200, JSON.stringify(r.body)); return sha(b); };
const thing = (parts = [], x = {}) => ({ base: 0, title: "Faro", data: { title: "Faro" }, files: parts.length ? [{ n: "0", type: "audio/mpeg", size: 10, parts }] : [], ...x });
const look = async (e, user = ana) => (await go(e, "GET", "", user)).body;

test("sube, se ve en otro equipo y vuelve igual", async () => {
  const e = env(), b = bytes(900), s = await up(e, b), r = await go(e, "PUT", "/cosa/karaoke/k1", ana, thing([s])); assert.deepEqual(r.body, { rev: 1 });
  const l = await look(e); assert.deepEqual([l.things[0].kind, l.things[0].id, l.things[0].rev, l.things[0].title, l.things[0].size], ["karaoke", "k1", 1, "Faro", 900]); assert.deepEqual([l.space.used, l.space.by.karaoke, l.space.top, l.space.plan], [900, 900, SPACE.gratis, "gratis"]);
  const d = (await go(e, "POST", "/pide", ana, { cosas: [["karaoke", "k1"], ["karaoke", "otro"]] })).body.things; assert.equal(d.length, 1); assert.equal(d[0].data.title, "Faro"); assert.deepEqual(d[0].files[0].parts, [s]);
  const g = await go(e, "GET", "/pieza/" + s, ana); assert.deepEqual(new Uint8Array(g.stream), b); assert.equal(g.headers["Cache-Control"], "private, no-store");
});
test("si otro equipo la cambió, no la pisa", async () => {
  const e = env(); await go(e, "PUT", "/cosa/estudio/r1", ana, thing()); assert.equal((await go(e, "PUT", "/cosa/estudio/r1", ana, thing([], { base: 1, data: { v: 2 } }))).body.rev, 2);
  const r = await go(e, "PUT", "/cosa/estudio/r1", ana, thing([], { base: 1, data: { v: 9 } })); assert.deepEqual([r.status, r.body.error, r.body.rev], [409, "cambio", 2]); assert.equal((await go(e, "PUT", "/cosa/estudio/r1", ana, thing())).body.error, "cambio");
  assert.equal((await go(e, "DELETE", "/cosa/estudio/r1?base=1", ana)).body.error, "cambio", "ni la borra"); assert.equal((await go(e, "POST", "/pide", ana, { cosas: [["estudio", "r1"]] })).body.things[0].data.v, 2);
});
test("no queda a medias: sin todos sus pedazos no se guarda", async () => {
  const e = env(), a = await up(e, bytes(5)), b = sha(bytes(6)); assert.deepEqual((await go(e, "POST", "/faltan", ana, { piezas: [a, b] })).body.faltan, [b]); const r = await go(e, "PUT", "/cosa/audio/a1", ana, thing([a, b])); assert.deepEqual([r.status, r.body.error, r.body.faltan], [409, "faltan", [b]]); assert.equal((await look(e)).things.length, 0);
  assert.equal((await go(e, "PUT", "/pieza/" + b, ana, bytes(5))).body.error, "huella", "uno dañado no entra"); await up(e, bytes(6)); assert.equal((await go(e, "PUT", "/cosa/audio/a1", ana, thing([a, b]))).body.rev, 1);
});
test("cada quien lo suyo", async () => {
  const e = env(), s = await up(e, bytes(50)); await go(e, "PUT", "/cosa/audio/a1", ana, thing([s])); assert.equal((await go(e, "GET", "", null)).status, 401); assert.equal((await go(e, "GET", "/pieza/" + s, leo)).status, 404); assert.equal((await look(e, leo)).things.length, 0); assert.equal((await go(e, "POST", "/pide", leo, { cosas: [["audio", "a1"]] })).body.things.length, 0);
  assert.deepEqual((await go(e, "POST", "/faltan", leo, { piezas: [s] })).body.faltan, [s], "no dice que otro lo tiene"); assert.equal((await go(e, "PUT", "/cosa/audio/a1", leo, thing([s]))).body.error, "faltan"); assert.equal((await go(e, "DELETE", "/cosa/audio/a1?base=1", leo)).status, 404); await go(e, "DELETE", "/papelera", leo); assert.equal((await look(e)).things.length, 1);
});
test("lo borrado queda 30 días y se puede traer de vuelta", async () => {
  const e = env(), s = await up(e, bytes(70)); await go(e, "PUT", "/cosa/karaoke/k", ana, thing([s])); assert.equal((await go(e, "DELETE", "/cosa/karaoke/k?base=1", ana)).status, 200); let l = await look(e); assert.ok(l.things[0].gone); assert.equal(l.space.by.papelera, 70);
  assert.equal((await go(e, "POST", "/cosa/karaoke/k/vuelve", ana)).body.rev, 3); assert.equal((await look(e)).things[0].gone, null); await go(e, "DELETE", "/cosa/karaoke/k?base=3", ana);
  clock += 29 * DAY; assert.equal((await look(e)).things.length, 1); assert.equal(e.MEDIA.m.size, 1); clock += 2 * DAY; l = await look(e); assert.equal(l.things.length, 0); assert.equal(e.MEDIA.m.size, 0); assert.equal(l.space.used, 0);
});
test("vaciar la papelera libera el espacio y no toca lo que otra cosa usa", async () => {
  const e = env(), a = await up(e, bytes(10, 1)), b = await up(e, bytes(20, 2)); await go(e, "PUT", "/cosa/karaoke/k", ana, thing([a, b])); await go(e, "PUT", "/cosa/canal/c", ana, thing([a])); assert.equal((await look(e)).space.used, 30, "el mismo archivo se cuenta una vez"); assert.equal(e.MEDIA.m.size, 2);
  await go(e, "DELETE", "/cosa/karaoke/k?base=1", ana); assert.equal((await go(e, "DELETE", "/papelera", ana)).body.space.used, 10); assert.equal(e.MEDIA.m.size, 1); assert.equal((await go(e, "GET", "/pieza/" + a, ana)).status, 200); assert.equal((await go(e, "DELETE", "/papelera/canal/c", ana)).status, 200); assert.equal((await look(e)).things.length, 1, "lo que no está en la papelera no se borra por ahí");
});
test("la limpieza respeta lo que se está subiendo", async () => {
  const e = env(), s = await up(e, bytes(33)); clock += 1.9 * DAY; await look(e); assert.equal(e.MEDIA.m.size, 1); await go(e, "POST", "/faltan", ana, { piezas: [s] }); clock += 1.9 * DAY; await look(e); assert.equal(e.MEDIA.m.size, 1); clock += 1 * DAY; await look(e); assert.equal(e.MEDIA.m.size, 0);
  assert.equal((await go(e, "PUT", "/cosa/audio/a", ana, thing([s]))).body.error, "faltan");
});
test("el tope de cada plan, y las grabaciones cuentan", async () => {
  const e = env(), was = { ...SPACE }; try {
    SPACE.gratis = 100; await up(e, bytes(60)); const r = await go(e, "PUT", "/pieza/" + sha(bytes(50)), ana, bytes(50)); assert.deepEqual([r.status, r.body.error, r.body.space.used], [409, "sin_espacio", 60]); assert.equal(e.MEDIA.m.size, 1); await up(e, bytes(60)); // lo que ya está no pide espacio
    e.DB.raw.exec("CREATE TABLE tracks (id TEXT, user_id TEXT, r2_key TEXT, size INTEGER)"); await e.MEDIA.put("t", bytes(30)); e.DB.raw.exec("INSERT INTO tracks VALUES ('1', 'u1', 't', NULL), ('2', 'u1', 'no', NULL), ('3', 'u2', 'x', 999)"); assert.deepEqual([(await look(e)).space.takes, (await look(e)).space.used], [30, 90]); assert.equal((await go(e, "PUT", "/pieza/" + sha(bytes(20)), ana, bytes(20))).body.error, "sin_espacio");
    assert.equal((await look(e, jefe)).space.plan, "equipo"); SPACE.all = 70; assert.equal((await go(e, "PUT", "/pieza/" + sha(bytes(20)), jefe, bytes(20))).body.error, "lleno");
  } finally { Object.assign(SPACE, was); }
});
test("lo raro no entra", async () => {
  const e = env(); for (const p of ["/cosa/otra/x", "/cosa/audio/a%2Fb", "/cosa/audio/", "/pieza/abc", "/nada"]) assert.equal((await go(e, "PUT", p, ana, thing())).status, 404, p); for (const f of [[{ n: "0", size: 1, parts: ["x"] }], [{ n: "a/b", size: 1, parts: [] }], "x", [{ n: "0", size: 1, parts: [] }, { n: "0", size: 1, parts: [] }]]) assert.equal((await go(e, "PUT", "/cosa/audio/a", ana, { ...thing(), files: f })).status, 400);
  assert.equal((await go(e, "PUT", "/cosa/audio/a", ana, thing([], { data: { x: "y".repeat(TOPS.data) } }))).status, 413); assert.equal((await go(e, "PUT", "/cosa/audio/a", ana, thing([], { base: 5 }))).status, 404); const big = new Request("https://x/api/nube/pieza/" + "a".repeat(64), { method: "PUT", headers: { "content-length": String(TOPS.piece + 1) }, body: bytes(1) }); assert.equal((await handleCloud(big, e, ana)).status, 413);
});
