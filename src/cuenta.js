// Studio 936 — Mi cuenta: la constancia de que la persona aceptó los textos legales, y borrar su cuenta completa.
//
//   GET  /api/cuenta         -> { yes: { terminos, privacidad } }: lo último que aceptó de cada texto, { version, at } o null
//   POST /api/cuenta/acepto  { textos: [{ id, version, huella }], adulto: true } -> lo guarda con la fecha del servidor
//   GET  /api/cuenta/borrar  -> { stop, due, plan }: si se puede borrar ya y qué se pierde
//   POST /api/cuenta/borrar  { clave } -> la borra para siempre. Pide otra vez la contraseña
//
// La constancia (legal_yes) no se cambia ni se borra: cada aceptación es un renglón. huella: el SHA-256 del texto tal como se mostró;
// los textos están en el repositorio del estudio (legal/src/), y con ella se sabe cuál fue.
//
// Qué impide borrar: ser dueño del estudio (se quita antes de STUDIO_OWNERS), una canción en las tiendas (primero se retira) y dinero por cobrar.
// Qué queda, y por qué: los pagos de planes y las ganancias (contabilidad); la constancia y un renglón en closed_accounts con la huella del correo,
// no el correo. Solo si alguna canción estuvo en las tiendas quedan también el nombre y el correo: las tiendas pagan con meses de atraso.
// El gasto de IA queda sin dueño, porque suma en el tope del mes.
//
// Si se corta a la mitad no queda a medias: la sesión y la cuenta se borran de últimas, así que la persona entra y lo pide otra vez.
import { createAuth } from "./auth.js";
import { isOwner } from "./cuentas.js";
import { brake, mailState, post, seal } from "./correo.js";
import { code, line } from "./escenario.js";
import { activePlan } from "./planes.js";

const TEXTS = ["terminos", "privacidad"], HEX = /^[a-f0-9]{64}$/, TRIES = ["borrar-cuenta", 10, 15], NOBODY = "cerrada";
const ok = (body) => ({ status: 200, body }), no = (status, error, more) => ({ status, body: { error, ...more } });
const ready = new WeakSet();
async function schema(db) {
  if (ready.has(db)) return;
  for (const q of ["CREATE TABLE IF NOT EXISTS legal_yes (user_id TEXT NOT NULL, what TEXT NOT NULL, version INTEGER NOT NULL, print TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, what, version, print))",
    // state: borrando o hecha. contact: nombre y correo, solo si las tiendas le pueden deber algo todavía.
    "CREATE TABLE IF NOT EXISTS closed_accounts (user_id TEXT PRIMARY KEY, mail TEXT NOT NULL, contact TEXT, state TEXT NOT NULL, at INTEGER NOT NULL)"]) await db.prepare(q).run();
  ready.add(db);
}
// Las tablas que ya existen: cada parte del estudio crea las suyas la primera vez que se usa.
const tablesOf = async (db) => new Set((await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).results.map((r) => r.name));
const REAL = "FROM store_sends WHERE user_id = ?1 AND link LIKE '%:real' AND state <> 'mal'";

/** Lo que impide borrar la cuenta y lo que hay que saber antes. */
async function look(env, user, has, now) {
  const db = env.DB, n = async (q) => (await db.prepare(q).bind(user.id).first())?.n || 0;
  const sold = has.has("store_sends") ? await n("SELECT COUNT(*) AS n " + REAL) : 0, out = has.has("store_sends") ? await n("SELECT COUNT(*) AS n " + REAL + " AND state <> 'retirada'") : 0;
  const due = has.has("earn_rows") ? await n("SELECT (SELECT COALESCE(SUM(e.net), 0) FROM earn_rows e JOIN earn_reports r ON r.id = e.report_id WHERE e.user_id = ?1) - (SELECT COALESCE(SUM(micro), 0) FROM earn_payouts WHERE user_id = ?1) AS n") : 0;
  const plan = await activePlan(env, user.email.toLowerCase(), now);
  return { stop: isOwner(env, user) ? "dueno" : out ? "en_tiendas" : due > 0 ? "por_cobrar" : "", due: Math.max(0, due), plan: plan ? { id: plan.id, until: plan.until } : null, sold };
}

