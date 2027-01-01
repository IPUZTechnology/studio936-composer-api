// Studio 936 — Tiendas de música (Spotify y las demás) por medio de un distribuidor. Lo que es igual con cualquiera; lo propio de cada uno va aparte (src/toolost.js).
//
//   Del dueño (STUDIO_OWNERS):
//   GET  /api/tiendas                     -> los distribuidores, si están conectados, y los envíos
//   POST /api/tiendas/conectar            { servicio } -> { url }: la página donde el dueño autoriza la cuenta del estudio
//   POST /api/tiendas/desconectar         { servicio }
//   GET  /api/tiendas/opciones?servicio=  -> los géneros y los idiomas que acepta
//   POST /api/tiendas/enviar              { servicio, id, n, fecha, genero, idioma, acepto: true } -> manda esa versión. Si se cortó, al repetirlo sigue donde iba
//   GET  /api/tiendas/envio/:id           -> pregunta en qué va
//   Del artista:  GET /api/tiendas/mias   -> sus canciones en las tiendas, con sus códigos (UPC e ISRC), el reparto de hoy y los que ya aceptó
//                 POST /api/tiendas/acepto  { id, corte } -> acepta el reparto de una canción aprobada. Queda fijo para esa canción
//   Retirar una canción (solo lo que salió de verdad). Ningún distribuidor nos deja pedirlo por su API todavía: el dueño lo hace en la página de ellos y lo marca aquí.
//   POST   /api/tiendas/retiro        { envio, motivo } -> lo pide el artista, de lo suyo, o un dueño, que tiene que decir por qué
//   DELETE /api/tiendas/retiro/:envio -> se arrepiente, mientras no esté pedido allá
//   POST   /api/tiendas/retirada      { envio, paso: "pedida" | "fuera" } -> del dueño: ya la pidió allá, o ya no está en ninguna tienda
//   Sin sesión:   GET /api/tiendas/regreso (vuelve el dueño después de autorizar) y GET /api/tiendas/portada/:llave (la recoge el distribuidor)
//
// Solo sale una canción que el equipo aprobó en Revisión, y exactamente esa versión. Una sola cuenta, la del estudio, publica por todos los artistas.
// Las claves viven en Cloudflare. El permiso que da el distribuidor cambia solo cada rato: por eso va en la base, cifrado con la clave secreta.
// Agregar otro distribuidor es hacer otro archivo como src/toolost.js y sumarlo a SERVICES.
import { isOwner } from "./cuentas.js";
import { code, line, body, giveFile } from "./escenario.js";
import { schema as reviewSchema } from "./revision.js";
import { settings } from "./ajustes.js";
import { toFlac, flacSize, wavShape } from "./flac.js";
import { Too } from "./toolost.js";

