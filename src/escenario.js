// Studio 936 — El Escenario: cada persona muestra su música en su propia página.
//
//   GET    /api/escenario                       -> Descubrir: lo que está para todos
//   POST   /api/escenario                       -> sube una canción (primero sus datos; el audio va aparte)
//   GET    /api/escenario/mio                   -> mi página y todas mis canciones
//   PUT    /api/escenario/mio                   -> mi nombre, mi frase y mi canal de YouTube
//   GET, PUT /api/escenario/mio/identidad       -> cómo se ve mi nombre en el estudio: letra, color, logo, foto e integrantes
//   GET    /api/escenario/artista/:id           -> la página de una persona, con lo que puso para todos
//   GET    /api/escenario/artista/:id/videos    -> lo último de su canal de YouTube
//   GET, PUT, DELETE /api/escenario/:id         -> una canción
//   GET, PUT /api/escenario/:id/audio y /portada
//   POST   /api/escenario/:id/aplauso, /oida y /reporte -> sin cuenta
//
// «Todos» necesita la revisión del estudio (src/revision.js): mientras tanto la canción solo se abre con su enlace.
// Quién la ve: «todos» sale en la página de la persona; «link», solo con el enlace; «yo», solo su dueño.
// Descubrir está cerrado hasta que la variable STAGE_OPEN valga "si": mientras tanto cada quien ve ahí solo lo suyo.
// STUDIO_STAGE_ADMINS (secreto): los correos que ven los reportes y pueden retirar canciones, separados por coma. Los dueños (STUDIO_OWNERS) también.
// Al público nunca se le muestra el correo ni el número de cuenta de nadie, ni se escriben en los registros.
import { isOwner } from "./cuentas.js";

const MB = 1024 * 1024;
export const LIMITS = { audio: 25 * MB, cover: 2 * MB, songs: 60, person: 500 * MB, all: 8192 * MB, words: 150000, perIp: 30, reports: 3, face: 180000 };
const SEES = ["letra", "video", "portada"], WHO = ["todos", "link", "yo"], ID = /^[A-Za-z0-9_-]{16,24}$/, DEVICE = /^[a-f0-9-]{36}$/;

export const code = () => { let s = ""; for (const b of crypto.getRandomValues(new Uint8Array(12))) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_"); };
export const text = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, max);
export const line = (v, max) => text(v, max * 2).replace(/\s+/g, " ").slice(0, max);
const no = (status, error) => ({ status, body: { error } });
const ok = (body) => ({ status: 200, body });