// Dónde hay archivos de una persona: la tabla, sus llaves en R2 y de quién es cada renglón.
const MINE = "user_id = ?1", OF_MINE = "release_id IN (SELECT id FROM releases WHERE user_id = ?1)";
const FILES = [["tracks", ["r2_key"], MINE], ["cloud_pieces", ["key"], MINE], ["stage_songs", ["audio_key", "cover_key"], MINE], ["release_versions", ["audio_key", "cover_key"], OF_MINE, "releases"], ["motor_jobs", ["full_key"], MINE]];
async function wipeFiles(env, id, has) {
  for (const [table, cols, whose, also] of FILES) {
    if (!has.has(table) || (also && !has.has(also))) continue;
    for (const c of cols) for (let last = ""; ;) { // de a 500, para que una cuenta grande no llene la memoria
      const { results } = await env.DB.prepare(`SELECT DISTINCT ${c} AS k FROM ${table} WHERE ${whose} AND ${c} > ?2 ORDER BY ${c} LIMIT 500`).bind(id, last).all();
      if (results.length) { await env.MEDIA.delete(results.map((r) => r.k)); last = results.at(-1).k; } if (results.length < 500) break;
    }
  }
}
async function wipeRows(env, id, email, has, sold) {
  const run = (table, q, ...a) => (has.has(table) ? env.DB.prepare(q).bind(...a).run() : null);
  if (has.has("stage_songs")) await run("stage_marks", "DELETE FROM stage_marks WHERE song_id IN (SELECT id FROM stage_songs WHERE user_id = ?)", id);
  if (has.has("releases")) await run("release_versions", "DELETE FROM release_versions WHERE release_id IN (SELECT id FROM releases WHERE user_id = ?)", id);
  for (const t of ["tracks", "compositions", "cloud_pieces", "cloud_things", "cloud_swept", "stage_songs", "releases", "separar_jobs"]) await run(t, `DELETE FROM ${t} WHERE user_id = ?`, id);
  await run("ai_access", "DELETE FROM ai_access WHERE email = ?", email);
  await run("ai_usage", "UPDATE ai_usage SET user_id = ? WHERE user_id = ?", NOBODY, id);
  await run("motor_jobs", "UPDATE motor_jobs SET user_id = ?, task = NULL, sample_url = NULL, full_key = NULL, full_url = CASE WHEN full_url IS NULL THEN NULL ELSE '' END WHERE user_id = ?", NOBODY, id);
  await run("store_sends", "DELETE FROM store_sends WHERE user_id = ? AND (link NOT LIKE '%:real' OR state = 'mal')", id);
  // Con ventas, el nombre se queda para poder anotarle un pago, pero con otra llave: su página del Escenario deja de existir.
  if (sold) await run("stage_people", "UPDATE stage_people SET id = ?, about = NULL, channel = NULL, feed = NULL, look = NULL WHERE user_id = ?", code(), id);
  else for (const t of ["stage_people", "store_deals"]) await run(t, `DELETE FROM ${t} WHERE user_id = ?`, id);
}
const done = (db, id) => db.prepare("UPDATE closed_accounts SET state = 'hecha' WHERE user_id = ?").bind(id).run();
// Lo que otro equipo alcanzó a subir mientras se borraba, o un cierre que se cortó justo al final.
async function finish(env, now) {
  const { results } = await env.DB.prepare(`SELECT user_id AS id FROM closed_accounts WHERE state = 'borrando' AND at < ? AND NOT EXISTS (SELECT 1 FROM "user" u WHERE u.id = closed_accounts.user_id) LIMIT 3`).bind(now).all(), has = results.length && await tablesOf(env.DB);
  for (const r of results) { await wipeFiles(env, r.id, has); for (const t of ["tracks", "compositions", "cloud_pieces", "cloud_things"]) if (has.has(t)) await env.DB.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(r.id).run(); await done(env.DB, r.id); }
}

/** A quién se le puede deber algo todavía aunque ya no tenga cuenta: { user_id: { name, email } }. Lo usa src/ganancias.js. */
export async function gone(db) {
  await schema(db); const { results } = await db.prepare("SELECT user_id AS id, contact FROM closed_accounts WHERE contact IS NOT NULL").all(); return Object.fromEntries(results.map((r) => [r.id, JSON.parse(r.contact)]));
}