export const SERVICES = [Too];
const DAY = 864e5, DOOR = 15 * 60e3, BUSY = 10 * 60e3, COVER = 14 * DAY, ID = /^[A-Za-z0-9_-]{16,24}$/;
export const AHEAD = 14; // días: Too Lost recomienda de dos a cuatro semanas antes
const no = (status, error, more) => ({ status, body: { error, ...more } }), ok = (body) => ({ status: 200, body }), parse = (t) => { try { return JSON.parse(t) || {}; } catch (_) { return {}; } };
const hasKeys = (s, env) => s.keys.every((k) => !!env[k]), modeOf = (s, env) => (s.real(env) ? "real" : "prueba");
const b64 = (b) => { let s = ""; for (const x of new Uint8Array(b)) s += String.fromCharCode(x); return btoa(s); }, un64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0)), url64 = (b) => b64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const ready = new WeakSet();
export async function schema(db) {
  if (ready.has(db)) return; await reviewSchema(db);
  for (const q of ["CREATE TABLE IF NOT EXISTS store_links (id TEXT PRIMARY KEY, access TEXT, refresh TEXT, ends INTEGER NOT NULL DEFAULT 0, busy INTEGER NOT NULL DEFAULT 0, state TEXT, verifier TEXT, asked INTEGER NOT NULL DEFAULT 0, by_name TEXT, at INTEGER)",
    "CREATE TABLE IF NOT EXISTS store_sends (id TEXT PRIMARY KEY, link TEXT NOT NULL, release_id TEXT NOT NULL, n INTEGER NOT NULL, user_id TEXT NOT NULL, state TEXT NOT NULL, error TEXT, data TEXT NOT NULL, remote TEXT NOT NULL DEFAULT '{}', cover TEXT, sent_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (link, release_id, n))",
    "CREATE TABLE IF NOT EXISTS store_deals (release_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, cut INTEGER NOT NULL, at INTEGER NOT NULL)", // cut: la parte del estudio que aceptó el artista, en centésimas de punto
    "CREATE TABLE IF NOT EXISTS store_outs (send_id TEXT PRIMARY KEY, state TEXT NOT NULL, owner INTEGER NOT NULL, reason TEXT, asked_by TEXT, asked_at INTEGER NOT NULL, done_by TEXT, done_at INTEGER, out_at INTEGER)" // un retiro. state: espera, pedida (ya se pidió allá) o fuera
  ]) await db.prepare(q).run(); ready.add(db);
}
/** ¿Esta canción ya salió de verdad a las tiendas? Entonces no se puede borrar: primero se retira. */
export const inStores = async (db, id) => { await schema(db); return !!(await db.prepare("SELECT 1 AS si FROM store_sends WHERE release_id = ? AND link LIKE '%:real' AND state NOT IN ('mal', 'retirada') LIMIT 1").bind(id).first()); };
/** Cuántos retiros esperan que un dueño los atienda. */
export const outsWaiting = async (db) => { await schema(db); return (await db.prepare("SELECT COUNT(*) AS n FROM store_outs WHERE state = 'espera'").first()).n; };
// El permiso del distribuidor, cifrado: quien vea la base no lo puede usar.
const lock = async (env, s) => crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", new TextEncoder().encode("tiendas:" + env[s.keys[1]])), "AES-GCM", false, ["encrypt", "decrypt"]);
const hide = async (env, s, t) => { const iv = crypto.getRandomValues(new Uint8Array(12)); return b64(iv) + "." + b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await lock(env, s), new TextEncoder().encode(t))); };
const open = async (env, s, t) => { try { const [iv, d] = t.split("."); return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: un64(iv) }, await lock(env, s), un64(d))); } catch (_) { return ""; } }; // cambió la clave secreta: hay que autorizar otra vez
const keepPass = async (env, s, link, p, now, who) => env.DB.prepare("UPDATE store_links SET access = ?, refresh = ?, ends = ?, busy = 0, state = NULL, verifier = NULL, by_name = COALESCE(?, by_name), at = COALESCE(at, ?) WHERE id = ?").bind(await hide(env, s, p.access), await hide(env, s, p.refresh), now + p.secs * 1000, who, now, link).run();

/** El permiso de ahora. Si está por vencerse se renueva, y solo lo hace un pedido a la vez, porque al renovarlo el anterior deja de servir. */
async function pass(env, s, now, get) {
  const link = s.id + ":" + modeOf(s, env), l = await env.DB.prepare("SELECT * FROM store_links WHERE id = ?").bind(link).first(); if (!l?.access) throw { store: "sin_conectar" };
  if (l.ends > now + 5 * 60e3) { const a = await open(env, s, l.access); if (a) return a; throw { store: "autorizar" }; } const old = await open(env, s, l.refresh); if (!old) throw { store: "autorizar" };
  if (!(await env.DB.prepare("UPDATE store_links SET busy = ? WHERE id = ? AND refresh = ? AND busy < ?").bind(now, link, l.refresh, now - 60e3).run()).meta.changes) throw { store: "ocupado" };
  try { const p = await s.renew(env, get, old); await keepPass(env, s, link, p, now, null); return p.access; } catch (e) { await env.DB.prepare("UPDATE store_links SET busy = 0 WHERE id = ?").bind(link).run(); throw e; }
}