/** El código de un video de YouTube, venga como venga el enlace. "" si no es uno. */
export function videoId(url) {
  let u; try { u = new URL(String(url).trim()); } catch (_) { return ""; }
  const h = u.hostname.replace(/^(www|m|music)\./, ""), p = u.pathname.split("/");
  const id = h === "youtu.be" ? p[1] : h === "youtube.com" || h === "youtube-nocookie.com" ? (["embed", "shorts", "live"].includes(p[1]) ? p[2] : u.searchParams.get("v")) : "";
  return /^[A-Za-z0-9_-]{11}$/.test(id || "") ? id : "";
}
/** Lo que se guarda de un canal: su código (UC…) o su @nombre. "" si no es un canal. */
export function channelOf(value) {
  const v = String(value || "").trim(); if (/^UC[A-Za-z0-9_-]{22}$/.test(v)) return v; if (/^@[\p{L}\p{N}._-]{3,30}$/u.test(v)) return v;
  let u; try { u = new URL(/^https?:/.test(v) ? v : "https://" + v); } catch (_) { return ""; } if (!/^(www\.|m\.)?youtube\.com$/.test(u.hostname)) return "";
  let p; try { p = decodeURIComponent(u.pathname).split("/"); } catch (_) { return ""; } const c = p[1] === "channel" ? p[2] : p[1]; return /^UC[A-Za-z0-9_-]{22}$/.test(c || "") || /^@[\p{L}\p{N}._-]{3,30}$/u.test(c || "") ? c : "";
}
/** Qué audio es, por sus primeros bytes. null si no es audio: aquí no se guarda otra cosa. */
export function audioType(buffer) {
  const b = new Uint8Array(buffer, 0, Math.min(16, buffer.byteLength)), s = String.fromCharCode(...b); if (b.length < 16) return null;
  if (s.startsWith("ID3") || (b[0] === 0xff && (b[1] & 0xe6) === 0xe2)) return "audio/mpeg"; if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return "audio/aac";
  if (s.slice(4, 8) === "ftyp") return "audio/mp4"; if (s.startsWith("OggS")) return "audio/ogg"; if (s.startsWith("RIFF") && s.slice(8, 12) === "WAVE") return "audio/wav"; return null;
}
export function imageType(buffer) {
  const b = new Uint8Array(buffer, 0, Math.min(12, buffer.byteLength)), s = String.fromCharCode(...b);
  return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? "image/jpeg" : s.startsWith("\x89PNG") ? "image/png" : s.startsWith("RIFF") && s.slice(8, 12) === "WEBP" ? "image/webp" : null;
}
/** La letra: renglones de [palabra, empieza, termina]. w: el renglón entra completo, sin hora por palabra. */
export function cleanWords(list) {
  if (!Array.isArray(list)) return []; const out = [], num = (v) => Math.round(Math.max(0, Math.min(3600, Number(v) || 0)) * 100) / 100;
  for (const l of list.slice(0, 400)) { const p = (Array.isArray(l?.p) ? l.p : []).slice(0, 40).map((x) => (Array.isArray(x) ? [line(x[0], 60), num(x[1]), num(x[2])] : ["", 0, 0])).filter((x) => x[0]); if (p.length) out.push(l.w ? { p, w: 1 } : { p }); }
  return JSON.stringify(out).length > LIMITS.words ? [] : out;
}
export const cleanArt = (a) => { const w = (v) => (/^[a-z]{2,20}$/.test(v || "") ? v : ""), o = { escena: w(a?.escena), colores: w(a?.colores), semilla: Math.abs(Math.trunc(Number(a?.semilla) || 0)) % 4294967296 }; return o.escena && o.colores ? o : null; };

