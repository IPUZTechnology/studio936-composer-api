// Studio 936 — Mi nube: los karaokes, los audios y el trabajo del Estudio, guardados con la cuenta.
//
//   GET    /api/nube                     -> cuánto espacio hay y la lista de lo guardado (sin el contenido)
//   POST   /api/nube/pide  { cosas: [[kind, id]] }   -> el contenido de esas cosas
//   POST   /api/nube/faltan { piezas: [sha] }        -> cuáles de esas piezas no han llegado
//   PUT    /api/nube/pieza/:sha          -> un pedazo de archivo, hasta 8 MB. Su nombre es su huella (SHA-256)
//   GET    /api/nube/pieza/:sha          -> ese pedazo
//   PUT    /api/nube/cosa/:kind/:id  { base, title, data, files }  -> guarda una cosa
//   DELETE /api/nube/cosa/:kind/:id?base=            -> a la papelera, 30 días
//   POST   /api/nube/cosa/:kind/:id/vuelve           -> la saca de la papelera
//   DELETE /api/nube/papelera[/:kind/:id]            -> borra para siempre
//
// Por qué nada se pisa: cada cosa lleva un número (rev) que sube con cada cambio. Quien guarda dice sobre cuál trabajó (base). Si
// mientras tanto otro equipo la cambió, no se guarda y se avisa («cambio»): el estudio junta las dos o deja las dos.
// Por qué no se corta a la mitad: un archivo va en pedazos que se llaman por su huella. Lo que ya llegó no se vuelve a subir, y una
// cosa solo se guarda cuando todos sus pedazos están. El mismo archivo usado en dos partes se guarda (y se cuenta) una sola vez.
// Todo es privado: cada cuenta ve solo lo suyo, y nunca se comparte un archivo entre cuentas aunque sea igual.

import { accessOf } from "./cuentas.js";
import { code, line } from "./escenario.js";
import { sweepTracks } from "./grabaciones.js";

const MB = 1024 * 1024, GB = 1024 * MB, DAY = 864e5;
/** El espacio de cada plan y el de todo el estudio. Lo decide el dueño: cambiar aquí. all: con R2 a US$0,0185 por GB, nunca pasa de unos 2 dólares al mes. */
export const SPACE = { gratis: 1 * GB, musico: 10 * GB, pro: 50 * GB, equipo: 50 * GB, all: 100 * GB };
export const TOPS = { piece: 8 * MB, pieces: 512, data: 1.5e6, things: 5000, ask: 60, answer: 6e6 };
export const KINDS = ["karaoke", "audio", "estudio", "canal", "album", "portada", "youtube", "radio", "pedal", "sinte", "loop", "sonido", "caja", "looper"];
const KEEP = 30 * DAY, LOOSE = 2 * DAY; // la papelera, y un pedazo que llegó y nadie terminó de usar
const ID = /^[A-Za-z0-9_.:-]{1,160}$/, HEX = /^[a-f0-9]{64}$/, NAME = /^[A-Za-z0-9_.:-]{1,160}$/;
const no = (status, error, more) => ({ status, body: { error, ...more } }), ok = (body) => ({ status: 200, body });
const parse = (t, d) => { try { return JSON.parse(t) ?? d; } catch (_) { return d; } };

const ready = new WeakSet();
async function schema(db) {
  if (ready.has(db)) return;
  for (const q of [
    "CREATE TABLE IF NOT EXISTS cloud_pieces (user_id TEXT NOT NULL, sha TEXT NOT NULL, size INTEGER NOT NULL, key TEXT NOT NULL, touched_at INTEGER NOT NULL, PRIMARY KEY (user_id, sha))",
    `CREATE TABLE IF NOT EXISTS cloud_things (user_id TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, title TEXT NOT NULL, data TEXT NOT NULL,
      files TEXT NOT NULL, pieces TEXT NOT NULL, size INTEGER NOT NULL, updated_at INTEGER NOT NULL, gone_at INTEGER, PRIMARY KEY (user_id, kind, id))`,
    "CREATE TABLE IF NOT EXISTS cloud_swept (user_id TEXT PRIMARY KEY, at INTEGER NOT NULL)"
  ]) await db.prepare(q).run();
  ready.add(db);
}
async function body(request, top) { const t = await request.text(); if (t.length > top) throw "muy_grande"; const b = parse(t, null); if (!b || typeof b !== "object") throw "pedido"; return b; }