/** Borra todo lo de una persona. Se puede repetir sin daño. */
async function close(env, user, has, sold, now) {
  const db = env.DB, id = user.id, email = user.email.toLowerCase();
  await db.prepare("INSERT INTO closed_accounts (user_id, mail, contact, state, at) VALUES (?1, ?2, ?3, 'borrando', ?4) ON CONFLICT(user_id) DO UPDATE SET contact = ?3, at = ?4").bind(id, await seal(env, "cerrada|" + email), sold ? JSON.stringify({ name: line(user.name, 60), email }) : null, now).run();
  await wipeFiles(env, id, has); await wipeRows(env, id, email, has, sold);
  await db.prepare("DELETE FROM verification WHERE identifier = ?1 OR substr(identifier, -length(?2)) = ?2").bind(email, "-otp-" + email).run();
  for (const q of ["DELETE FROM session WHERE userId = ?", "DELETE FROM account WHERE userId = ?", 'DELETE FROM "user" WHERE id = ?']) await db.prepare(q).bind(id).run();
}

/** Atiende /api/cuenta. Devuelve { status, body }. */
export async function handleMine(request, env, user, deps = {}) {
  if (!user) return no(401, "sin_sesion"); const db = env.DB, now = deps.now ? deps.now() : Date.now(), url = new URL(request.url), [what] = url.pathname.split("/").slice(3), way = request.method; await schema(db);
  let b = {}; if (way === "POST") { const t = await request.text(); if (t.length > 4000) return no(413, "pedido"); try { b = JSON.parse(t); } catch (_) {} if (!b || typeof b !== "object" || Array.isArray(b)) return no(400, "pedido"); }
  if (!what) {
    if (way !== "GET") return no(405, "metodo"); const yes = { terminos: null, privacidad: null };
    for (const r of (await db.prepare("SELECT what, version, at FROM legal_yes WHERE user_id = ? ORDER BY version, at").bind(user.id).all()).results) yes[r.what] = { version: r.version, at: r.at }; return ok({ yes });
  }
  if (what === "acepto") {
    if (way !== "POST") return no(405, "metodo"); const l = b.textos; if (b.adulto !== true) return no(400, "adulto");
    if (!Array.isArray(l) || !l.length || l.length > TEXTS.length || !l.every((x) => TEXTS.includes(x?.id) && Number.isInteger(x.version) && x.version > 0 && x.version < 1e4 && HEX.test(x.huella))) return no(400, "pedido");
    for (const x of l) await db.prepare("INSERT OR IGNORE INTO legal_yes (user_id, what, version, print, at) VALUES (?, ?, ?, ?, ?)").bind(user.id, x.id, x.version, x.huella, now).run(); return ok({ ok: true, at: now });
  }
  if (what !== "borrar") return no(404, "no_esta");
  const has = await tablesOf(db), s = await look(env, user, has, now); if (way === "GET") return ok({ stop: s.stop, due: s.due, plan: s.plan }); if (way !== "POST") return no(405, "metodo");
  if (s.stop) return no(409, s.stop); if (typeof b.clave !== "string" || !b.clave || b.clave.length > 128) return no(400, "clave");
  const wait = await brake(env, TRIES, user.id, now); if (wait) return no(429, "espera", { wait });
  const good = deps.check || (async (password) => { try { await createAuth(env, url.origin).api.verifyPassword({ body: { password }, headers: request.headers }); return true; } catch (e) { if (e?.body?.code === "INVALID_PASSWORD") return false; throw e; } });
  if (!await good(b.clave)) return no(403, "clave");
  await close(env, user, has, s.sold > 0, now);
  // La cuenta ya no existe. Lo que sigue no cambia la respuesta: si falla, lo termina el próximo cierre.
  try { await finish(env, now + 1); } catch (e) { console.error("Cuenta", e?.name); }
  try { if ((await mailState(env, now)).on && user.emailVerified) await post(env, user.email, "cerrada", "", { fetch: deps.fetch, now }); } catch (_) {}
  return ok({ ok: true });
}