/** Una imagen que viene dentro del pedido (data:image/…): solo PNG, JPEG o WEBP de verdad. "" si no hay. */
export function cleanImage(v) {
  if (!v) return ""; if (typeof v !== "string" || v.length > LIMITS.face) throw "muy_grande"; const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(v); if (!m) throw "imagen";
  let b; try { b = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)); } catch (_) { throw "imagen"; } if (imageType(b.buffer) !== "image/" + m[1]) throw "imagen"; return v;
}
/** La identidad del artista: qué forma tiene su nombre y quiénes son. */
export function cleanLook(b) {
  const de = (l, v) => (l.includes(v) ? v : l[0]), people = (Array.isArray(b?.people) ? b.people : []).slice(0, 12).map((x) => ({ name: line(x?.name, 40), plays: line(x?.plays, 30) })).filter((x) => x.name);
  return { who: de(["solista", "banda"], b?.who), form: de(["letrero", "sello", "portada"], b?.form), type: de(["cartel", "elegante", "firma", "pesada", "moderna"], b?.type), color: /^#[0-9a-f]{6}$/i.test(b?.color || "") ? b.color : "#00e5c3", art: cleanArt(b?.art), people, logo: cleanImage(b?.logo), photo: cleanImage(b?.photo) };
}

/** Los datos de una canción, limpios. Lanza el código de lo que falta. */
export function cleanSong(b) {
  const title = line(b?.title, 90); if (!title) throw "titulo"; if (b.mine !== true) throw "permiso";
  const see = SEES.includes(b.see) ? b.see : "portada", who = WHO.includes(b.who) ? b.who : "yo", video = b.video ? videoId(b.video) : ""; if (see === "video" && !video) throw "video";
  return { title, author: line(b.author, 80), genre: line(b.genre, 40), story: text(b.story, 1200), looks: line(b.looks, 80), see, who, video: see === "video" ? video : "", art: cleanArt(b.art), words: see === "letra" ? cleanWords(b.words) : [], source: line(b.source, 120), dur: Math.max(0, Math.min(3600, Math.round(Number(b.dur) || 0))) };
}

const ready = new WeakSet();
export async function schema(db) {
  if (ready.has(db)) return;
  for (const q of [
    `CREATE TABLE IF NOT EXISTS stage_people (user_id TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, about TEXT, channel TEXT, feed TEXT, feed_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS stage_songs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, source TEXT, title TEXT NOT NULL, author TEXT, genre TEXT, story TEXT, looks TEXT, see TEXT NOT NULL, who TEXT NOT NULL, video TEXT, art TEXT, words TEXT, dur INTEGER NOT NULL DEFAULT 0,
      audio_key TEXT, audio_type TEXT, audio_size INTEGER NOT NULL DEFAULT 0, cover_key TEXT, cover_type TEXT, cover_size INTEGER NOT NULL DEFAULT 0, claps INTEGER NOT NULL DEFAULT 0, plays INTEGER NOT NULL DEFAULT 0, reports INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS stage_songs_user ON stage_songs (user_id, created_at)`, `CREATE INDEX IF NOT EXISTS stage_songs_who ON stage_songs (who, created_at)`,
    `CREATE TABLE IF NOT EXISTS stage_marks (song_id TEXT NOT NULL, kind TEXT NOT NULL, device TEXT NOT NULL, ip TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL, PRIMARY KEY (song_id, kind, device))`
  ]) await db.prepare(q).run();
  // rev: 0 en revisión, 1 aprobada, 2 con recomendaciones, 3 por arreglar, 4 no va con nosotros. Solo cuenta para «todos».
  for (const c of ["rev INTEGER NOT NULL DEFAULT 0", "review TEXT", "reviewer TEXT", "rev_at INTEGER"]) try { await db.prepare("ALTER TABLE stage_songs ADD COLUMN " + c).run(); } catch (_) { /* ya estaba */ }
  for (const c of ["look TEXT", "look_at INTEGER NOT NULL DEFAULT 0"]) try { await db.prepare("ALTER TABLE stage_people ADD COLUMN " + c).run(); } catch (_) { /* ya estaba */ }
  ready.add(db);
}

/** Cuántas canciones tienen reportes. */
export async function reported(db) { await schema(db); return (await db.prepare("SELECT COUNT(*) AS n FROM stage_songs WHERE reports > 0").first()).n; }

const parse = (t, d) => { try { return JSON.parse(t) ?? d; } catch (_) { return d; } };
const onStage = (r) => r.see === "video" || !!r.audio_key; // ya tiene qué sonar
// Los dueños del estudio también: es la pantalla «Reportes».
const isAdmin = (env, user) => isOwner(env, user) || !!user && String(env.STUDIO_STAGE_ADMINS || "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean).includes(String(user.email || "").toLowerCase());
/** Lo que se le manda a la pantalla. Lo privado (fuente, reportes, si ya subió) solo a su dueño. */
function show(r, user, clapped) {
  const o = { id: r.id, title: r.title, author: r.author || r.person || "", artist: r.person_id || null, artistName: r.person || "", genre: r.genre || "", story: r.story || "", looks: r.looks || "", see: r.see, video: r.video || "", art: parse(r.art, null), dur: r.dur, claps: r.claps, plays: r.plays, audio: !!r.audio_key, cover: r.cover_key ? r.updated_at : 0, at: r.created_at, clapped: !!clapped };
  return user && user.id === r.user_id ? { ...o, mine: true, who: r.who, source: r.source || "", ready: onStage(r), hidden: !!r.hidden, ...(r.who === "todos" ? { rev: r.rev, answer: r.rev ? (({ message, notes }) => ({ message, notes }))(parse(r.review, {})) : null } : {}) } : o;
}
const FULL = "SELECT s.*, p.name AS person, p.id AS person_id FROM stage_songs s LEFT JOIN stage_people p ON p.user_id = s.user_id";
const SOUNDS = "(s.audio_key IS NOT NULL OR s.see = 'video')";

export async function person(db, user, now) {
  const get = () => db.prepare("SELECT * FROM stage_people WHERE user_id = ?").bind(user.id).first(), p = await get(); if (p) return p;
  await db.prepare("INSERT OR IGNORE INTO stage_people (user_id, id, name, created_at) VALUES (?, ?, ?, ?)").bind(user.id, code(), line(user.name, 60) || "Artista", now).run(); return get();
}
const card = (p) => ({ id: p.id, name: p.name, about: p.about || "", channel: p.channel || "", ...face(p) });
// Al público le llega la letra, el color y el fondo dibujado. El logo, la foto y los integrantes no: nadie los ha revisado todavía.
const face = (p) => { const l = parse(p.look, null); return l ? { look: { form: l.form, type: l.type, color: l.color, art: l.art } } : {}; };
const identity = (p) => ({ name: p.name, look: parse(p.look, null), at: p.look_at || 0 });

/** Un pedazo pedido con Range. null: completo. "mal": no existe. */
export function rangeOf(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || ""); if (!m || (!m[1] && !m[2])) return null;
  const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2])), to = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1; return from >= size || from > to ? "mal" : { offset: from, length: to - from + 1 };
}
export async function giveFile(env, request, key, type, size) {
  const r = rangeOf(request.headers.get("range"), size); if (r === "mal") return { status: 416, stream: null, headers: { "Content-Range": "bytes */" + size } };
  const f = await env.MEDIA.get(key, r ? { range: r } : undefined); if (!f) return no(404, "no_esta");
  const headers = { "Content-Type": type, "Accept-Ranges": "bytes", "Content-Length": String(r ? r.length : size), "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" };
  if (r) headers["Content-Range"] = `bytes ${r.offset}-${r.offset + r.length - 1}/${size}`; return { status: r ? 206 : 200, stream: f.body, headers };
}

