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
// No puede quedar a medias: todos los renglones de la base se borran en un solo paso (db.batch: o todo o nada), junto con la sesión y la cuenta,
// y en ese mismo paso queda anotado qué archivos sobran (closed_files). Un corte antes deja la cuenta intacta; uno después deja solo archivos sin dueño,
// que nadie puede abrir y que borra tidy, ahí mismo o en la limpieza de cada hora (scheduled en src/index.js).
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
    "CREATE TABLE IF NOT EXISTS closed_accounts (user_id TEXT PRIMARY KEY, mail TEXT NOT NULL, contact TEXT, state TEXT NOT NULL, at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS closed_files (key TEXT PRIMARY KEY, user_id TEXT NOT NULL)"]) await db.prepare(q).run();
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
/** Anota los archivos de una persona como sobrantes. Va antes de borrar sus renglones, en el mismo paso. */
const noteFiles = (db, id, has) => FILES.filter(([t, , , also]) => has.has(t) && (!also || has.has(also))).flatMap(([t, cols, whose]) => cols.map((c) => db.prepare(`INSERT OR IGNORE INTO closed_files (key, user_id) SELECT ${c}, ?1 FROM ${t} WHERE ${whose} AND ${c} <> ''`).bind(id)));
const LATE = ["tracks", "compositions", "cloud_pieces", "cloud_things"], LATE_FOR = 3600e3; // lo que otro equipo, con la sesión todavía abierta, pudo alcanzar a subir
function rows(db, id, email, has, sold) {
  const l = [], run = (table, q, ...a) => { if (has.has(table)) l.push(db.prepare(q).bind(...a)); };
  if (has.has("stage_songs")) run("stage_marks", "DELETE FROM stage_marks WHERE song_id IN (SELECT id FROM stage_songs WHERE user_id = ?)", id);
  if (has.has("releases")) run("release_versions", "DELETE FROM release_versions WHERE release_id IN (SELECT id FROM releases WHERE user_id = ?)", id);
  for (const t of [...LATE, "cloud_swept", "stage_songs", "releases", "separar_jobs"]) run(t, `DELETE FROM ${t} WHERE user_id = ?`, id);
  run("ai_access", "DELETE FROM ai_access WHERE email = ?", email);
  run("ai_usage", "UPDATE ai_usage SET user_id = ? WHERE user_id = ?", NOBODY, id);
  run("motor_jobs", "UPDATE motor_jobs SET user_id = ?, task = NULL, sample_url = NULL, full_key = NULL, full_url = CASE WHEN full_url IS NULL THEN NULL ELSE '' END WHERE user_id = ?", NOBODY, id);
  run("store_sends", "DELETE FROM store_sends WHERE user_id = ? AND (link NOT LIKE '%:real' OR state = 'mal')", id);
  // Con ventas, el nombre se queda para poder anotarle un pago, pero con otra llave: su página del Escenario deja de existir.
  if (sold) run("stage_people", "UPDATE stage_people SET id = ?, about = NULL, channel = NULL, feed = NULL, look = NULL WHERE user_id = ?", code(), id);
  else for (const t of ["stage_people", "store_deals"]) run(t, `DELETE FROM ${t} WHERE user_id = ?`, id);
  return l;
}
/** Borra los archivos que sobran de las cuentas cerradas. Se puede cortar y repetir sin daño: un archivo sale de la lista solo cuando ya no está. */
export async function tidy(env, now) {
  const db = env.DB; await schema(db); const { results: open } = await db.prepare("SELECT user_id AS id, at FROM closed_accounts WHERE state = 'borrando' ORDER BY at LIMIT 20").all(); if (!open.length) return; const has = await tablesOf(db);
  for (const { id } of open) await db.batch([...noteFiles(db, id, has), ...LATE.filter((t) => has.has(t)).map((t) => db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(id))]);
  // Un máster que venía en camino cuando se cerró la cuenta.
  if (has.has("motor_jobs")) await db.batch([db.prepare("INSERT OR IGNORE INTO closed_files (key, user_id) SELECT full_key, ?1 FROM motor_jobs WHERE user_id = ?1 AND full_key <> ''").bind(NOBODY), db.prepare("UPDATE motor_jobs SET full_key = NULL WHERE user_id = ?").bind(NOBODY)]);
  for (let i = 0; i < 200; i++) {
    const { results } = await db.prepare("SELECT key FROM closed_files LIMIT 500").all(); if (!results.length) break; const keys = results.map((r) => r.key);
    await env.MEDIA.delete(keys); await db.prepare("DELETE FROM closed_files WHERE key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(keys)).run(); if (keys.length < 500) break;
  }
  await db.prepare("UPDATE closed_accounts SET state = 'hecha' WHERE at < ? AND user_id IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM closed_files f WHERE f.user_id = closed_accounts.user_id)").bind(now - LATE_FOR, JSON.stringify(open.map((o) => o.id))).run();
}

/** A quién se le puede deber algo todavía aunque ya no tenga cuenta: { user_id: { name, email } }. Lo usa src/ganancias.js. */
export async function gone(db) {
  await schema(db); const { results } = await db.prepare("SELECT user_id AS id, contact FROM closed_accounts WHERE contact IS NOT NULL").all(); return Object.fromEntries(results.map((r) => [r.id, JSON.parse(r.contact)]));
}

/** Cierra la cuenta en un solo paso: o todo o nada. */
async function close(env, user, has, sold, now) {
  const db = env.DB, id = user.id, email = user.email.toLowerCase(), one = (q, ...a) => db.prepare(q).bind(...a);
  await db.batch([
    one("INSERT INTO closed_accounts (user_id, mail, contact, state, at) VALUES (?1, ?2, ?3, 'borrando', ?4) ON CONFLICT(user_id) DO NOTHING", id, await seal(env, "cerrada|" + email), sold ? JSON.stringify({ name: line(user.name, 60), email }) : null, now),
    ...noteFiles(db, id, has), ...rows(db, id, email, has, sold),
    one("DELETE FROM verification WHERE identifier = ?1 OR substr(identifier, -length(?2)) = ?2", email, "-otp-" + email),
    one("DELETE FROM session WHERE userId = ?", id), one("DELETE FROM account WHERE userId = ?", id), one('DELETE FROM "user" WHERE id = ?', id)
  ]);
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
  // La cuenta ya no existe. Lo que sigue no cambia la respuesta: si falla, lo termina la limpieza de cada hora.
  try { await tidy(env, now); } catch (e) { console.error("Cuenta", e?.name); }
  try { if ((await mailState(env, now)).on && user.emailVerified) await post(env, user.email, "cerrada", "", { fetch: deps.fetch, now }); } catch (_) {}
  return ok({ ok: true });
}