export async function handleStores(request, env, user, deps = {}) {
  try { return await route(request, env, user, deps.now ? deps.now() : Date.now(), deps.fetch || fetch); } catch (e) { if (typeof e === "string") return no(400, e); if (e && e.store) return no(e.store === "sin_conectar" || e.store === "ocupado" ? 409 : 502, e.store, e.why?.length ? { why: e.why } : {}); throw e; }
}
const page = (t, d) => ({ status: 200, stream: `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${t}</title><body style="margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;background:#0b1514;color:#e8f4f2;font:16px system-ui;text-align:center"><h1 style="font-size:24px;margin:0">${t}</h1><p style="margin:0;color:#9fb0ae">${d}</p>`, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" } });
const deals = async (db, where = "", ...a) => Object.fromEntries((await db.prepare("SELECT release_id, cut FROM store_deals " + where).bind(...a).all()).results.map((d) => [d.release_id, d.cut]));
// Cada envío con su retiro, si lo tiene.
const SENDS = "SELECT s.*, o.state AS o_state, o.owner AS o_owner, o.reason AS o_reason, o.asked_by AS o_by, o.asked_at AS o_at, o.done_by AS o_done_by, o.done_at AS o_done, o.out_at AS o_out FROM store_sends s LEFT JOIN store_outs o ON o.send_id = s.id";
const outOf = (x, full) => (x.o_state ? { state: x.o_state, owner: !!x.o_owner, reason: x.o_reason || "", at: x.o_at, done: x.o_done, gone: x.o_out, wait: SERVICES.find((s) => x.link.startsWith(s.id + ":"))?.out?.wait || "", ...(full ? { by: x.o_by || "", doneBy: x.o_done_by || "" } : {}) } : null);
const show = (x, full) => { const d = parse(x.data), r = parse(x.remote); return { id: x.id, release: x.release_id, n: x.n, service: x.link.split(":")[0], real: x.link.endsWith(":real"), title: d.title, artist: d.artist, date: d.date, state: x.state, upc: r.upc || "", isrc: r.isrc || "", at: x.updated_at, out: outOf(x, full), ...(full ? { error: x.error || "", by: x.sent_by || "", genre: d.genre, language: d.language } : {}) }; };

async function route(request, env, user, now, get) {
  const db = env.DB, url = new URL(request.url), [what, arg] = url.pathname.split("/").slice(3), way = request.method, q = url.searchParams, home = env.BETTER_AUTH_URL || url.origin, back = home + "/api/tiendas/regreso"; await schema(db);
  if (what === "portada" && way === "GET") {
    const key = (arg || "").replace(/\.(jpg|png)$/, ""), x = ID.test(key) && await db.prepare("SELECT v.cover_key, v.cover_type, v.cover_size FROM store_sends s JOIN release_versions v ON v.release_id = s.release_id AND v.n = s.n WHERE s.cover = ? AND s.updated_at > ?").bind(key, now - COVER).first(); return x?.cover_key ? giveFile(env, request, x.cover_key, x.cover_type, x.cover_size) : no(404, "no_esta");
  }
  if (what === "regreso" && way === "GET") { // vuelve del distribuidor: aquí no hay sesión, manda la llave de un solo uso que se le dio al dueño
    const sad = page("No quedó conectado", "Vuelve al estudio y pruébalo otra vez desde Conexiones."), st = q.get("state") || "", l = st.length > 20 && await db.prepare("SELECT * FROM store_links WHERE state = ? AND asked > ?").bind(st, now - DOOR).first(); if (!l) return sad;
    if (!(await db.prepare("UPDATE store_links SET state = NULL WHERE id = ? AND state = ?").bind(l.id, st).run()).meta.changes) return sad; const s = SERVICES.find((x) => x.id + ":" + modeOf(x, env) === l.id), c = q.get("code"); if (!s || !c || c.length > 4000) return sad;
    try { await keepPass(env, s, l.id, await s.enter(env, get, { code: c, verifier: l.verifier, back }), now, l.by_name); } catch (e) { if (e?.store) return sad; throw e; } return page(s.name + " quedó conectado", "Ya puedes cerrar esta página y volver al estudio.");
  }
  if (!user) return no(401, "sin_sesion");
  if (what === "mias" && way === "GET") return ok({ sends: (await db.prepare(SENDS + " WHERE s.user_id = ? AND s.link LIKE '%:real' ORDER BY s.created_at DESC LIMIT 200").bind(user.id).all()).results.map((x) => show(x)), corte: (await settings(db)).comision, deals: await deals(db, "WHERE user_id = ?", user.id) });
  if (what === "acepto" && way === "POST") {
    const a = await body(request), cut = (await settings(db)).comision, v = ID.test(a.id || "") && await db.prepare("SELECT v.state FROM releases r JOIN release_versions v ON v.release_id = r.id AND v.n = r.n WHERE r.id = ? AND r.user_id = ?").bind(a.id, user.id).first(); if (!v) return no(404, "no_esta");
    if (!["aprobada", "recomendada"].includes(v.state)) return no(409, "sin_aprobar"); if (cut === null || a.corte !== cut) return no(409, "reparto_cambio"); // solo vale el que tenía a la vista
    await db.prepare("INSERT OR IGNORE INTO store_deals (release_id, user_id, cut, at) VALUES (?, ?, ?, ?)").bind(a.id, user.id, cut, now).run(); return ok({ ok: true });
  }
  if (what === "retiro" && (way === "POST" || way === "DELETE")) {
    const boss = isOwner(env, user), b = way === "POST" ? await body(request) : { envio: arg }, x = ID.test(b.envio || "") && await db.prepare(SENDS + " WHERE s.id = ? AND s.link LIKE '%:real'").bind(b.envio).first(); if (!x || (!boss && x.user_id !== user.id)) return no(404, "no_esta"); const mine = x.user_id === user.id;
    if (way === "DELETE") { // lo que pidió un dueño solo lo quita un dueño
      const r = await db.prepare("DELETE FROM store_outs WHERE send_id = ? AND state = 'espera' AND (owner = 0 OR ? = 1)").bind(x.id, boss ? 1 : 0).run(); return r.meta.changes ? ok({ ok: true }) : no(409, "retiro_pedido");
    }
    const reason = line(b.motivo, 300); if (!mine && !reason) return no(400, "falta_motivo");
    const r = await db.prepare("INSERT OR IGNORE INTO store_outs (send_id, state, owner, reason, asked_by, asked_at) SELECT id, 'espera', ?2, ?3, ?4, ?5 FROM store_sends WHERE id = ?1 AND state IN ('tienda_revisa', 'publicada')").bind(x.id, mine ? 0 : 1, reason, line(user.name, 60), now).run(); return r.meta.changes ? ok({ ok: true }) : no(409, x.o_state ? "retiro_pedido" : "no_retirable");
  }
  if (!isOwner(env, user)) return no(403, "solo_dueno");
  if (what === "retirada" && way === "POST") {
    const b = await body(request), gone = b.paso === "fuera", who = line(user.name, 60) || "Dueño"; if (!gone && b.paso !== "pedida") return no(400, "pedido"); const x = ID.test(b.envio || "") && await db.prepare(SENDS + " WHERE s.id = ? AND s.link LIKE '%:real'").bind(b.envio).first(); if (!x) return no(404, "no_esta"); if (!["tienda_revisa", "publicada", "retirando"].includes(x.state) || (gone && x.state !== "retirando")) return no(409, "no_retirable");
    // Si el artista se arrepintió mientras el dueño ya la retiraba allá, vale lo que pasó: queda como retiro del dueño.
    await db.prepare("INSERT INTO store_outs (send_id, state, owner, asked_by, asked_at, done_by, done_at, out_at) VALUES (?1, ?2, 1, ?3, ?4, ?3, ?4, ?5) ON CONFLICT(send_id) DO UPDATE SET state = ?2, done_by = COALESCE(done_by, ?3), done_at = COALESCE(done_at, ?4), out_at = ?5").bind(x.id, gone ? "fuera" : "pedida", who, now, gone ? now : null).run();
    await db.prepare("UPDATE store_sends SET state = ?, updated_at = ? WHERE id = ?").bind(gone ? "retirada" : "retirando", now, x.id).run(); return ok({ send: show(await db.prepare(SENDS + " WHERE s.id = ?").bind(x.id).first(), true) });
  }
  if (!what && way === "GET") {
    const links = Object.fromEntries((await db.prepare("SELECT * FROM store_links").all()).results.map((l) => [l.id, l])), { results } = await db.prepare(SENDS + " ORDER BY s.created_at DESC LIMIT 200").all();
    const outs = (await db.prepare(SENDS + " WHERE s.link LIKE '%:real' AND (o.state IS NOT NULL OR s.state IN ('retirando', 'retirada')) ORDER BY CASE s.state WHEN 'retirada' THEN 2 WHEN 'retirando' THEN 1 ELSE 0 END, COALESCE(o.asked_at, s.updated_at) DESC LIMIT 200").all()).results;
    return ok({ ahead: AHEAD, corte: (await settings(db)).comision, deals: await deals(db), services: SERVICES.map((s) => { const l = links[s.id + ":" + modeOf(s, env)]; return { id: s.id, name: s.name, out: s.out || null, ready: hasKeys(s, env), real: s.real(env), linked: !!l?.access, by: (l?.access && l.by_name) || "", at: (l?.access && l.at) || null }; }), sends: results.map((x) => show(x, true)), outs: outs.map((x) => show(x, true)) });
  }
  if (what === "envio" && way === "GET") {
    const x = ID.test(arg || "") && await db.prepare(SENDS + " WHERE s.id = ?").bind(arg).first(); if (!x) return no(404, "no_esta"); const s = SERVICES.find((y) => x.link === y.id + ":" + modeOf(y, env)), r = parse(x.remote); if (!s || !hasKeys(s, env) || ["enviando", "mal"].includes(x.state)) return ok({ send: show(x, true) });
    const d = await s.look(env, get, await pass(env, s, now, get), r); const said = d.state || "", back = ["publicada", "tienda_revisa"].includes(said) && (x.o_state === "pedida" || x.o_state === "fuera"); // ya se pidió el retiro y allá todavía no se ve: no se devuelve
    if (said === "retirada" && x.o_state && x.o_state !== "fuera") { await db.prepare("UPDATE store_outs SET state = 'fuera', done_at = COALESCE(done_at, ?1), out_at = ?1 WHERE send_id = ?2").bind(now, x.id).run(); Object.assign(x, { o_state: "fuera", o_done: x.o_done || now, o_out: now }); } else if (said === "retirando" && x.o_state === "espera") { await db.prepare("UPDATE store_outs SET state = 'pedida', done_at = ? WHERE send_id = ?").bind(now, x.id).run(); Object.assign(x, { o_state: "pedida", o_done: now }); }
    if (!back && said) x.state = said; x.remote = JSON.stringify({ ...r, upc: d.upc || r.upc, isrc: d.isrc || r.isrc }); await db.prepare("UPDATE store_sends SET state = ?, remote = ?, updated_at = ? WHERE id = ?").bind(x.state, x.remote, now, x.id).run(); return ok({ send: show({ ...x, updated_at: now }, true), still: back });
  }
  const b = way === "POST" ? await body(request) : {}, s = SERVICES.find((x) => x.id === (way === "POST" ? b.servicio : q.get("servicio"))); if (!["conectar", "desconectar", "opciones", "enviar"].includes(what)) return no(404, "no_esta"); if (!s) return no(400, "servicio"); if (!hasKeys(s, env)) return no(503, "sin_clave"); const link = s.id + ":" + modeOf(s, env);
  if (what === "opciones" && way === "GET") return ok(await s.options(env, get, await pass(env, s, now, get))); if (way !== "POST") return no(405, "metodo");
  if (what === "conectar") {
    const state = code() + code(), verifier = url64(crypto.getRandomValues(new Uint8Array(48))), challenge = url64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    await db.prepare("INSERT INTO store_links (id, state, verifier, asked, by_name) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(id) DO UPDATE SET state = ?2, verifier = ?3, asked = ?4, by_name = ?5").bind(link, state, verifier, now, line(user.name, 60) || "Dueño").run(); return ok({ url: s.door(env, { state, challenge, back }) });
  }
  if (what === "desconectar") { await db.prepare("DELETE FROM store_links WHERE id = ?").bind(link).run(); return ok({ ok: true }); }

  // ── Enviar ──
  const day = /^\d{4}-\d{2}-\d{2}$/.test(b.fecha || "") ? Date.parse(b.fecha + "T00:00:00Z") : NaN, genre = line(b.genero, 60), language = line(b.idioma, 20); if (!ID.test(b.id || "")) return no(400, "pedido");
  if (b.acepto !== true) return no(400, "falta_acepto"); // el dueño confirma que hay permiso para publicar: no se da por hecho
  const v = await db.prepare("SELECT r.user_id, r.n AS now, v.*, p.name AS person FROM releases r JOIN release_versions v ON v.release_id = r.id AND v.n = r.n LEFT JOIN stage_people p ON p.user_id = r.user_id WHERE r.id = ?").bind(b.id).first(); if (!v) return no(404, "no_esta");
  if (v.n !== b.n || !["aprobada", "recomendada"].includes(v.state)) return no(409, "sin_aprobar"); if (!v.audio_key || !v.cover_key) return no(409, "sin_archivos");
  if (s.real(env) && !(await db.prepare("SELECT 1 AS si FROM store_deals WHERE release_id = ?").bind(b.id).first())) return no(409, "sin_reparto"); // de verdad, solo si el artista aceptó cuánto le toca
  const d = parse(v.data), had = await db.prepare("SELECT * FROM store_sends WHERE link = ? AND release_id = ? AND n = ?").bind(link, b.id, v.n).first(); if (had && had.state !== "mal" && !(had.state === "enviando" && had.updated_at < now - BUSY)) return no(409, had.state === "enviando" ? "ocupado" : "ya_enviada");
  if (await db.prepare("SELECT 1 AS si FROM store_sends WHERE link = ? AND release_id = ? AND n <> ? AND state NOT IN ('mal', 'retirada') LIMIT 1").bind(link, b.id, v.n).first()) return no(409, "otra_version"); // primero se retira la que ya está: si no, quedaría dos veces en las tiendas
  if (!(day >= now + (AHEAD - 1) * DAY && day < now + 400 * DAY)) return no(400, "fecha"); if (!genre) return no(400, "genero"); if (!language && !d.instrumental) return no(400, "idioma"); if (!line(v.person, 60)) return no(409, "sin_artista");
  const access = await pass(env, s, now, get), id = had?.id || code(), cover = had?.cover || code(), data = JSON.stringify({ title: d.title, artist: line(v.person, 60), date: b.fecha, genre, language });
  const mine = had ? await db.prepare("UPDATE store_sends SET state = 'enviando', error = NULL, data = ?, sent_by = ?, updated_at = ? WHERE id = ? AND updated_at = ? AND state = ?").bind(data, line(user.name, 60), now, id, had.updated_at, had.state).run()
    : await db.prepare("INSERT OR IGNORE INTO store_sends (id, link, release_id, n, user_id, state, data, cover, sent_by, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 'enviando', ?6, ?7, ?8, ?9, ?9)").bind(id, link, b.id, v.n, v.user_id, data, cover, line(user.name, 60), now).run(); if (!mine.meta.changes) return no(409, "ocupado");
  const at = parse(had?.remote), keep = async (x) => { Object.assign(at, x); await db.prepare("UPDATE store_sends SET remote = ? WHERE id = ?").bind(JSON.stringify(at), id).run(); };
  const flac = async () => {
    const head = await env.MEDIA.get(v.audio_key, { range: { offset: 0, length: 65536 } }), shape = head && wavShape(new Uint8Array(await new Response(head.body).arrayBuffer()), v.audio_size); if (!shape) throw { store: "sin_archivos" };
    const f = await env.MEDIA.get(v.audio_key); if (!f) throw { store: "sin_archivos" }; const out = toFlac(f.body instanceof ReadableStream ? f.body : new Response(f.body).body, shape); return typeof FixedLengthStream === "function" ? out.pipeThrough(new FixedLengthStream(flacSize(shape))) : out;
  };
  const song = { key: id, title: d.title, artist: line(v.person, 60), lyricist: d.lyricist, composer: d.composer, lyrics: d.instrumental ? "" : d.lyrics, instrumental: d.instrumental, explicit: d.says?.explicit === true || parse(v.review).audience === "explicita", ai: d.says?.ai !== "no", date: b.fecha, genre, language, cover: home + "/api/tiendas/portada/" + cover + (v.cover_type === "image/png" ? ".png" : ".jpg"), flac };
  try { await s.send(env, get, access, song, at, keep); } catch (e) {
    await db.prepare("UPDATE store_sends SET state = 'mal', error = ? WHERE id = ?").bind([e?.store || "interno", ...(e?.why || [])].join(" ").slice(0, 400), id).run(); throw e;
  }
  await db.prepare("UPDATE store_sends SET state = 'tienda_revisa' WHERE id = ?").bind(id).run(); return ok({ send: show(await db.prepare("SELECT * FROM store_sends WHERE id = ?").bind(id).first(), true) });
}