const unesc = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, c) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[c]);
/** Los videos del aviso público (RSS) de un canal. */
export function readFeed(xml) {
  return [...String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g)].slice(0, 12).map(([, e]) => ({ id: (/<yt:videoId>([A-Za-z0-9_-]{11})<\/yt:videoId>/.exec(e) || [])[1], title: line(unesc((/<title>([^<]*)<\/title>/.exec(e) || [])[1] || ""), 120) })).filter((v) => v.id);
}
// Solo se le pide a youtube.com, y solo el canal que la persona escribió. Se guarda una hora.
async function videos(env, p, now, fetcher) {
  if (!p.channel) return []; const had = parse(p.feed, []); if (now - p.feed_at < 3600e3) return had; let list = had;
  const read = async (u) => { const r = await fetcher(u, { headers: { "Accept-Language": "es" }, signal: AbortSignal.timeout(8000) }); if (!r.ok) throw 0; return (await r.text()).slice(0, 3 * MB); };
  try {
    let id = p.channel; if (id[0] === "@") id = (/channel_id=(UC[A-Za-z0-9_-]{22})/.exec(await read("https://www.youtube.com/" + encodeURIComponent(id))) || [])[1]; if (!id) throw 0;
    list = readFeed(await read("https://www.youtube.com/feeds/videos.xml?channel_id=" + id));
  } catch (_) { console.warn("Escenario: no se pudo leer el canal"); }
  await env.DB.prepare("UPDATE stage_people SET feed = ?, feed_at = ? WHERE user_id = ?").bind(JSON.stringify(list), list.length ? now : now - 3300e3, p.user_id).run(); return list; // si falló, se intenta otra vez en cinco minutos
}

export const body = async (request) => { if (Number(request.headers.get("content-length")) > 400000) throw "pedido"; const t = await request.text(); if (t.length > 400000) throw "pedido"; try { return JSON.parse(t) || {}; } catch (_) { throw "pedido"; } };
const hash = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].slice(0, 12).map((x) => x.toString(16).padStart(2, "0")).join("");