/** El espacio de esta cuenta, según lo que tenga en Cuentas y planes. */
export async function spaceOf(env, user) {
  const a = await accessOf(env, user), plan = a.plan?.id || a.plan; // plan: cuando se publiquen los planes pagados
  return a.owner || a.group === "equipo" ? { plan: "equipo", top: SPACE.equipo } : Object.hasOwn(SPACE, plan || "") && plan !== "all" ? { plan, top: SPACE[plan] } : { plan: "gratis", top: SPACE.gratis };
}
// Lo que pesan las grabaciones de los canales (/api/tracks). Cuentan en el espacio, pero nunca se dejan de recibir.
const tracksOf = async (db, id, gone) => { try { return (await db.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM tracks WHERE user_id = ?" + (gone ? " AND gone_at IS NOT NULL" : "")).bind(id).first()).n; } catch (_) { return 0; } };
// Las grabaciones de antes no tenían anotado su peso: se averigua de a pocas.
async function weigh(env, id) {
  let l = []; try { l = (await env.DB.prepare("SELECT id, r2_key FROM tracks WHERE user_id = ? AND size IS NULL LIMIT 40").bind(id).all()).results; } catch (_) { return; }
  for (const t of l) { const h = await env.MEDIA.head(t.r2_key).catch(() => undefined); if (h !== undefined) await env.DB.prepare("UPDATE tracks SET size = ? WHERE id = ?").bind(h ? h.size : 0, t.id).run(); }
}

// Los pedazos que alguna cosa usa, también las de la papelera.
const USED = "SELECT p.value FROM cloud_things t, json_each(t.pieces) p WHERE t.user_id = ?1";
/** Borra lo vencido: la papelera de hace más de 30 días y los pedazos sueltos. */
async function sweep(env, id, now) {
  const db = env.DB; await db.prepare("DELETE FROM cloud_things WHERE user_id = ? AND gone_at IS NOT NULL AND gone_at < ?").bind(id, now - KEEP).run();
  for (let i = 0; i < 10; i++) {
    const { results } = await db.prepare(`DELETE FROM cloud_pieces WHERE user_id = ?1 AND sha IN (SELECT sha FROM cloud_pieces WHERE user_id = ?1 AND touched_at < ?2 AND sha NOT IN (${USED}) LIMIT 200) RETURNING key`).bind(id, now - LOOSE).all();
    if (results.length) await env.MEDIA.delete(results.map((r) => r.key)); if (results.length < 200) break;
  }
}

export async function handleCloud(request, env, user, deps = {}) {
  try { return await route(request, env, user, deps.now ? deps.now() : Date.now()); } catch (e) { if (typeof e === "string") return no(e === "muy_grande" ? 413 : 400, e); throw e; }
}
async function route(request, env, user, now) {
  if (!user) return no(401, "sin_sesion"); const db = env.DB, url = new URL(request.url), [what, a, b, c] = url.pathname.split("/").slice(3).map((x) => { try { return decodeURIComponent(x); } catch (_) { return "%"; } }), way = request.method, me = user.id; await schema(db);

  if (!what) {
    if (way !== "GET") return no(405, "metodo");
    const last = await db.prepare("SELECT at FROM cloud_swept WHERE user_id = ?").bind(me).first();
    if (!last || last.at < now - DAY / 4) { await db.prepare("INSERT INTO cloud_swept (user_id, at) VALUES (?1, ?2) ON CONFLICT(user_id) DO UPDATE SET at = ?2").bind(me, now).run(); await weigh(env, me); await sweep(env, me, now); await sweepTracks(env, me, now).catch((e) => console.warn("Papelera de grabaciones", e && e.name)); }
    const { results } = await db.prepare("SELECT kind, id, rev, title, size, updated_at AS at, gone_at AS gone FROM cloud_things WHERE user_id = ? ORDER BY updated_at DESC").bind(me).all();
    return ok({ things: results, space: await spaceNow(env, user), days: KEEP / DAY });
  }
  if (what === "pide" && way === "POST") {
    const l = (await body(request, 1e5)).cosas; if (!Array.isArray(l) || l.length > TOPS.ask || l.some((x) => !Array.isArray(x) || !KINDS.includes(x[0]) || !ID.test(x[1]))) return no(400, "pedido");
    const out = []; let n = 0; for (const [kind, id] of l) { const r = await db.prepare("SELECT kind, id, rev, title, data, files, gone_at AS gone FROM cloud_things WHERE user_id = ? AND kind = ? AND id = ?").bind(me, kind, id).first(); if (!r) continue; n += r.data.length + r.files.length; if (out.length && n > TOPS.answer) break; out.push({ ...r, data: parse(r.data, {}), files: parse(r.files, []) }); }
    return ok({ things: out });
  }
  if (what === "faltan" && way === "POST") {
    const l = (await body(request, 1e5)).piezas; if (!Array.isArray(l) || l.length > TOPS.pieces || l.some((x) => !HEX.test(x))) return no(400, "pedido"); const all = JSON.stringify(l);
    await db.prepare("UPDATE cloud_pieces SET touched_at = ?3 WHERE user_id = ?1 AND sha IN (SELECT value FROM json_each(?2))").bind(me, all, now).run(); // se van a usar: que la limpieza no las toque
    return ok({ faltan: (await missing(db, me, all)) });
  }
  if (what === "pieza") {
    if (!HEX.test(a || "") || b) return no(404, "no_esta"); const had = await db.prepare("SELECT key, size FROM cloud_pieces WHERE user_id = ? AND sha = ?").bind(me, a).first();
    if (way === "GET") { const o = had && await env.MEDIA.get(had.key); return o ? { status: 200, stream: o.body, headers: { "Content-Type": "application/octet-stream", "Content-Length": String(had.size), "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" } } : no(404, "no_esta"); }
    if (way !== "PUT") return no(405, "metodo");
    if (had) { await db.prepare("UPDATE cloud_pieces SET touched_at = ? WHERE user_id = ? AND sha = ?").bind(now, me, a).run(); return ok({ ok: true }); }
    const size = Number(request.headers.get("content-length")) || 0; if (!size || !request.body) return no(400, "archivo"); if (size > TOPS.piece) return no(413, "muy_grande");
    const s = await spaceNow(env, user); if (s.used + size > s.top) return no(409, "sin_espacio", { space: s }); if (await everyone(db) + size > SPACE.all) return no(409, "lleno");
    const key = `nube/${me}/${a}-${code()}`; try { await env.MEDIA.put(key, request.body, { sha256: a, httpMetadata: { contentType: "application/octet-stream" } }); } catch (_) { await env.MEDIA.delete(key); return no(400, "huella"); } // R2 rechaza el pedazo si no llegó completo y sin cambios
    // El cupo se vuelve a mirar al anotarlo: dos equipos subiendo a la vez no se lo saltan.
    const r = await db.prepare("INSERT OR IGNORE INTO cloud_pieces (user_id, sha, size, key, touched_at) SELECT ?1, ?2, ?3, ?4, ?5 WHERE (SELECT COALESCE(SUM(size), 0) FROM cloud_pieces WHERE user_id = ?1) + ?3 <= ?6").bind(me, a, size, key, now, s.top - s.takes - s.bin).run();
    if (r.meta.changes) return ok({ ok: true }); await env.MEDIA.delete(key); return await db.prepare("SELECT 1 AS si FROM cloud_pieces WHERE user_id = ? AND sha = ?").bind(me, a).first() ? ok({ ok: true }) : no(409, "sin_espacio", { space: await spaceNow(env, user) });
  }
  if (what === "papelera" && way === "DELETE") {
    if (a && (!KINDS.includes(a) || !ID.test(b || ""))) return no(400, "pedido"); const gone = a ? await db.prepare("DELETE FROM cloud_things WHERE user_id = ? AND gone_at IS NOT NULL AND kind = ? AND id = ? RETURNING pieces").bind(me, a, b).all() : await db.prepare("DELETE FROM cloud_things WHERE user_id = ? AND gone_at IS NOT NULL RETURNING pieces").bind(me).all();
    // Sus pedazos salen ya, si nadie más los usa: así el espacio se libera de una vez.
    for (const t of gone.results) { const { results } = await db.prepare(`DELETE FROM cloud_pieces WHERE user_id = ?1 AND sha IN (SELECT value FROM json_each(?2)) AND sha NOT IN (${USED}) RETURNING key`).bind(me, t.pieces).all(); if (results.length) await env.MEDIA.delete(results.map((r) => r.key)); }
    return ok({ space: await spaceNow(env, user) });
  }
  if (what !== "cosa" || !KINDS.includes(a) || !ID.test(b || "")) return no(404, "no_esta");
  const now1 = () => db.prepare("SELECT rev, gone_at AS gone FROM cloud_things WHERE user_id = ? AND kind = ? AND id = ?").bind(me, a, b).first(), changed = async () => { const t = await now1(); return t ? no(409, "cambio", t) : no(404, "no_esta"); };
  if (c === "vuelve" && way === "POST") { const r = await db.prepare("UPDATE cloud_things SET gone_at = NULL, rev = rev + 1, updated_at = ? WHERE user_id = ? AND kind = ? AND id = ? AND gone_at IS NOT NULL").bind(now, me, a, b).run(); return r.meta.changes ? ok(await now1()) : changed(); }
  if (c) return no(404, "no_esta");
  if (way === "DELETE") { const r = await db.prepare("UPDATE cloud_things SET gone_at = ?1, rev = rev + 1 WHERE user_id = ?2 AND kind = ?3 AND id = ?4 AND rev = ?5 AND gone_at IS NULL").bind(now, me, a, b, Number(url.searchParams.get("base")) || 0).run(); return r.meta.changes ? ok(await now1()) : changed(); }
  if (way !== "PUT") return no(405, "metodo");

  const d = await body(request, TOPS.data), base = Number(d.base) || 0, files = cleanFiles(d.files), data = JSON.stringify(d.data ?? null), pieces = JSON.stringify([...new Set(files.flatMap((f) => f.parts))]); if (!Number.isInteger(base) || base < 0 || !d.data || typeof d.data !== "object") return no(400, "pedido");
  // Todo en un solo paso: entra solo si están todos sus pedazos y si nadie la cambió. Así la limpieza no puede colarse en la mitad.
  const whole = "NOT EXISTS (SELECT 1 FROM json_each(?7) j WHERE j.value NOT IN (SELECT sha FROM cloud_pieces WHERE user_id = ?1))", size = "(SELECT COALESCE(SUM(size), 0) FROM cloud_pieces WHERE user_id = ?1 AND sha IN (SELECT value FROM json_each(?7)))", v = [me, a, b, line(d.title, 160), data, JSON.stringify(files), pieces, now, base];
  const r = base ? await db.prepare(`UPDATE cloud_things SET rev = rev + 1, title = ?4, data = ?5, files = ?6, pieces = ?7, size = ${size}, updated_at = ?8, gone_at = NULL WHERE user_id = ?1 AND kind = ?2 AND id = ?3 AND rev = ?9 AND ${whole}`).bind(...v).run()
    : await db.prepare(`INSERT OR IGNORE INTO cloud_things (user_id, kind, id, rev, title, data, files, pieces, size, updated_at) SELECT ?1, ?2, ?3, 1, ?4, ?5, ?6, ?7, ${size}, ?8 WHERE ${whole} AND (SELECT COUNT(*) FROM cloud_things WHERE user_id = ?1) < ?9`).bind(...v.slice(0, 8), TOPS.things).run();
  if (r.meta.changes) return ok({ rev: base + 1 });
  const left = await missing(db, me, pieces); if (left.length) return no(409, "faltan", { faltan: left }); const t = await now1(); return t ? no(409, "cambio", t) : no(base ? 404 : 409, base ? "no_esta" : "muchas");
}
const missing = async (db, me, all) => (await db.prepare("SELECT DISTINCT j.value AS sha FROM json_each(?2) j WHERE j.value NOT IN (SELECT sha FROM cloud_pieces WHERE user_id = ?1)").bind(me, all).all()).results.map((r) => r.sha);
const everyone = async (db) => (await db.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM cloud_pieces").first()).n;
/** files: [{ n: nombre, type, size, parts: [sha…] }] */
function cleanFiles(l) {
  if (!Array.isArray(l) || l.length > 200) throw "pedido"; const seen = new Set(); let n = 0;
  return l.map((f) => { const name = f?.n; if (typeof name !== "string" || !NAME.test(name) || seen.has(name) || !Array.isArray(f.parts) || !f.parts.every((x) => typeof x === "string" && HEX.test(x)) || !Number.isInteger(f.size) || f.size < 0) throw "pedido"; seen.add(name); n += f.parts.length; if (n > TOPS.pieces * 4) throw "muy_grande"; return { n: name, type: line(f.type, 80), size: f.size, parts: f.parts }; });
}
/** Lo que se usa y lo que hay. by: por clase; un archivo usado en dos partes se cuenta una vez. */
async function spaceNow(env, user) {
  const db = env.DB, { plan, top } = await spaceOf(env, user), takes = await tracksOf(db, user.id);
  const { results } = await db.prepare(`SELECT kind, SUM(size) AS n FROM (SELECT p.size AS size, COALESCE(MIN(u.kind), '~suelto') AS kind FROM cloud_pieces p LEFT JOIN (SELECT j.value AS sha, CASE WHEN t.gone_at IS NULL THEN t.kind ELSE '~papelera' END AS kind FROM cloud_things t, json_each(t.pieces) j WHERE t.user_id = ?1) u ON u.sha = p.sha WHERE p.user_id = ?1 GROUP BY p.sha) GROUP BY kind`).bind(user.id).all();
  const by = Object.fromEntries(results.map((r) => [r.kind.replace("~", ""), r.n])); const bin = await tracksOf(db, user.id, true); if (bin) by.papelera = (by.papelera || 0) + bin; return { plan, top, takes: takes - bin, bin, by, used: takes + results.reduce((s, r) => s + r.n, 0) };
}
