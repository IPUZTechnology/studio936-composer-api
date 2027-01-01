import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { base, almacen } from "./ayuda-escenario.mjs";
import { handleStores } from "../src/tiendas.js";
import { schema, handleReview } from "../src/revision.js";
import { save } from "../src/ajustes.js";
import { flacSize, toFlac, wavShape } from "../src/flac.js";
const ana = { id: "u1", name: "Ana", email: "ana@ejemplo.com" }, jefe = { id: "u3", name: "Jefe", email: "jefe@ejemplo.com" }, R = "lanzamiento-00001", DAY = 864e5; let clock = Date.UTC(2027, 0, 10, 12);
const wav = (n = 9001, bits = 24) => { const W = bits / 4, b = Buffer.alloc(56 + n * W); b.write("RIFF", 0); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(44100, 24); b.writeUInt16LE(bits, 34); b.write("LIST", 36); b.writeUInt32LE(4, 40); b.write("data", 48); b.writeUInt32LE(n * W, 52); for (let i = 56; i < b.length; i++) b[i] = (i * 31 + (i >> 7)) & 255; return new Uint8Array(b); };
async function env(x = {}) {
  const e = { DB: base(), MEDIA: almacen(), BETTER_AUTH_URL: "https://api.ejemplo", STUDIO_OWNERS: jefe.email, STUDIO_TOOLOST_CLIENT_ID: "app", STUDIO_TOOLOST_CLIENT_SECRET: "secreto-inventado", ...x }, w = wav(); await schema(e.DB); await e.MEDIA.put("m", w); await e.MEDIA.put("c", new Uint8Array([1, 2, 3]));
  const data = { title: "Faro de sal", lyricist: "Ana", composer: "Ana", lyrics: "letra inventada", instrumental: false, says: { ai: "parte", explicit: false } }; e.DB.raw.prepare("INSERT INTO releases VALUES (?, 'u1', 1, 0)").run(R); e.DB.raw.prepare("INSERT INTO stage_people (user_id, id, name, created_at) VALUES ('u1', 'p1', 'Marina Duarte', 0)").run();
  e.DB.raw.prepare("INSERT INTO release_versions (release_id, n, state, data, audio_key, audio_size, cover_key, cover_type, cover_size, updated_at) VALUES (?, 1, 'aprobada', ?, 'm', ?, 'c', 'image/jpeg', 3, 0)").run(R, JSON.stringify(data), w.length); return e;
}
function lost(o = {}) { // Too Lost de mentira, con la forma de la librería abierta
  const s = { log: [], fail: {}, status: "draft", n: 0, body: {}, ...o }, J = (d, status = 200) => new Response(JSON.stringify(d), { status });
  s.fetch = async (u, q = {}) => {
    const k = (q.method || "GET") + " " + u.replace(/^https:\/\/api(-sandbox)?\.toolost\.com\/v1/, (_, t) => ((s.real = !t), "")); s.log.push(k); const f = s.fail[k]; if (f) { if (f.before) f.before(); return J(f.d || {}, f.status); }
    if (u === "https://toolost.com/oauth/token") { const b = new URLSearchParams(q.body); s.token = Object.fromEntries(b); return J({ access_token: "acceso" + ++s.n, refresh_token: "renueva" + s.n, expires_in: 3600 }); } if (!u.startsWith("https://nube")) assert.equal(q.headers.Authorization, "Bearer acceso" + s.n); if (q.body && typeof q.body === "string") s.body[k] = JSON.parse(q.body);
    if (k === "POST /releases") return J({ data: { id: 77, status: "draft" } }); if (k.endsWith("/upload-url")) return J({ data: { uploadUrl: "https://nube/sube", fileKey: "llave", method: "PUT", headers: { "x-a": "1" } } }); if (k === "PUT https://nube/sube") { s.up = new Uint8Array(await new Response(q.body).arrayBuffer()); return new Response(""); }
    if (k.endsWith("/submit")) { s.status = "in_review"; return J({ data: {} }); } if (k === "GET /releases/77") return J({ data: { id: 77, status: s.status, upc: "123", tracks: [{ isrc: "XX1" }] } }); return J({ data: {} });
  }; return s;
}
const go = (e, x, way, path, user, b) => handleStores(new Request("https://x/api/tiendas" + path, { method: way, ...(b ? { body: JSON.stringify(b) } : {}) }), e, user, { now: () => (clock += 1000), fetch: x.fetch });
const link = async (e, x) => { const { url } = (await go(e, x, "POST", "/conectar", jefe, { servicio: "toolost" })).body, q = new URL(url).searchParams; return { q, back: await go(e, x, "GET", "/regreso?code=abc&state=" + q.get("state"), null) }; };
const ask = (y) => ({ servicio: "toolost", id: R, n: 1, fecha: new Date(clock + 30 * DAY).toISOString().slice(0, 10), genero: "Folk", idioma: "es", acepto: true, ...y });

