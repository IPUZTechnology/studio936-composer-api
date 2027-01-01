// La constancia de lo aceptado y borrar una cuenta completa, con Better Auth de verdad y todas las tablas del estudio.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { baseCuentas, almacen } from "./ayuda-escenario.mjs";
import { handleAuth } from "../src/puerta.js";
import { handleMine, tidy } from "../src/cuenta.js";
import { handleCloud } from "../src/nube.js";
import { handleStage } from "../src/escenario.js";
import { handleReview } from "../src/revision.js";
import { handleEarnings } from "../src/ganancias.js";
import { schema as useTable } from "../src/ai.js";
import { masters } from "../src/motor.js";
import worker from "../src/index.js";

console.error = console.warn = () => {};
const ORIGIN = "https://ipuztechnology.github.io", CLAVE = "clave-segura-1", H = "a".repeat(64), yes = (version = 1, huella = H) => ({ adulto: true, textos: ["terminos", "privacidad"].map((id) => ({ id, version, huella })) }); let ip = 1;
async function house() {
  const env = { DB: baseCuentas(), MEDIA: almacen(), BETTER_AUTH_SECRET: "un-secreto-inventado-para-las-pruebas-936", BETTER_AUTH_URL: "https://api.ejemplo", STUDIO_OWNERS: "jefe@ejemplo.com" }, raw = env.DB.raw;
  await worker.fetch(new Request("https://api.ejemplo/api/health"), env, {});
  const enter = async (email) => { const r = await handleAuth(new Request("https://api.ejemplo/api/auth/sign-up/email", { method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json", "cf-connecting-ip": "10.9.0." + ip++ }, body: JSON.stringify({ name: email.split("@")[0], email, password: CLAVE }) }), env, { waitUntil() {} }), d = await r.json(); return { ...d.user, cookie: r.headers.get("set-cookie").split(";")[0] }; };
  const call = async (u, way, path, body, origin = ORIGIN) => { const r = await worker.fetch(new Request("https://api.ejemplo" + path, { method: way, headers: { Origin: origin, "Content-Type": "application/json", ...(u ? { Cookie: u.cookie } : {}) }, ...(body === undefined ? {} : { body: body instanceof Uint8Array ? body : JSON.stringify(body) }) }), env, { waitUntil() {} }); return { status: r.status, d: await r.json() }; };
  const n = (t, where = "1", ...a) => raw.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE ${where}`).get(...a).n; return { env, raw, enter, call, n };
}
const song = { title: "Faro", see: "portada", who: "enlace", mine: true };
/** Un poco de todo lo que una persona puede guardar. */
async function fill(h, u) {
  const { env, raw, call } = h, piece = new TextEncoder().encode("pedazo de " + u.email), sha = createHash("sha256").update(piece).digest("hex"), ask = (path, way, body) => new Request("https://api.ejemplo" + path, { method: way, body: JSON.stringify(body) });
  assert.equal((await call(u, "POST", "/api/compositions", { id: "c-" + u.id, title: "Faro" })).status, 200); assert.equal((await call(u, "POST", "/api/tracks?compositionId=c&section=s", piece)).status, 200);
  assert.equal((await handleCloud(new Request("https://x/api/nube/pieza/" + sha, { method: "PUT", headers: { "content-length": String(piece.length) }, body: piece }), env, u)).status, 200); assert.equal((await handleCloud(ask("/api/nube/cosa/audio/a1", "PUT", { base: 0, title: "x", data: {}, files: [{ n: "0", type: "a", size: piece.length, parts: [sha] }] }), env, u)).status, 200); await handleCloud(new Request("https://x/api/nube"), env, u);
  const s = await handleStage(ask("/api/escenario", "POST", song), env, u); assert.equal(s.status, 200, JSON.stringify(s.body)); raw.prepare("UPDATE stage_songs SET audio_key = ?, cover_key = ? WHERE id = ?").run("esc-a" + u.id, "esc-p" + u.id, s.body.id); raw.prepare("INSERT INTO stage_marks VALUES (?, 'aplauso', 'd', 'i', NULL, 1)").run(s.body.id);
  const r = await handleReview(ask("/api/revision", "POST", { title: "Faro" }), env, u); assert.equal(r.status, 200); raw.prepare("UPDATE release_versions SET audio_key = ?, cover_key = ? WHERE release_id = ?").run("rev-a" + u.id, "rev-p" + u.id, r.body.id);
  await useTable(env.DB); raw.prepare("INSERT INTO ai_usage VALUES (?, ?, 'caliope', 'listo', 'x', 'y', 1, 1, 2, 500, ?)").run(crypto.randomUUID(), u.id, Date.now()); await masters(env.DB, 0); raw.prepare("INSERT INTO motor_jobs (id, user_id, full_url, full_key, full_at, created_at) VALUES (?, ?, 'https://x', ?, 5, 1)").run(crypto.randomUUID(), u.id, "mot" + u.id);
  await handleEarnings(new Request("https://x/api/ganancias/mias"), env, u); await call(u, "GET", "/api/separar"); raw.exec("CREATE TABLE IF NOT EXISTS separar_jobs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, print TEXT, seconds INTEGER NOT NULL, job TEXT, state TEXT, channels TEXT, created_at INTEGER NOT NULL)"); raw.prepare("INSERT INTO separar_jobs VALUES (?, ?, NULL, 9, NULL, 'lista', NULL, 1)").run(crypto.randomUUID(), u.id);
  await call(u, "GET", "/api/ai"); raw.prepare("INSERT OR REPLACE INTO ai_access VALUES (?, 'cliente', 1, 1, 0, 5, 5, 'Jefe', 1)").run(u.email);
  for (const k of ["esc-a", "esc-p", "rev-a", "rev-p", "mot"]) await env.MEDIA.put(k + u.id, piece); return r.body.id;
}

test("guarda qué aceptó, cuándo y qué versión, y no lo cambia", async () => {
  const h = await house(), ana = await h.enter("ana@ejemplo.com"), leo = await h.enter("leo@ejemplo.com"); assert.deepEqual((await h.call(ana, "GET", "/api/cuenta")).d, { yes: { terminos: null, privacidad: null } });
  const r = await h.call(ana, "POST", "/api/cuenta/acepto", yes()); assert.equal(r.status, 200); const y = (await h.call(ana, "GET", "/api/cuenta")).d.yes; assert.deepEqual(y.terminos, { version: 1, at: r.d.at }); assert.equal((await h.call(leo, "GET", "/api/cuenta")).d.yes.terminos, null);
  await new Promise((s) => setTimeout(s, 3)); await h.call(ana, "POST", "/api/cuenta/acepto", yes()); assert.equal((await h.call(ana, "GET", "/api/cuenta")).d.yes.terminos.at, r.d.at, "vale la primera fecha");
  await h.call(ana, "POST", "/api/cuenta/acepto", yes(2, "b".repeat(64))); assert.equal((await h.call(ana, "GET", "/api/cuenta")).d.yes.privacidad.version, 2); assert.equal(h.n("legal_yes", "user_id = ?", ana.id), 4, "lo de antes queda");
  for (const b of [{ ...yes(), adulto: false }, { adulto: true, textos: [] }, { adulto: true, textos: [{ id: "otro", version: 1, huella: H }] }, yes(0), yes(1, "x"), yes("1")]) assert.equal((await h.call(ana, "POST", "/api/cuenta/acepto", b)).status, 400);
  assert.equal((await h.call(null, "GET", "/api/cuenta")).status, 401); assert.equal((await h.call(ana, "POST", "/api/cuenta/acepto", yes(), "https://otra.com")).status, 403);
});
test("borra todo lo de esa persona y nada de las demás", async () => {
  const h = await house(), ana = await h.enter("ana@ejemplo.com"), mariana = await h.enter("mariana@ejemplo.com"); await fill(h, ana); await fill(h, mariana); for (const u of [ana, mariana]) await h.call(u, "POST", "/api/cuenta/acepto", yes()); const files = h.env.MEDIA.m.size;
  h.raw.exec("INSERT INTO verification VALUES ('1', 'forget-password-otp-ana@ejemplo.com', 'x', 1, 1, 1), ('2', 'forget-password-otp-mariana@ejemplo.com', 'x', 1, 1, 1)");
  h.raw.exec("INSERT INTO plan_pays (ref, account, payer, plan, months, state, amount, receipt, paid_at, from_at) VALUES ('p1', 'ana@ejemplo.com', 'ana@ejemplo.com', 'pro', 1, 'activo', '10', 'r', " + Date.now() + ", " + Date.now() + ")");
  const v = (await h.call(ana, "GET", "/api/cuenta/borrar")).d; assert.equal(v.stop, ""); assert.equal(v.plan.id, "pro");
  assert.equal((await h.call(ana, "POST", "/api/cuenta/borrar", {})).status, 400); assert.deepEqual([(await h.call(ana, "POST", "/api/cuenta/borrar", { clave: "otra-cosa-9" })).d.error, h.n('"user"')], ["clave", 2]); assert.equal(h.env.MEDIA.m.size, files, "con la clave mala no se toca nada");
  assert.equal((await h.call(ana, "POST", "/api/cuenta/borrar", { clave: CLAVE }, "https://otra.com")).status, 403); assert.deepEqual((await h.call(ana, "POST", "/api/cuenta/borrar", { clave: CLAVE })).d, { ok: true });
  // Se busca en todas las tablas y en todas las columnas: ni su id ni su correo, salvo lo que se dice que queda.
  const left = {}; for (const { name } of h.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) for (const r of h.raw.prepare(`SELECT * FROM "${name}"`).all()) if (Object.values(r).some((x) => String(x).includes(ana.id) || String(x).split(/[^\w@.]/).some((w) => w === "ana@ejemplo.com"))) left[name] = (left[name] || 0) + 1;
  assert.deepEqual(left, { closed_accounts: 1, legal_yes: 2, plan_pays: 1 }); assert.equal(h.env.MEDIA.m.size, files / 2); assert.ok(![...h.env.MEDIA.m.keys()].some((k) => k.includes(ana.id)));
  const c = h.raw.prepare("SELECT * FROM closed_accounts").get(); assert.equal(h.n("closed_files"), 0); assert.equal(c.state, "borrando", "una hora más, por si otro equipo venía subiendo"); await tidy(h.env, Date.now() + 3601e3); assert.equal(h.n("closed_accounts", "state = 'hecha'"), 1); assert.equal(c.contact, null); assert.equal((await h.call(ana, "GET", "/api/me")).status, 401);
  assert.equal(h.raw.prepare("SELECT SUM(cost_micro) AS n FROM ai_usage").get().n, 1000, "el gasto sigue contando"); assert.equal(await masters(h.env.DB, 0), 2);
  assert.equal((await h.call(mariana, "GET", "/api/compositions")).d.compositions.length, 1); for (const t of ["tracks", "cloud_things", "cloud_pieces", "stage_songs", "stage_marks", "stage_people", "releases", "release_versions", "ai_access", "verification", "separar_jobs", "session"]) assert.equal(h.n(t), 1, t);
  const otra = await h.enter("ana@ejemplo.com"); assert.notEqual(otra.id, ana.id); assert.equal((await h.call(otra, "GET", "/api/compositions")).d.compositions.length, 0, "puede volver, y empieza de cero"); assert.equal((await h.call(otra, "GET", "/api/cuenta")).d.yes.terminos, null);
});
test("no deja borrar a un dueño, ni con canciones en las tiendas, ni con dinero por cobrar", async () => {
  const h = await house(), jefe = await h.enter("jefe@ejemplo.com"), ana = await h.enter("ana@ejemplo.com"), rel = await fill(h, ana), why = async (u) => (await h.call(u, "GET", "/api/cuenta/borrar")).d.stop, go = (u) => h.call(u, "POST", "/api/cuenta/borrar", { clave: CLAVE });
  assert.equal(await why(jefe), "dueno"); assert.equal((await go(jefe)).status, 409); h.raw.prepare("INSERT INTO store_deals VALUES (?, ?, 1500, 1)").run(rel, ana.id);
  h.raw.prepare("INSERT INTO store_sends (id, link, release_id, n, user_id, state, data, created_at, updated_at) VALUES ('e1', 'toolost:real', ?, 1, ?, 'publicada', '{\"title\":\"Faro\"}', 1, 1), ('e2', 'toolost:prueba', ?, 1, ?, 'publicada', '{}', 1, 1)").run(rel, ana.id, rel, ana.id); const person = h.raw.prepare("SELECT id FROM stage_people WHERE user_id = ?").get(ana.id).id;
  assert.equal(await why(ana), "en_tiendas"); assert.equal((await go(ana)).d.error, "en_tiendas"); h.raw.exec("UPDATE store_sends SET state = 'retirada' WHERE id = 'e1'");
  h.raw.prepare("INSERT INTO earn_reports VALUES ('r1', 'enero', 'x', 0, 'Jefe', 1)").run(); h.raw.prepare("INSERT INTO earn_rows VALUES ('r1', ?, ?, 'Faro', 'Spotify', '2027-01', 9, 100, 85)").run(rel, ana.id);
  assert.deepEqual([await why(ana), (await h.call(ana, "GET", "/api/cuenta/borrar")).d.due], ["por_cobrar", 85]); assert.equal((await go(ana)).status, 409); assert.equal(h.n("compositions"), 1, "nada se tocó"); h.raw.prepare("INSERT INTO earn_payouts VALUES ('p', ?, 85, '', 'Jefe', 2)").run(ana.id);
  assert.equal((await go(ana)).status, 200); assert.equal(h.n("store_sends"), 1); assert.equal(h.n("store_deals"), 1); assert.deepEqual(JSON.parse(h.raw.prepare("SELECT contact FROM closed_accounts").get().contact), { name: "ana", email: "ana@ejemplo.com" });
  // Una tienda paga meses después: todavía se sabe de quién es y cómo pagarle, y su página ya no abre.
  h.raw.prepare("INSERT INTO earn_reports VALUES ('r2', 'mayo', 'y', 0, 'Jefe', 1)").run(); h.raw.prepare("INSERT INTO earn_rows VALUES ('r2', ?, ?, 'Faro', 'Spotify', '2027-05', 9, 100, 85)").run(rel, ana.id); const p = (await h.call(jefe, "GET", "/api/ganancias")).d.people[0]; assert.deepEqual([p.closed, p.due], ["ana@ejemplo.com", 85]);
  assert.equal((await h.call(null, "GET", "/api/escenario/artista/" + person)).status, 404); assert.equal((await h.call(jefe, "POST", "/api/ganancias/pago", { id: p.id, micro: 85 })).status, 200);
});
test("un corte no la deja a medias: o queda intacta, o queda borrada", async () => {
  const h = await house(), ana = await h.enter("ana@ejemplo.com"), go = () => h.call(ana, "POST", "/api/cuenta/borrar", { clave: CLAVE }); await fill(h, ana); const files = h.env.MEDIA.m.size, T = ["tracks", "compositions", "cloud_things", "stage_songs", "stage_marks", "releases", "release_versions", "ai_access", "session"];
  // Falla el último renglón de la base: no se tocó nada, ni un archivo, y la persona sigue adentro.
  h.raw.exec(`CREATE TRIGGER corte BEFORE DELETE ON "user" BEGIN SELECT RAISE(ABORT, 'corte'); END`); assert.equal((await go()).status, 500); for (const t of T) assert.equal(h.n(t), 1, t); assert.equal(h.env.MEDIA.m.size, files); assert.equal(h.n("closed_accounts"), 0); assert.equal(h.n("closed_files"), 0); assert.equal((await h.call(ana, "GET", "/api/me")).status, 200); h.raw.exec("DROP TRIGGER corte");
  // Falla el almacén: la cuenta ya se borró completa, y los archivos los borra la limpieza de cada hora.
  const del = h.env.MEDIA.delete; h.env.MEDIA.delete = async () => { throw new Error("red"); }; assert.equal((await go()).status, 200); h.env.MEDIA.delete = del; for (const t of T) assert.equal(h.n(t), 0, t); assert.equal(h.env.MEDIA.m.size, files); assert.equal(h.n("closed_files"), files); assert.equal((await h.call(ana, "GET", "/api/me")).status, 401);
  await worker.scheduled({}, h.env); assert.equal(h.env.MEDIA.m.size, 0); assert.equal(h.n("closed_files"), 0);
});
test("lo que otro equipo alcanzó a subir mientras se cerraba también se borra", async () => {
  const h = await house(), ana = await h.enter("ana@ejemplo.com"), leo = await h.enter("leo@ejemplo.com"); await fill(h, ana); await fill(h, leo); assert.equal((await h.call(ana, "POST", "/api/cuenta/borrar", { clave: CLAVE })).status, 200); const files = h.env.MEDIA.m.size;
  await h.env.MEDIA.put("tarde", new Uint8Array(3)); h.raw.prepare("INSERT INTO tracks (id, user_id, composition_id, section, instrument, r2_key, created_at) VALUES ('tarde', ?, 'c', 's', 'voz', 'tarde', 1)").run(ana.id); await h.env.MEDIA.put("master", new Uint8Array(3)); h.raw.prepare("UPDATE motor_jobs SET full_key = 'master' WHERE user_id = 'cerrada'").run();
  await worker.scheduled({}, h.env); assert.equal(h.env.MEDIA.m.size, files, "y lo de Leo sigue"); assert.equal(h.n("tracks"), 1);
});
test("adivinar la contraseña tiene tope", async () => {
  const h = await house(), ana = await h.enter("ana@ejemplo.com"); for (let i = 0; i < 10; i++) assert.equal((await h.call(ana, "POST", "/api/cuenta/borrar", { clave: "mala-mala" + i })).status, 403); const r = await h.call(ana, "POST", "/api/cuenta/borrar", { clave: CLAVE }); assert.equal(r.status, 429); assert.ok(r.d.wait > 0); assert.equal(h.n('"user"'), 1);
});
test("avisa al correo confirmado", async () => {
  const h = await house(), ana = await h.enter("ana@ejemplo.com"), box = []; Object.assign(h.env, { STUDIO_RESEND_API_KEY: "x", STUDIO_MAIL_FROM: "a@ejemplo.com" });
  const r = await handleMine(new Request("https://x/api/cuenta/borrar", { method: "POST", body: JSON.stringify({ clave: "x" }) }), h.env, { ...ana, emailVerified: true }, { check: async () => true, fetch: async (u, i) => { box.push(JSON.parse(i.body)); return new Response("{}"); } }); assert.equal(r.status, 200); assert.deepEqual(box[0].to, ["ana@ejemplo.com"]); assert.match(box[0].subject, /se borró/);
});
// Una tabla nueva con datos de una persona tiene que decidir qué pasa al borrar la cuenta.
test("ninguna tabla con datos de personas queda por fuera", () => {
  const dir = new URL("../src/", import.meta.url), all = readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => readFileSync(new URL(f, dir), "utf8")).join("\n"), mine = readFileSync(new URL("cuenta.js", dir), "utf8"), KEPT = ["earn_rows", "earn_payouts"];
  const found = [...all.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([^`"]*)/g)].filter((m) => /\buser_id\b/.test(m[2])).map((m) => m[1]); assert.ok(found.length > 12); for (const t of found) assert.ok(KEPT.includes(t) || mine.includes(t), t + ": decidir en src/cuenta.js qué pasa al borrar la cuenta");
});
