import test from "node:test";
import assert from "node:assert/strict";
import { handleSplit, MICRO_PER_MINUTE, probeSplit, roleOf, TOPS } from "../src/separar.js";
import { handleAI, schema } from "../src/ai.js";
import { save, turn } from "../src/ajustes.js";
import { base } from "./ayuda-escenario.mjs";
const ana = { id: "u1", email: "ana@ejemplo.com" }, leo = { id: "u2", email: "leo@ejemplo.com" }, jefe = { id: "u3", email: "jefe@ejemplo.com" }, H = "a".repeat(64);
const env = (x) => ({ DB: base(), STUDIO_OWNERS: "jefe@ejemplo.com", STUDIO_AI_ACCOUNTS: "ana@ejemplo.com", STUDIO_MUSICAI_API_KEY: "inventada", ...x });
const wav = (secs = 6) => { const n = secs * 176400, b = Buffer.alloc(44 + n, 3); b.write("RIFF", 0); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(44100, 24); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n, 40); return new Uint8Array(b); };
let clock = Date.UTC(2027, 0, 10, 12);
function music(o = {}) { // Music AI de mentira
  const s = { log: [], fail: {}, wait: 0, status: "SUCCEEDED", result: { vocals: "https://cdn/v", drums: "https://cdn/d", bass: "https://cdn/b", guitars: "https://cdn/g", other: "https://cdn/o" }, ...o }, J = (d, status = 200) => new Response(JSON.stringify(d), { status });
  s.fetch = async (u, q = {}) => {
    const k = (q.method || "GET") + " " + u.replace("https://api.music.ai/v1", ""); s.log.push(k); if (s.fail[k] === "corte") throw new Error("corte"); if (s.fail[k]) return J({}, s.fail[k]); if (u.startsWith("https://api.music.ai")) assert.equal(q.headers.Authorization, "inventada");
    if (k === "GET /upload") return J({ uploadUrl: "https://nube/sube", downloadUrl: "https://nube/lee" }); if (k === "PUT https://nube/sube") { s.up = new Uint8Array(await new Response(q.body).arrayBuffer()); return new Response(""); }
    if (k === "POST /job") { s.sent = JSON.parse(q.body); return J({ id: "job-1" }); } if (k === "GET /job/job-1") return J(s.wait-- > 0 ? { status: "STARTED" } : { status: s.status, result: s.status === "SUCCEEDED" ? s.result : null, error: { code: "BAD_INPUT" } });
    if (k === "DELETE /job/job-1") return J({ id: "job-1" }); if (k === "GET /application") return J({ id: "x" }); if (u.startsWith("https://cdn/")) return new Response(u.slice(-1)); throw new Error(k);
  }; return s;
}
const go = (e, x, way, path, user, data, size) => handleSplit(new Request("https://x/api/separar" + path, { method: way, ...(data ? { body: data, headers: { "content-length": String(size ?? data.length) } } : {}) }), e, user, { now: () => (clock += 1000), fetch: x.fetch });
const spent = (e) => e.DB.raw.prepare("SELECT status, cost_micro AS c, in_tokens AS s FROM ai_usage WHERE task = 'separar' ORDER BY created_at").all().map((r) => [r.status, r.c, r.s]);