export async function handleStage(request, env, user, deps = {}) {
  try { return await route(request, env, user, deps); } catch (e) { if (typeof e === "string") return no(400, e); throw e; }
}
async function route(request, env, user, deps) {
  const now = deps.now ? deps.now() : Date.now(), url = new URL(request.url), [id, sub, more] = url.pathname.split("/").slice(3), way = request.method, db = env.DB, device = DEVICE.test(url.searchParams.get("yo") || "") ? url.searchParams.get("yo") : "", admin = isAdmin(env, user);
  await schema(db);
  const clapsOf = async (rows) => { if (!device || !rows.length) return new Set(); const { results } = await db.prepare(`SELECT song_id FROM stage_marks WHERE kind = 'aplauso' AND device = ? AND song_id IN (${rows.map(() => "?").join(",")})`).bind(device, ...rows.map((r) => r.id)).all(); return new Set(results.map((r) => r.song_id)); };
  const many = async (rows) => { const c = await clapsOf(rows); return rows.map((r) => show(r, user, c.has(r.id))); };

  if (!id) {
    if (way === "GET") {
      const open = env.STAGE_OPEN === "si"; if (!open && !user) return ok({ open, songs: [] });
      const q = `${FULL} WHERE s.who = 'todos' AND s.hidden = 0 AND ${SOUNDS} AND (${open ? "s.rev IN (1, 2) OR " : ""}s.user_id = ?) ORDER BY s.created_at DESC LIMIT 60`, { results } = await db.prepare(q).bind(user ? user.id : "").all(); return ok({ open, songs: await many(results) });
    }
    if (way !== "POST") return no(405, "metodo"); if (!user) return no(401, "sin_sesion"); const s = cleanSong(await body(request)), n = code(); await person(db, user, now);
    const r = await db.prepare(`INSERT INTO stage_songs (id, user_id, source, title, author, genre, story, looks, see, who, video, art, words, dur, created_at, updated_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15 WHERE (SELECT COUNT(*) FROM stage_songs WHERE user_id = ?2) < ?16`)
      .bind(n, user.id, s.source, s.title, s.author, s.genre, s.story, s.looks, s.see, s.who, s.video, s.art && JSON.stringify(s.art), JSON.stringify(s.words), s.dur, now, LIMITS.songs).run(); return r.meta.changes ? ok({ id: n }) : no(409, "muchas");
  }
  if (id === "mio") {
    if (!user) return no(401, "sin_sesion"); const p = await person(db, user, now);
    if (sub === "identidad") {
      if (way === "GET") return ok(identity(p)); if (way !== "PUT") return no(405, "metodo");
      const b = await body(request), name = line(b.name, 60), look = cleanLook(b.look); if (!name) return no(400, "nombre");
      await db.prepare("UPDATE stage_people SET name = ?, look = ?, look_at = ? WHERE user_id = ?").bind(name, JSON.stringify(look), now, user.id).run(); return ok({ name, look, at: now });
    }
    if (way === "PUT") {
      const b = await body(request), name = line(b.name, 60), channel = b.channel ? channelOf(b.channel) : ""; if (!name) return no(400, "nombre"); if (b.channel && !channel) return no(400, "canal");
      await db.prepare("UPDATE stage_people SET name = ?1, about = ?2, channel = ?3, feed = CASE WHEN channel = ?3 THEN feed END, feed_at = CASE WHEN channel = ?3 THEN feed_at ELSE 0 END WHERE user_id = ?4").bind(name, line(b.about, 160), channel, user.id).run(); return ok({ person: { ...card(p), name, about: line(b.about, 160), channel } });
    }
    if (way !== "GET") return no(405, "metodo"); const { results } = await db.prepare(`${FULL} WHERE s.user_id = ? ORDER BY s.created_at DESC`).bind(user.id).all(), out = { person: card(p), songs: await many(results), open: env.STAGE_OPEN === "si" };
    if (admin) { const r = await db.prepare(`${FULL} WHERE s.reports > 0 ORDER BY s.reports DESC LIMIT 60`).all(), notes = await db.prepare("SELECT song_id, note FROM stage_marks WHERE kind = 'reporte' ORDER BY created_at DESC LIMIT 200").all(); out.reported = r.results.map((x) => ({ ...show(x, user), reports: x.reports, hidden: !!x.hidden, notes: notes.results.filter((m) => m.song_id === x.id && m.note).slice(0, 5).map((m) => m.note) })); }
    return ok(out);
  }
  if (id === "artista") {
    if (way !== "GET") return no(405, "metodo"); if (!ID.test(sub || "")) return no(404, "no_esta"); const p = await db.prepare("SELECT * FROM stage_people WHERE id = ?").bind(sub).first(); if (!p) return no(404, "no_esta");
    if (more === "videos") return ok({ videos: await videos(env, p, now, deps.fetch || fetch) });
    const { results } = await db.prepare(`${FULL} WHERE s.user_id = ? AND s.who = 'todos' AND s.hidden = 0 AND s.rev IN (1, 2) AND ${SOUNDS} ORDER BY s.created_at DESC`).bind(p.user_id).all(); return ok({ person: card(p), songs: await many(results) });
  }

  if (!ID.test(id)) return no(404, "no_esta"); const r = await db.prepare(FULL + " WHERE s.id = ?").bind(id).first(), mine = !!r && !!user && r.user_id === user.id;
  if (!r || (!mine && !admin && (r.who === "yo" || r.hidden || !onStage(r)))) return no(404, "no_esta"); // lo que no puede ver, para esta persona no existe

  if (!sub) {
    if (way === "GET") { const [c] = await many([r]); return ok({ song: { ...c, words: parse(r.words, []) } }); }
    if (way === "DELETE") { if (!mine && !admin) return no(403, "ajena"); await env.MEDIA.delete([r.audio_key, r.cover_key].filter(Boolean)); await db.prepare("DELETE FROM stage_marks WHERE song_id = ?").bind(id).run(); await db.prepare("DELETE FROM stage_songs WHERE id = ?").bind(id).run(); return ok({ ok: true }); }
    if (way !== "PUT") return no(405, "metodo");
    if (admin && !mine) { const b = await body(request); await db.prepare("UPDATE stage_songs SET hidden = ? WHERE id = ?").bind(b.hidden ? 1 : 0, id).run(); if (!b.hidden) { await db.prepare("DELETE FROM stage_marks WHERE song_id = ? AND kind = 'reporte'").bind(id).run(); await db.prepare("UPDATE stage_songs SET reports = 0 WHERE id = ?").bind(id).run(); } return ok({ ok: true }); }
    if (!mine) return no(403, "ajena"); const b = await body(request), s = cleanSong(b), words = s.see === "letra" && b.words === undefined ? r.words : JSON.stringify(s.words), art = s.art && JSON.stringify(s.art);
    const same = [[s.title, r.title], [s.author, r.author], [s.genre, r.genre], [s.story, r.story], [s.looks, r.looks], [s.see, r.see], [s.video, r.video], [art, r.art], [words, r.words]].every(([a, b]) => (a || "") === (b || "")); // cambió algo de lo que se revisó: se revisa otra vez
    await db.prepare("UPDATE stage_songs SET title = ?, author = ?, genre = ?, story = ?, looks = ?, see = ?, who = ?, video = ?, art = ?, words = ?, dur = ?, rev = ?, updated_at = ? WHERE id = ?").bind(s.title, s.author, s.genre, s.story, s.looks, s.see, s.who, s.video, art, words, s.dur || r.dur, same ? r.rev : 0, now, id).run(); return ok({ id });
  }
  if (sub === "audio" || sub === "portada") {
    const [key, type, size, max, sniff] = sub === "audio" ? ["audio_key", "audio_type", "audio_size", LIMITS.audio, audioType] : ["cover_key", "cover_type", "cover_size", LIMITS.cover, imageType];
    if (way === "GET") return r[key] ? giveFile(env, request, r[key], r[type], r[size]) : no(404, "no_esta");
    if (way === "DELETE" && mine && sub === "portada") { if (r[key]) await env.MEDIA.delete(r[key]); await db.prepare("UPDATE stage_songs SET cover_key = NULL, cover_size = 0, rev = 0, updated_at = ? WHERE id = ?").bind(now, id).run(); return ok({ ok: true }); }
    if (way !== "PUT") return no(405, "metodo"); if (!mine) return no(403, "ajena"); if (Number(request.headers.get("content-length")) > max) return no(413, "muy_grande");
    const file = await request.arrayBuffer(); if (file.byteLength > max) return no(413, "muy_grande"); const kind = sniff(file); if (!kind) return no(400, "archivo");
    const used = await db.prepare("SELECT COALESCE(SUM(audio_size + cover_size), 0) AS a, COALESCE(SUM(CASE WHEN user_id = ? THEN audio_size + cover_size END), 0) AS mine FROM stage_songs").bind(user.id).first(), grow = file.byteLength - (r[size] || 0);
    if (used.mine + grow > LIMITS.person) return no(409, "sin_espacio"); if (used.a + grow > LIMITS.all) return no(409, "lleno");
    if (r[key] && r[size] === file.byteLength) { const old = await env.MEDIA.get(r[key]), a = old && new Uint8Array(await new Response(old.body).arrayBuffer()), b = new Uint8Array(file); if (a && a.length === b.length && a.every((x, i) => x === b[i])) return ok({ ok: true }); } // es el mismo archivo: no hay nada que revisar otra vez
    const k = `escenario/${id}/${sub}-${code()}`; await env.MEDIA.put(k, file, { httpMetadata: { contentType: kind } }); const put = await db.prepare(`UPDATE stage_songs SET ${key} = ?, ${type} = ?, ${size} = ?, rev = 0, updated_at = ? WHERE id = ?`).bind(k, kind, file.byteLength, now, id).run();
    if (!put.meta.changes) { await env.MEDIA.delete(k); return no(404, "no_esta"); } // la borraron, o se cerró la cuenta, mientras subía
    if (r[key]) await env.MEDIA.delete(r[key]); return ok({ ok: true });
  }
  if (way !== "POST" || !["aplauso", "oida", "reporte"].includes(sub)) return no(404, "no_esta");
  if (!device) return no(400, "pedido"); const b = await body(request), ip = await hash((env.BETTER_AUTH_SECRET || "") + "|" + (request.headers.get("cf-connecting-ip") || ""));
  if (sub === "aplauso" && b.on === false) { const x = await db.prepare("DELETE FROM stage_marks WHERE song_id = ? AND kind = 'aplauso' AND device = ?").bind(id, device).run(); if (x.meta.changes) await db.prepare("UPDATE stage_songs SET claps = MAX(0, claps - 1) WHERE id = ?").bind(id).run(); }
  else if (!(sub === "oida" && mine)) { // oírse a uno mismo no cuenta
    const x = await db.prepare("INSERT OR IGNORE INTO stage_marks (song_id, kind, device, ip, note, created_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT COUNT(*) FROM stage_marks WHERE song_id = ?1 AND kind = ?2 AND ip = ?4) < ?7").bind(id, sub, device, ip, sub === "reporte" ? text(b.note, 500) : null, now, sub === "reporte" ? 1 : LIMITS.perIp).run();
    if (x.meta.changes) await db.prepare({ aplauso: "UPDATE stage_songs SET claps = claps + 1 WHERE id = ?", oida: "UPDATE stage_songs SET plays = plays + 1 WHERE id = ?", reporte: `UPDATE stage_songs SET reports = reports + 1, hidden = CASE WHEN reports + 1 >= ${LIMITS.reports} THEN 1 ELSE hidden END WHERE id = ?` }[sub]).bind(id).run();
  }
  const n = await db.prepare("SELECT claps, plays FROM stage_songs WHERE id = ?").bind(id).first(); return ok({ claps: n.claps, plays: n.plays });
}
