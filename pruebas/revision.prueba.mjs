import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { handleReview, wavInfo, TOPS } from "../src/revision.js";
import { handleStage } from "../src/escenario.js";
import { base, almacen } from "./ayuda-escenario.mjs";

const ana = { id: "u1", name: "Ana", email: "ana@ejemplo.com" }, leo = { id: "u2", name: "Leo", email: "leo@ejemplo.com" }, jefe = { id: "u3", name: "Jefe", email: "jefe@ejemplo.com" };
const env = () => ({ DB: base(), MEDIA: almacen(), STUDIO_OWNERS: "jefe@ejemplo.com" });
const wav = (n = 600, { rate = 44100, bits = 24, chans = 2 } = {}) => { const b = Buffer.alloc(44 + n, 7); b.write("RIFF", 0); b.writeUInt32LE(36 + n, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(chans, 22); b.writeUInt32LE(rate, 24); b.writeUInt16LE(bits, 34); b.write("data", 36); b.writeUInt32LE(n, 40); return new Uint8Array(b); };
const jpg = (n = 500) => { const b = new Uint8Array(n).fill(7); b.set([0xff, 0xd8, 0xff]); return b; }, sha = (b) => createHash("sha256").update(b).digest("hex");
let clock = Date.UTC(2026, 11, 31, 12);
const to = (h, root) => (e, way, path, user, data, size) => { const raw = data instanceof Uint8Array; return h(new Request("https://x/api/" + root + path, { method: way, headers: raw ? { "content-length": String(size ?? data.length) } : {}, ...(data !== undefined ? { body: raw ? data : JSON.stringify(data) } : {}) }), e, user, { now: () => (clock += 1000) }); };
const go = to(handleReview, "revision"), stage = to(handleStage, "escenario");
const says = { parts: "no", ai: "no", explicit: false, kids: false, minor: false }, data = (x = {}) => ({ title: "Faro de sal", lyricist: "Ana", composer: "Ana", players: "Ana, Leo", lyrics: "Se fue la tarde", art: { escena: "mar", colores: "oceano", semilla: 3 }, dur: 222, wave: [10, 90], mine: true, says, ...x });
const yes = (x = {}) => ({ state: "aprobada", audience: "todos", answers: [0, 0, 0, 0], message: "", notes: [], ...x });
const master = (e, id, user = ana, b = wav()) => go(e, "PUT", `/${id}/master?huella=${sha(b)}`, user, b);
const full = async (e, x, user = ana) => { const r = await go(e, "POST", "", user, data(x)); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal((await master(e, r.body.id, user)).status, 200); assert.equal((await go(e, "PUT", `/${r.body.id}/portada`, user, jpg())).status, 200); return r.body.id; };
const sent = async (e, x, user) => { const id = await full(e, x, user), r = await go(e, "POST", `/${id}/enviar`, user || ana, {}); assert.equal(r.status, 200, JSON.stringify(r.body)); return id; };
const mine = async (e, user = ana) => (await go(e, "GET", "", user)).body.releases, decide = (e, id, n, b, kind = "lanzamiento", user = jefe) => go(e, "PUT", `/cola/${kind}/${id}`, user, { n, ...b });

test("de enviar a aprobar, y el artista recibe solo lo suyo", async () => {
  const e = env(), id = await sent(e), q = (await go(e, "GET", "/cola", jefe)).body; assert.equal(q.waiting, 1); assert.deepEqual([q.items[0].title, q.items[0].by, q.items[0].fresh, q.items[0].again], ["Faro de sal", "Ana", true, false]);
  const it = (await go(e, "GET", "/cola/lanzamiento/" + id, jefe)).body.item; assert.equal(it.sha, sha(wav())); assert.deepEqual(it.master, { bits: 24, rate: 44100 }); assert.equal(it.artist.approved, 0); assert.equal((await go(e, "GET", `/${id}/master`, jefe)).stream.length, 644);
  assert.equal((await decide(e, id, 1, yes({ state: "recomendada", answers: [0, 1, 0, 0], message: "Baja el piano", notes: [{ t: 109, text: "Aquí" }, { t: 5, text: "Y aquí" }, { t: 7, text: " " }] }))).status, 200);
  const [m] = await mine(e); assert.equal(m.state, "recomendada"); assert.deepEqual(m.answer.notes.map((n) => n.t), [5, 109]); const t = JSON.stringify(m); for (const k of ["answers", "Jefe", "reviewer", "ejemplo.com", "audio_key", '"u1"']) assert.ok(!t.includes(k), k);
  const r = (await go(e, "GET", "/cola?ver=respondidas", jefe)).body; assert.deepEqual([r.waiting, r.items[0].state], [0, "recomendada"]); assert.equal((await go(e, "GET", "/cola/lanzamiento/" + id, jefe)).body.item.review.reviewer, "Jefe");
});
test("nadie más la ve ni la responde", async () => {
  const e = env(), id = await sent(e); assert.equal((await go(e, "GET", "", null)).status, 401); for (const p of ["/master", "/portada"]) assert.equal((await go(e, "GET", "/" + id + p, leo)).status, 404); assert.equal((await go(e, "PUT", "/" + id, leo, data())).status, 404); assert.equal((await go(e, "DELETE", "/" + id, leo)).status, 404);
  for (const u of [ana, leo]) { assert.equal((await go(e, "GET", "/cola", u)).status, 403); assert.equal((await go(e, "GET", "/cola/lanzamiento/" + id, u)).status, 403); assert.equal((await decide(e, id, 1, yes(), "lanzamiento", u)).status, 403); } assert.equal((await mine(e, leo)).length, 0);
  assert.equal((await go(e, "DELETE", "/" + id, jefe)).status, 403); assert.equal((await go(e, "PUT", "/" + id, jefe, data())).status, 403);
});
test("un borrador es solo de su dueño: ni el equipo lo ve", async () => { const e = env(), id = await full(e); assert.equal((await go(e, "GET", `/${id}/master`, jefe)).status, 404); assert.equal((await go(e, "GET", "/cola/lanzamiento/" + id, jefe)).status, 404); assert.equal((await go(e, "GET", "/cola", jefe)).body.waiting, 0); assert.equal((await decide(e, id, 1, yes())).status, 404); });
test("no se envía incompleta", async () => {
  const e = env(), a = (await go(e, "POST", "", ana, data())).body.id, send = async (id) => (await go(e, "POST", `/${id}/enviar`, ana, {})).body.error; assert.equal(await send(a), "falta_master"); await master(e, a); assert.equal(await send(a), "falta_portada"); const id = await full(e);
  for (const [x, why] of [[{ lyricist: "" }, "falta_letra"], [{ composer: "" }, "falta_autores"], [{ lyrics: "" }, "falta_texto"], [{ mine: false }, "permiso"], [{ says: { ...says, kids: null } }, "falta_decir"], [{ says: { ...says, explicit: undefined } }, "falta_decir"], [{ says: { ...says, parts: "permiso" } }, "falta_partes"], [{ says: { ...says, ai: "parte" } }, "falta_ia"], [{ says: { ...says, minor: true } }, "falta_adulto"]]) { assert.equal((await go(e, "PUT", "/" + id, ana, data(x))).status, 200); assert.equal(await send(id), why); }
  assert.equal((await go(e, "POST", "", ana, data({ title: " " }))).body.error, "titulo"); await go(e, "PUT", "/" + id, ana, data({ instrumental: true, lyricist: "", lyrics: "" })); assert.equal(await send(id), undefined);
});
test("el máster llega completo, y es un WAV que sirve", async () => {
  const e = env(), id = (await go(e, "POST", "", ana, data())).body.id, w = wav(); assert.equal((await go(e, "PUT", `/${id}/master?huella=${"0".repeat(64)}`, ana, w)).body.error, "huella"); assert.equal((await go(e, "PUT", `/${id}/master`, ana, w)).body.error, "huella");
  for (const b of [jpg(900), wav(600, { chans: 1 }), wav(600, { bits: 32 }), wav(600, { rate: 22050 })]) assert.equal((await master(e, id, ana, b)).body.error, "wav"); assert.equal((await go(e, "PUT", `/${id}/master?huella=${sha(w)}`, ana, w, TOPS.master + 1)).status, 413); assert.equal((await go(e, "PUT", `/${id}/portada`, ana, wav())).body.error, "imagen"); assert.equal(e.MEDIA.m.size, 0);
  assert.equal((await master(e, id)).status, 200); assert.equal((await master(e, id, ana, wav(900))).status, 200); assert.equal(e.MEDIA.m.size, 1); assert.equal(wavInfo(new Uint8Array(50)), null);
});
test("mientras se revisa no cambia; se puede retirar", async () => {
  const e = env(), id = await sent(e); assert.equal((await go(e, "PUT", "/" + id, ana, data({ title: "Otra" }))).status, 409); assert.equal((await master(e, id)).status, 409); assert.equal((await go(e, "PUT", `/${id}/portada`, ana, jpg())).status, 409);
  await go(e, "POST", `/${id}/retirar`, ana, {}); assert.equal((await decide(e, id, 1, yes())).status, 404); assert.equal((await go(e, "PUT", "/" + id, ana, data({ title: "Otra" }))).body.n, 1); await go(e, "POST", `/${id}/enviar`, ana, {}); assert.equal((await go(e, "GET", "/cola", jefe)).body.items[0].title, "Otra");
});
test("cambiar una respondida abre otra versión y se revisa de nuevo", async () => {
  const e = env(), id = await sent(e); await decide(e, id, 1, yes({ state: "arreglar", answers: [0, 0, 0, 2], message: "Mira el segundo verso" })); assert.equal((await master(e, id)).status, 409); assert.equal((await go(e, "PUT", "/" + id, ana, data({ lyrics: "Otra letra" }))).body.n, 2);
  let [m] = await mine(e); assert.deepEqual([m.state, m.n, m.before.message, !!m.master], ["borrador", 2, "Mira el segundo verso", true]); assert.equal((await master(e, id, ana, wav(1200))).status, 200); assert.equal(e.MEDIA.m.size, 2); await go(e, "POST", `/${id}/enviar`, ana, {});
  const it = (await go(e, "GET", "/cola/lanzamiento/" + id, jefe)).body.item; assert.deepEqual([it.n, it.past[0].n, it.past[0].state], [2, 1, "arreglar"]); assert.equal((await go(e, "GET", "/cola", jefe)).body.items[0].again, true); assert.equal((await decide(e, id, 1, yes())).status, 409); assert.equal((await decide(e, id, 2, yes())).status, 200); assert.equal((await decide(e, id, 2, yes({ state: "no", message: "x" }))).status, 409);
  assert.equal(e.DB.raw.prepare("SELECT audio_sha AS s FROM release_versions WHERE n = 1").get().s, sha(wav())); assert.equal((await go(e, "DELETE", "/" + id, ana)).status, 200); assert.equal(e.MEDIA.m.size, 0); assert.equal((await mine(e)).length, 0);
});
test("para responder hace falta el criterio, para quién es y un mensaje", async () => { const e = env(), id = await sent(e); for (const [x, why] of [[{ state: "borrador" }, "falta_clase"], [{ audience: "" }, "falta_quien"], [{ answers: [0, 0, 0] }, "falta_criterio"], [{ answers: [0, 0, 0, 5] }, "falta_criterio"], [{ state: "no" }, "falta_mensaje"]]) assert.equal((await decide(e, id, 1, yes(x))).body.error, why); assert.equal((await mine(e))[0].state, "revision"); });
test("en el Escenario, «Todos» espera la revisión; el enlace sigue libre", async () => {
  const e = { ...env(), STAGE_OPEN: "si" }, song = (x = {}) => ({ title: "Calle", see: "letra", who: "todos", mine: true, art: { escena: "ciudad", colores: "neon", semilla: 5 }, words: [{ p: [["Hola", 1, 2]] }], dur: 60, ...x }), mp3 = new Uint8Array(1000).fill(9); mp3.set([0xff, 0xfb, 0x90, 0]);
  const up = async (x) => { const id = (await stage(e, "POST", "", ana, song(x))).body.id; await stage(e, "PUT", `/${id}/audio`, ana, mp3); return id; }, id = await up(), link = await up({ who: "link" }), p = (await stage(e, "GET", "/mio", ana)).body.person.id, out = async () => [(await stage(e, "GET", "", null)).body.songs.length, (await stage(e, "GET", "/artista/" + p, null)).body.songs.length], n = async () => (await go(e, "GET", "/cola", jefe)).body.items[0]?.n;
  assert.deepEqual(await out(), [0, 0]); for (const x of [id, link]) assert.equal((await stage(e, "GET", "/" + x, null)).status, 200); assert.equal((await go(e, "GET", "/cola", jefe)).body.waiting, 1); assert.equal((await go(e, "GET", "/cola/escenario/" + link, jefe)).status, 404); assert.equal((await go(e, "GET", "/cola/escenario/" + id, jefe)).body.item.words.length, 1);
  assert.equal((await decide(e, id, 5, yes(), "escenario")).status, 409); assert.equal((await decide(e, id, await n(), yes(), "escenario")).status, 200); assert.deepEqual(await out(), [1, 1]);
  await stage(e, "PUT", "/" + id, ana, song({ words: undefined, who: "link" })); await stage(e, "PUT", "/" + id, ana, song({ words: undefined })); await stage(e, "PUT", `/${id}/audio`, ana, mp3); assert.deepEqual(await out(), [1, 1]); // nada de lo revisado cambió
  await stage(e, "PUT", "/" + id, ana, song({ title: "Otro nombre", words: undefined })); assert.deepEqual(await out(), [0, 0]); assert.equal((await decide(e, id, await n(), yes({ state: "no", message: "Con respeto: no es nuestra línea" }), "escenario")).status, 200);
  const s = (await stage(e, "GET", "/mio", ana)).body.songs.find((x) => x.id === id); assert.deepEqual([s.rev, s.answer.message], [4, "Con respeto: no es nuestra línea"]); assert.ok(!("rev" in (await stage(e, "GET", "/" + id, null)).body.song)); mp3[900] = 1; await stage(e, "PUT", `/${id}/audio`, ana, mp3); assert.equal((await go(e, "GET", "/cola", jefe)).body.items[0].again, true);
});
test("hay topes", async () => { const e = env(); await go(e, "GET", "", ana); for (let i = 0; i < TOPS.releases; i++) await go(e, "POST", "", ana, data()); assert.equal((await go(e, "POST", "", ana, data())).body.error, "muchas"); const id = (await go(e, "POST", "", leo, data())).body.id; await master(e, id, leo); e.DB.raw.exec(`UPDATE release_versions SET audio_size = ${TOPS.person} WHERE release_id = '${id}'`); assert.equal((await go(e, "PUT", `/${id}/portada`, leo, jpg())).body.error, "sin_espacio"); });