test("sube la canción, espera, baja cada canal y lo borra, sin decir de quién es", async () => {
  const e = env(), x = music({ wait: 1 }), song = wav(60), r = await go(e, x, "POST", "?huella=" + H, ana, song), id = r.body.id; assert.equal(r.status, 200, JSON.stringify(r.body)); assert.deepEqual(x.up, song); assert.equal(x.sent.params.inputUrl, "https://nube/lee"); assert.ok(!JSON.stringify(x.sent).includes("ana"));
  assert.deepEqual(spent(e), [["listo", 5 * MICRO_PER_MINUTE, 60]]); assert.equal((await go(e, x, "GET", "/" + id, ana)).body.state, "espera"); assert.equal((await go(e, x, "GET", `/${id}/0`, ana)).status, 409);
  assert.deepEqual((await go(e, x, "GET", "/" + id, ana)).body, { state: "lista", canales: ["bajo", "bateria", "guitarra", "otros", "voz"] }); assert.equal(await new Response((await go(e, x, "GET", `/${id}/4`, ana)).stream).text(), "v"); assert.equal((await go(e, x, "GET", `/${id}/9`, ana)).status, 404); assert.equal((await go(e, x, "GET", "/" + id, jefe)).status, 404, "nadie más la ve");
  const jobs = () => x.log.filter((l) => l === "POST /job").length; assert.equal((await go(e, x, "POST", "?huella=" + H, ana, song)).body.id, id); assert.equal(jobs(), 1, "la misma canción no se paga dos veces");
  assert.equal((await go(e, x, "DELETE", "/" + id, ana)).status, 200); assert.ok(x.log.includes("DELETE /job/job-1")); assert.equal((await go(e, x, "GET", "/" + id, ana)).status, 404);
});
test("sin clave, apagado, sin permiso o con algo que no es un WAV, no sale nada", async () => {
  const x = music(), s = wav(); let e = env({ STUDIO_MUSICAI_API_KEY: "" }); assert.equal((await go(e, x, "GET", "", ana)).body.ready, false); assert.equal((await go(e, x, "POST", "", ana, s)).body.error, "sin_motor");
  e = env(); assert.equal((await go(e, x, "POST", "", null, s)).status, 401); assert.equal((await go(e, x, "POST", "", leo, s)).body.error, "sin_plan"); assert.equal((await go(e, x, "POST", "", ana, new Uint8Array(5000).fill(8))).body.error, "archivo"); assert.equal((await go(e, x, "POST", "", ana, s, TOPS.size + 1)).body.error, "muy_larga"); assert.equal((await go(e, x, "POST", "", ana, wav(2))).body.error, "muy_corta");
  await turn(e.DB, "separar", false, "Jefe", clock); assert.equal((await go(e, x, "POST", "", ana, s)).body.error, "apagada"); assert.equal(x.log.length, 0);
});
test("cupo de canciones y tope de dinero, también con varios pedidos a la vez", async () => {
  const e = env(), x = music(), all = await Promise.all(Array.from({ length: 14 }, () => go(e, x, "POST", "", ana, wav()))); assert.equal(all.filter((r) => r.status === 200).length, 10); assert.ok(all.filter((r) => r.status !== 200).every((r) => r.body.error === "sin_canciones")); assert.deepEqual((await go(e, x, "GET", "", ana)).body.songs, { used: 10, limit: 10 });
  await save(e.DB, "tope", 400000, "Jefe", clock); assert.equal((await go(e, x, "POST", "", jefe, wav(60))).body.error, "tope_estudio");
});
test("si falla no le cuesta a la persona; si pudo cobrarse, cuenta en el gasto", async () => {
  const cost = Math.ceil(6 / 60 * 5 * MICRO_PER_MINUTE); for (const [fail, error, c] of [[{ "GET /upload": 401 }, "sin_motor", 0], [{ "PUT https://nube/sube": 500 }, "motor", 0], [{ "POST /job": 422 }, "flujo", 0], [{ "POST /job": 402 }, "saldo", 0], [{ "POST /job": "corte" }, "red", cost]]) { const e = env(), x = music({ fail }); assert.equal((await go(e, x, "POST", "", ana, wav())).body.error, error); assert.deepEqual(spent(e), [["fallo", c, 6]]); assert.equal((await go(e, x, "GET", "", ana)).body.songs.used, 0); }
  const e = env(), x = music({ status: "FAILED" }), { id } = (await go(e, x, "POST", "", ana, wav())).body; assert.equal((await go(e, x, "GET", "/" + id, ana)).body.state, "mal"); assert.equal((await go(e, x, "GET", "", ana)).body.songs.used, 0);
});
test("el estudio sabe con qué motor se separa, y la prueba de la clave no cuesta", async () => {
  const see = async (e) => { await schema(e.DB); return (await handleAI(new Request("https://x/api/ai"), e, ana)).body.separar; }; assert.equal(await see(env()), "nube"); assert.equal(await see(env({ STUDIO_MUSICAI_API_KEY: "" })), "equipo"); const x = music(); await probeSplit(env(), x.fetch); assert.deepEqual(x.log, ["GET /application"]); await assert.rejects(probeSplit(env(), music({ fail: { "GET /application": 401 } }).fetch));
  assert.deepEqual(["vocals", "Drums", "accompaniments", "keys", "other"].map(roleOf), ["voz", "bateria", "musica", "piano", "otros"]);
});
