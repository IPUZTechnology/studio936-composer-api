// Las canciones y sus grabaciones, con el servidor completo y una sesión de verdad: dos equipos a la vez no se pisan, y una grabación borrada se puede recuperar.
import test from "node:test";
import assert from "node:assert/strict";
import { baseCuentas, almacen } from "./ayuda-escenario.mjs";
import { sweepTracks } from "../src/grabaciones.js";
import worker from "../src/index.js";

const Origin = "https://ipuztechnology.github.io"; let n = 0;
async function house() {
  const env = { DB: baseCuentas(), MEDIA: almacen(), BETTER_AUTH_SECRET: "un-secreto-inventado-para-las-pruebas-936" };
  const go = async (way, path, body, cookie) => { const raw = body instanceof Uint8Array, r = await worker.fetch(new Request("https://api.ejemplo" + path, { method: way, headers: { Origin, "cf-connecting-ip": "10.1.0." + ++n, ...(raw ? { "Content-Type": "audio/wav" } : body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) }, ...(body ? { body: raw ? body : JSON.stringify(body) } : {}) }), env, { waitUntil() {} }); const t = new Uint8Array(await r.arrayBuffer()); let d = null; try { d = JSON.parse(new TextDecoder().decode(t)); } catch (_) {} return { status: r.status, d, bytes: t, cookie: (r.headers.get("set-cookie") || "").split(";")[0] }; };
  const who = async (email) => { const c = (await go("POST", "/api/auth/sign-up/email", { name: "Alguien", email, password: "clave-segura-1" })).cookie; assert.ok(c); return (way, path, body) => go(way, path, body, c); }; return { env, who, go };
}
const song = (x = {}) => ({ id: "c1", title: "Faro", project: { v: 1 }, ...x });
test("dos equipos guardan la misma canción: el segundo no pisa al primero", async () => {
  const h = await house(), a = await h.who("ana@ejemplo.com"), first = (await a("POST", "/api/compositions", song())).d.updated; assert.equal((await a("GET", "/api/compositions")).d.compositions[0].updated, first);
  const one = await a("PUT", "/api/compositions/c1?base=" + first, song({ project: { v: "equipo 1" } })); assert.equal(one.status, 200); assert.ok(one.d.updated > first, "aunque caiga en el mismo milisegundo");
  const two = await a("PUT", "/api/compositions/c1?base=" + first, song({ project: { v: "equipo 2" } })); assert.deepEqual([two.status, two.d.error], [409, "cambio"]); assert.equal((await a("GET", "/api/compositions")).d.compositions[0].project.v, "equipo 1");
  assert.equal((await a("PUT", "/api/compositions/c1?base=" + one.d.updated, song({ project: { v: 3 } }))).status, 200); assert.equal((await a("PUT", "/api/compositions/c1", song({ project: { v: 4 } }))).status, 200, "un estudio de antes sigue guardando"); assert.equal((await a("PUT", "/api/compositions/otra?base=5", song())).status, 404);
  const b = await h.who("leo@ejemplo.com"); assert.equal((await b("PUT", "/api/compositions/c1?base=" + first, song())).status, 404, "lo de otra cuenta no se nota");
});
test("una grabación borrada queda en la papelera, suena y vuelve", async () => {
  const h = await house(), a = await h.who("ana@ejemplo.com"), b = await h.who("leo@ejemplo.com"), up = async () => (await a("POST", "/api/tracks?compositionId=c1&section=verse&instrument=voz&label=Voz&durationSec=9", new Uint8Array(500).fill(3))).d.id, t = await up(), space = async () => (await a("GET", "/api/nube")).d.space;
  assert.equal((await space()).takes, 500); assert.equal((await b("DELETE", "/api/tracks/" + t)).status, 404); assert.equal((await a("DELETE", "/api/tracks/" + t)).status, 200);
  const l = (await a("GET", "/api/tracks")).d.tracks; assert.equal(l.length, 1); assert.ok(l[0].gone); assert.equal((await b("GET", "/api/tracks")).d.tracks.length, 0); assert.equal((await a("GET", `/api/tracks/${t}/file`)).bytes.length, 500, "el otro equipo todavía la puede traer");
  const s = await space(); assert.deepEqual([s.takes, s.by.papelera, s.used], [0, 500, 500]); assert.equal((await b("POST", `/api/tracks/${t}/vuelve`)).status, 404); assert.equal((await a("POST", `/api/tracks/${t}/vuelve`)).status, 200); assert.equal((await space()).takes, 500);
  assert.equal((await a("DELETE", `/api/tracks/${t}?ya=1`)).status, 409, "para siempre, solo desde la papelera"); await a("DELETE", "/api/tracks/" + t); assert.equal((await a("DELETE", `/api/tracks/${t}?ya=1`)).status, 200); assert.equal(h.env.MEDIA.m.size, 0);
});
test("a los 30 días se va, menos si una canción la usa", async () => {
  const h = await house(), a = await h.who("ana@ejemplo.com"), up = async () => (await a("POST", "/api/tracks?compositionId=c1&section=verse", new Uint8Array(40))).d.id, free = await up(), used = await up(); await a("POST", "/api/compositions", song({ project: { canales: { takes: { verse: [{ id: "x", cloudTrackId: used }] } } } }));
  await a("DELETE", "/api/tracks/" + free); await a("DELETE", "/api/tracks/" + used); const me = h.env.DB.raw.prepare('SELECT id FROM "user"').get().id, D = 864e5; assert.equal(await sweepTracks(h.env, me, Date.now() + 29 * D), 0);
  assert.equal(await sweepTracks(h.env, me, Date.now() + 31 * D), 1); assert.deepEqual((await a("GET", "/api/tracks")).d.tracks.map((t) => t.id), [used]); assert.equal(h.env.MEDIA.m.size, 1); assert.equal((await a("DELETE", `/api/tracks/${used}?ya=1`)).status, 409);
});
