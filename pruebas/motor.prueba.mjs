import test from "node:test";
import assert from "node:assert/strict";
import { handleMotor, TOPS } from "../src/motor.js";
import { base, almacen } from "./ayuda-escenario.mjs";
const ana = { id: "u1", name: "Ana", email: "ana@ejemplo.com" }, leo = { id: "u2", name: "Leo", email: "leo@ejemplo.com" }, jefe = { id: "u3", name: "Jefe", email: "jefe@ejemplo.com" };
const env = (x) => ({ DB: base(), MEDIA: almacen(), STUDIO_OWNERS: "jefe@ejemplo.com", STUDIO_ROEX_API_KEY: "inventada", ...x });
const wav = (n = 9000) => { const b = Buffer.alloc(44 + n, 7); b.write("RIFF", 0); b.writeUInt32LE(36 + n, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(44100, 24); b.writeUInt16LE(24, 34); b.write("data", 36); b.writeUInt32LE(n, 40); return new Uint8Array(b); };
let clock = Date.UTC(2026, 11, 31, 12);
// RoEx de mentira. wait: cuántas veces dice que todavía no.
function roex(o = {}) {
  const s = { log: [], up: null, wait: o.wait || 0, paid: 0, fail: {}, ...o }, J = (d, status = 200) => new Response(JSON.stringify(d), { status });
  s.fetch = async (u, q = {}) => {
    const p = u.replace("https://tonn.roexaudio.com", ""); s.log.push(p); if (s.fail[p]) return J({}, s.fail[p]); if (u.startsWith("https://tonn")) assert.equal(q.headers["X-API-Key"], "inventada");
    if (p === "/upload") return J({ signed_url: "https://nube/sube", readable_url: "https://nube/lee" }); if (p === "https://nube/sube") { s.up = new Uint8Array(await new Response(q.body).arrayBuffer()); return new Response(""); }
    if (p === "/masteringpreview") { s.sent = JSON.parse(q.body).masteringData; return J({ mastering_task_id: "t1" }); } if (p === "/retrievepreviewmaster") return s.wait-- > 0 ? J({}, 202) : J({ previewMasterTaskResults: { download_url_mastered_preview: "https://nube/muestra", preview_start_time: 41.5 } });
    if (p === "/retrievefinalmaster") { if (s.waitFull-- > 0) return J({}, 202); s.paid++; return J({ finalMasterTaskResults: { download_url_mastered: "https://nube/full" } }); } if (p === "https://nube/muestra") return new Response(wav(1200)); if (p === "https://nube/full") return new Response(wav(5000)); throw new Error(u);
  }; return s;
}
const go = (e, x, way, path, user, data, size) => handleMotor(new Request("https://x/api/motor" + path, { method: way, ...(data ? { body: data, headers: { "content-length": String(size ?? data.length) } } : {}) }), e, user, { now: () => (clock += 1000), fetch: x.fetch });
const sample = async (e, x, user) => { const r = await go(e, x, "POST", "/muestra?inicio=40&estilo=POP&fuerza=HIGH", user, wav()); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; };

test("la muestra: sube la mezcla entera, espera y se oye, sin decir de quién es", async () => {
  const e = env(), x = roex({ wait: 1 }), id = await sample(e, x, ana); assert.deepEqual(x.up, wav()); assert.deepEqual([x.sent.musicalStyle, x.sent.desiredLoudness, x.sent.previewStartTime, x.sent.forcedLoudnessInLUFS], ["POP", "HIGH", 40, -14]);
  assert.equal((await go(e, x, "GET", "/" + id, ana)).body.state, "espera"); assert.equal((await go(e, x, "GET", `/${id}/muestra`, ana)).status, 409); assert.deepEqual((await go(e, x, "GET", "/" + id, ana)).body, { state: "lista", at: 41.5 });
  const n = x.log.length; await go(e, x, "GET", "/" + id, ana); assert.equal(x.log.length, n, "ya no pregunta otra vez"); assert.equal((await go(e, x, "GET", `/${id}/muestra`, ana)).status, 200); assert.equal((await go(e, x, "GET", "/" + id, leo)).status, 404, "nadie más la ve");
});
test("sin clave, sin sesión, archivos que no son WAV y cupos", async () => {
  const x = roex(); assert.deepEqual((await go(env({ STUDIO_ROEX_API_KEY: "" }), x, "GET", "", ana)).body, { ready: false, pay: false }); assert.equal((await go(env({ STUDIO_ROEX_API_KEY: "" }), x, "POST", "/muestra", ana, wav())).body.error, "sin_motor"); assert.equal((await go(env(), x, "GET", "", null)).status, 401);
  const e = env(); assert.deepEqual((await go(e, x, "GET", "", jefe)).body, { ready: true, pay: true }); assert.equal((await go(e, x, "POST", "/muestra", ana, new Uint8Array(3000).fill(9))).status, 400); assert.equal((await go(e, x, "POST", "/muestra", ana, wav(), TOPS.size + 1)).status, 413); assert.equal(x.log.length, 0, "nada salió de aquí");
  for (let i = 0; i < TOPS.day; i++) await sample(e, x, ana); assert.equal((await go(e, x, "POST", "/muestra", ana, wav())).body.error, "limite"); await sample(e, x, leo); clock += 25 * 36e5; await sample(e, x, ana);
});
test("si RoEx falla, se dice por qué y no gasta el cupo", async () => {
  const e = env(), x = roex({ fail: { "/masteringpreview": 402 } }); for (let i = 0; i < TOPS.day + 1; i++) assert.equal((await go(e, x, "POST", "/muestra", ana, wav())).body.error, "saldo"); x.fail = { "/upload": 500 }; assert.equal((await go(e, x, "POST", "/muestra", ana, wav())).body.error, "motor");
});
test("la completa: solo el dueño, y se paga una sola vez", async () => {
  const e = env(), x = roex({ waitFull: 1 }), other = await sample(e, x, ana); await go(e, x, "GET", "/" + other, ana); assert.equal((await go(e, x, "POST", `/${other}/completa`, ana)).body.error, "cobros"); assert.equal(x.paid, 0);
  const id = await sample(e, x, jefe); assert.equal((await go(e, x, "POST", `/${id}/completa`, jefe)).status, 409); await go(e, x, "GET", "/" + id, jefe); assert.equal((await go(e, x, "POST", `/${id}/completa`, jefe)).body.state, "espera");
  const two = await Promise.all([1, 2, 3].map(() => go(e, x, "POST", `/${id}/completa`, jefe))); assert.equal(x.paid, 1); assert.ok(two.some((r) => r.body.state === "lista")); await go(e, x, "POST", `/${id}/completa`, jefe); assert.equal(x.paid, 1); assert.equal((await go(e, x, "GET", `/${id}/completa`, jefe)).stream.length, 5044);
});
test("si se paga y la descarga falla, se reintenta sin volver a pagar; y hay tope del mes", async () => {
  const e = env(), x = roex(), id = await sample(e, x, jefe); await go(e, x, "GET", "/" + id, jefe); x.fail["https://nube/full"] = 500; assert.equal((await go(e, x, "POST", `/${id}/completa`, jefe)).body.error, "motor"); x.fail = {}; assert.equal((await go(e, x, "POST", `/${id}/completa`, jefe)).body.state, "lista"); assert.equal(x.paid, 1);
  const n = await sample(e, x, jefe); await go(e, x, "GET", "/" + n, jefe); for (let i = 1; i < TOPS.month; i++) e.DB.raw.prepare("INSERT INTO motor_jobs (id, user_id, full_url, full_at, created_at) VALUES (?, 'u9', 'x', ?, 0)").run("otro" + i, clock); assert.equal((await go(e, x, "POST", `/${n}/completa`, jefe)).body.error, "tope"); assert.equal(x.paid, 1);
});