test("el FLAC tiene el tamaño anunciado, y avisa si el WAV llegó cortado", async () => {
  for (const [n, bits] of [[9001, 24], [4096, 16], [5, 16], [4096 * 130 + 7, 16]]) { const w = wav(n, bits), sh = wavShape(w.subarray(0, 65536), w.length); assert.deepEqual(sh, { rate: 44100, bits, from: 56, samples: n }); const f = new Uint8Array(await new Response(toFlac(new Response(w).body, sh)).arrayBuffer()); assert.equal(f.length, flacSize(sh)); assert.equal(f[42 + 2], 0x70); }
  await assert.rejects(new Response(toFlac(new Response(wav(9000).subarray(0, 30000)).body, { rate: 44100, bits: 24, from: 56, samples: 9000 })).arrayBuffer());
});
test("conectar: la llave de regreso sirve una vez, y el permiso queda cifrado", async () => {
  const e = await env(), x = lost(); assert.equal((await go(e, x, "GET", "", ana)).status, 403); assert.equal((await go(e, x, "GET", "", jefe)).body.services[0].linked, false); const { q, back } = await link(e, x); assert.equal(back.status, 200); assert.match(back.stream, /quedó conectado<\/h1>/); assert.ok(!/No quedó/.test(back.stream));
  assert.equal(q.get("redirect_uri"), "https://api.ejemplo/api/tiendas/regreso"); assert.equal(createHash("sha256").update(x.token.code_verifier).digest("base64url"), q.get("code_challenge")); const s = (await go(e, x, "GET", "", jefe)).body.services[0]; assert.deepEqual([s.linked, s.real, s.by], [true, false, "Jefe"]);
  assert.ok(!JSON.stringify(e.DB.raw.prepare("SELECT * FROM store_links").all()).includes("acceso1")); const k = x.n; assert.match((await go(e, x, "GET", "/regreso?code=abc&state=" + q.get("state"), null)).stream, /No quedó/); assert.match((await go(e, x, "GET", "/regreso?code=abc", null)).stream, /No quedó/); assert.equal(x.n, k);
});
test("manda lo aprobado: sonido, datos, portada y entrega, al ambiente de pruebas", async () => {
  const e = await env(), x = lost(); await link(e, x); const r = await go(e, x, "POST", "/enviar", jefe, ask()); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.send.state, "tienda_revisa"); assert.equal(x.real, false); assert.equal(String.fromCharCode(...x.up.subarray(0, 4)), "fLaC");
  const t = x.body["PUT /releases/77/tracks"].tracks[0], m = x.body["PATCH /releases/77/metadata"]; assert.deepEqual([t.title, t.audioFileKey, t.aiAssisted, t.artists[0].name, m.primaryGenre, m.cLine], ["Faro de sal", "llave", true, "Marina Duarte", "Folk", "Marina Duarte"]); assert.equal((await go(e, x, "GET", new URL(m.coverUrl).pathname.replace("/api/tiendas", ""), null)).status, 200); assert.equal((await go(e, x, "GET", "/portada/0000000000000000", null)).status, 404);
  assert.equal((await go(e, x, "POST", "/enviar", jefe, ask())).body.error, "ya_enviada"); x.status = "live"; const s = (await go(e, x, "GET", "/envio/" + r.body.send.id, jefe)).body.send; assert.deepEqual([s.state, s.upc, s.isrc], ["publicada", "123", "XX1"]); assert.equal((await go(e, x, "GET", "/mias", ana)).body.sends.length, 0, "lo de prueba no se le muestra al artista");
});
test("lo que no está aprobado, sin el sí del dueño o sin tiempo, no sale", async () => {
  const e = await env(), x = lost(); assert.equal((await go(e, x, "POST", "/enviar", jefe, ask())).body.error, "sin_conectar"); await link(e, x); const n = x.log.length, why = async (y, u = jefe) => (await go(e, x, "POST", "/enviar", u, ask(y))).body.error;
  assert.equal(await why({}, ana), "solo_dueno"); assert.equal(await why({ acepto: "si" }), "falta_acepto"); assert.equal(await why({ n: 2 }), "sin_aprobar"); assert.equal(await why({ fecha: new Date(clock + 3 * DAY).toISOString().slice(0, 10) }), "fecha"); assert.equal(await why({ genero: "" }), "genero"); for (const s of ["revision", "arreglar", "no", "borrador"]) { e.DB.raw.prepare("UPDATE release_versions SET state = ?").run(s); assert.equal(await why({}), "sin_aprobar"); } assert.equal(x.log.length, n);
  assert.equal((await go(await env({ STUDIO_TOOLOST_CLIENT_ID: "" }), x, "POST", "/conectar", jefe, { servicio: "toolost" })).body.error, "sin_clave");
});
test("si se corta, al repetir sigue donde iba y no entrega dos veces", async () => {
  const e = await env(), x = lost(); await link(e, x); x.fail["PATCH /releases/77/metadata"] = { status: 422, d: { errors: { primaryGenre: ["no"] } } }; const r = await go(e, x, "POST", "/enviar", jefe, ask()); assert.deepEqual([r.body.error, r.body.why], ["datos", ["primaryGenre"]]); assert.match((await go(e, x, "GET", "", jefe)).body.sends[0].error, /primaryGenre/);
  x.fail = { "POST /releases/77/submit": { status: 500, before: () => (x.status = "in_review") } }; assert.equal((await go(e, x, "POST", "/enviar", jefe, ask({ genero: "Folclor" }))).body.error, "tienda"); x.fail = {}; assert.equal((await go(e, x, "POST", "/enviar", jefe, ask())).status, 200); const n = (k) => x.log.filter((l) => l === k).length; assert.deepEqual([n("POST /releases"), n("PUT https://nube/sube"), n("POST /releases/77/submit")], [1, 1, 1]);
});
test("el permiso se renueva solo, una vez, y otra versión no se duplica en las tiendas", async () => {
  const e = await env({ STUDIO_TOOLOST_REAL: "si" }), x = lost(); await link(e, x); clock += DAY / 12;
  assert.equal((await go(e, x, "POST", "/enviar", jefe, ask())).body.error, "sin_reparto"); const yes = async (corte, u = ana) => (await go(e, x, "POST", "/acepto", u, { id: R, corte })).body.error; assert.equal(await yes(1500), "reparto_cambio", "sin porcentaje decidido nadie acepta"); await save(e.DB, "comision", 1500, "Jefe", clock); assert.equal(await yes(1000), "reparto_cambio"); assert.equal(await yes(1500, jefe), "no_esta"); assert.equal(await yes(1500), undefined);
  await save(e.DB, "comision", 3000, "Jefe", clock); await yes(3000); assert.deepEqual((await go(e, x, "GET", "/mias", ana)).body.deals, { [R]: 1500 }, "lo aceptado no cambia"); assert.equal((await go(e, x, "POST", "/enviar", jefe, ask())).status, 200);
  assert.equal((await handleReview(new Request("https://x/api/revision/" + R, { method: "DELETE" }), e, ana)).body.error, "en_tiendas"); assert.equal(x.real, true); assert.equal(x.token.refresh_token, "renueva1"); assert.equal(x.n, 2); assert.equal((await go(e, x, "GET", "/mias", ana)).body.sends[0].title, "Faro de sal");
  e.DB.raw.prepare("UPDATE release_versions SET n = 2").run(); e.DB.raw.prepare("UPDATE releases SET n = 2").run(); assert.equal((await go(e, x, "POST", "/enviar", jefe, ask({ n: 2 }))).body.error, "otra_version"); e.STUDIO_TOOLOST_CLIENT_SECRET = "otro"; assert.equal((await go(e, x, "GET", "/opciones?servicio=toolost", jefe)).body.error, "autorizar");
});
