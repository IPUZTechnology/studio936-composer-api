// Studio 936 — Revisión: ninguna canción se publica sin que una persona del estudio la oiga y responda.
//
//   Del artista (con sesión):
//   GET    /api/revision                 -> mis lanzamientos, en qué van y qué me respondieron
//   POST   /api/revision                 -> empieza uno (borrador)
//   PUT    /api/revision/:id             -> cambia sus datos; si ya tenía respuesta, nace otra versión
//   PUT    /api/revision/:id/master?huella=  y /portada -> los archivos (el máster pasa directo a R2, sin quedarse en memoria)
//   POST   /api/revision/:id/enviar y /retirar
//   DELETE /api/revision/:id
//   Del equipo (solo los dueños, STUDIO_OWNERS):
//   GET    /api/revision/cola?ver=por|respondidas
//   GET    /api/revision/cola/:tipo/:id  -> una completa. tipo: lanzamiento o escenario
//   PUT    /api/revision/cola/:tipo/:id  -> la respuesta
//   De los dos: GET /api/revision/:id/master y /portada
//
// Cada versión guarda quién la revisó, cuándo, la huella (SHA-256) de su audio y por qué. Cambiar algo obliga a revisar otra vez.
// Aquí no hay ningún distribuidor: cuando exista, cada envío será una fila aparte, con su distribuidor, y solo de una versión aprobada.
// Al artista le llega la respuesta, los comentarios y las notas; no las cuatro preguntas internas ni quién respondió.

import { isOwner } from "./cuentas.js";
import { inStores, outsWaiting } from "./tiendas.js";
import { schema as stageSchema, code, text, line, body, giveFile, cleanWords, cleanArt, imageType, person } from "./escenario.js";

const MB = 1024 * 1024;
export const TOPS = { master: 95 * MB, cover: 10 * MB, releases: 40, person: 1024 * MB, all: 8192 * MB };
export const ANSWERS = ["aprobada", "recomendada", "arreglar", "no"]; // la clasificación
const AUDIENCE = ["todos", "explicita", "ninos"], ID = /^[A-Za-z0-9_-]{16,24}$/, HEX = /^[a-f0-9]{64}$/;
const no = (status, error) => ({ status, body: { error } }), ok = (body) => ({ status: 200, body });
const parse = (t, d) => { try { return JSON.parse(t) ?? d; } catch (_) { return d; } };
const pick = (v, all) => (all.includes(v) ? v : ""), flag = (v) => (v === true || v === false ? v : null);

const ready = new WeakSet();
export async function schema(db) {
  await stageSchema(db); if (ready.has(db)) return;
  for (const q of [
    "CREATE TABLE IF NOT EXISTS releases (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)",
    `CREATE TABLE IF NOT EXISTS release_versions (release_id TEXT NOT NULL, n INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'borrador', data TEXT NOT NULL,
      audio_key TEXT, audio_size INTEGER NOT NULL DEFAULT 0, audio_sha TEXT, audio_info TEXT, cover_key TEXT, cover_type TEXT, cover_size INTEGER NOT NULL DEFAULT 0,
      sent_at INTEGER, reviewer TEXT, reviewed_at INTEGER, review TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY (release_id, n))`,
    "CREATE INDEX IF NOT EXISTS releases_user ON releases (user_id, created_at)", "CREATE INDEX IF NOT EXISTS release_versions_state ON release_versions (state, sent_at)"
  ]) await db.prepare(q).run();
  ready.add(db);
}

/** Qué WAV es, por su encabezado. null: no sirve para las tiendas (se pide PCM estéreo de 16 o 24 bits, desde 44,1 kHz). */
export function wavInfo(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), tag = (i) => String.fromCharCode(...bytes.subarray(i, i + 4)); if (bytes.length < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  for (let i = 12; i + 24 <= bytes.length; i += 8 + v.getUint32(i + 4, true) + (v.getUint32(i + 4, true) & 1)) if (tag(i) === "fmt ") {
    const o = { bits: v.getUint16(i + 22, true), rate: v.getUint32(i + 12, true) }; return [1, 65534].includes(v.getUint16(i + 8, true)) && v.getUint16(i + 10, true) === 2 && [16, 24].includes(o.bits) && o.rate >= 44100 && o.rate <= 192000 ? o : null;
  }
  return null;
}
/** Los datos de un lanzamiento, limpios. Lo que falta se queda vacío: se exige al enviar, no al guardar. */
export function cleanRelease(b) {
  const title = line(b?.title, 90); if (!title) throw "titulo"; const d = b.says || {};
  return { title, genre: line(b.genre, 40), lyricist: line(b.lyricist, 160), composer: line(b.composer, 160), players: line(b.players, 240), lyrics: text(b.lyrics, 8000), instrumental: b.instrumental === true, words: cleanWords(b.words), art: cleanArt(b.art), source: line(b.source, 120), dur: Math.max(0, Math.min(3600, Math.round(Number(b.dur) || 0))),
    wave: (Array.isArray(b.wave) ? b.wave : []).slice(0, 200).map((x) => Math.max(0, Math.min(100, Math.round(Number(x) || 0)))), mine: b.mine === true,
    says: { parts: pick(d.parts, ["no", "permiso"]), partsText: line(d.partsText, 300), ai: pick(d.ai, ["no", "parte", "casi"]), aiText: line(d.aiText, 300), explicit: flag(d.explicit), kids: flag(d.kids), minor: flag(d.minor), minorOk: d.minorOk === true } };
}
/** Lo que falta para enviar. "" si está completa. */
export function lacks(d, r) {
  const s = d.says; if (!r.audio_key) return "falta_master"; if (!r.cover_key) return "falta_portada"; if (!d.lyricist && !d.instrumental) return "falta_letra"; if (!d.composer || !d.players) return "falta_autores"; if (!d.lyrics && !d.instrumental) return "falta_texto";
  if (!s.parts || !s.ai || s.explicit === null || s.kids === null || s.minor === null) return "falta_decir"; if (s.parts === "permiso" && !s.partsText) return "falta_partes"; if (s.ai !== "no" && !s.aiText) return "falta_ia"; if (s.minor && !s.minorOk) return "falta_adulto"; return d.mine ? "" : "permiso";
}
/** La respuesta del equipo, limpia. Las cuatro preguntas ayudan a decidir; quien decide es la persona. */
export function cleanReview(b) {
  const state = pick(b?.state, ANSWERS), audience = pick(b?.audience, AUDIENCE), message = text(b?.message, 2000); if (!state) throw "falta_clase"; if (!audience) throw "falta_quien";
  const answers = Array.isArray(b.answers) && b.answers.length === 4 && b.answers.every((x) => [0, 1, 2].includes(x)) ? b.answers : null; if (!answers) throw "falta_criterio"; if (state !== "aprobada" && !message) throw "falta_mensaje";
  return { state, audience, answers, message, notes: (Array.isArray(b.notes) ? b.notes : []).slice(0, 40).map((n) => ({ t: Math.max(0, Math.min(3600, Math.round((Number(n?.t) || 0) * 10) / 10)), text: line(n?.text, 300) })).filter((n) => n.text).sort((x, y) => x.t - y.t) };
}

const CUR = "SELECT r.id, r.user_id, r.n AS now, r.created_at, v.* FROM releases r JOIN release_versions v ON v.release_id = r.id";
const reply = (v) => { const w = parse(v.review, null); return w && { state: w.state, message: w.message, notes: w.notes, audience: w.audience, at: v.reviewed_at }; };
const show = (v) => ({ id: v.id, n: v.n, state: v.state, ...parse(v.data, {}), master: v.audio_key ? parse(v.audio_info, {}) : null, cover: v.cover_key ? v.updated_at : 0, sentAt: v.sent_at, updatedAt: v.updated_at, answer: reply(v) });

export async function handleReview(request, env, user, deps = {}) {
  try { return await route(request, env, user, deps.now ? deps.now() : Date.now()); } catch (e) { if (typeof e === "string") return no(400, e); throw e; }
}
async function route(request, env, user, now) {
  if (!user) return no(401, "sin_sesion"); const db = env.DB, url = new URL(request.url), [id, sub, more] = url.pathname.split("/").slice(3), way = request.method; await schema(db);
  if (id === "cola") return isOwner(env, user) ? queue(request, env, user, now, sub, more, url.searchParams.get("ver")) : no(403, "solo_dueno");
  if (!id) {
    if (way === "GET") {
      const { results } = await db.prepare(CUR + " WHERE r.user_id = ? ORDER BY r.created_at DESC, v.n DESC").bind(user.id).all(), out = []; // la de ahora y, si todavía no tiene respuesta, la última que sí tuvo
      for (const v of results) if (v.n === v.now) out.push({ ...show(v), before: null }); else { const o = out.find((x) => x.id === v.id); if (o && !o.answer && !o.before) o.before = reply(v); }
      return ok({ releases: out });
    }
    if (way !== "POST") return no(405, "metodo"); const d = cleanRelease(await body(request)), n = code(); await person(db, user, now);
    const r = await db.prepare("INSERT INTO releases (id, user_id, n, created_at) SELECT ?1, ?2, 1, ?3 WHERE (SELECT COUNT(*) FROM releases WHERE user_id = ?2) < ?4").bind(n, user.id, now, TOPS.releases).run(); if (!r.meta.changes) return no(409, "muchas");
    await db.prepare("INSERT INTO release_versions (release_id, n, data, updated_at) VALUES (?, 1, ?, ?)").bind(n, JSON.stringify(d), now).run(); return ok({ id: n, n: 1 });
  }
  if (!ID.test(id)) return no(404, "no_esta"); const v = await db.prepare(CUR + " WHERE r.id = ? AND v.n = r.n").bind(id).first(), mine = !!v && v.user_id === user.id; if (!v || (!mine && !(isOwner(env, user) && v.state !== "borrador"))) return no(404, "no_esta");
  const put = (q, ...a) => db.prepare("UPDATE release_versions SET " + q + ", updated_at = ? WHERE release_id = ? AND n = ? AND state = 'borrador'").bind(...a, now, id, v.n).run();
  if (way === "GET" && (sub === "master" || sub === "portada")) return sub === "master" ? (v.audio_key ? giveFile(env, request, v.audio_key, "audio/wav", v.audio_size) : no(404, "no_esta")) : v.cover_key ? giveFile(env, request, v.cover_key, v.cover_type, v.cover_size) : no(404, "no_esta");
  if (!mine) return no(403, "ajena");

  if (!sub && way === "DELETE") { if (await inStores(db, id)) return no(409, "en_tiendas"); await env.MEDIA.delete([v.audio_key, v.cover_key].filter(Boolean)); await db.prepare("DELETE FROM release_versions WHERE release_id = ?").bind(id).run(); await db.prepare("DELETE FROM releases WHERE id = ?").bind(id).run(); return ok({ ok: true }); }
  if (sub === "retirar" && way === "POST") { await db.prepare("UPDATE release_versions SET state = 'borrador', sent_at = NULL WHERE release_id = ? AND n = ? AND state = 'revision'").bind(id, v.n).run(); return ok({ ok: true }); }
  if (v.state === "revision") return no(409, "en_revision"); // mientras se oye, no cambia por debajo
  if (!sub && way === "PUT") {
    const d = JSON.stringify(cleanRelease(await body(request))); if (v.state === "borrador") { await put("data = ?", d); return ok({ id, n: v.n }); }
    // Ya tenía respuesta: esa queda guardada tal cual y la canción sigue en una versión nueva, con sus mismos archivos.
    await db.prepare("INSERT INTO release_versions (release_id, n, data, audio_key, audio_size, audio_sha, audio_info, cover_key, cover_type, cover_size, updated_at) SELECT release_id, n + 1, ?, audio_key, audio_size, audio_sha, audio_info, cover_key, cover_type, cover_size, ? FROM release_versions WHERE release_id = ? AND n = ?").bind(d, now, id, v.n).run();
    await db.prepare("UPDATE release_versions SET audio_key = NULL, cover_key = NULL WHERE release_id = ? AND n = ?").bind(id, v.n).run(); await db.prepare("UPDATE releases SET n = ? WHERE id = ?").bind(v.n + 1, id).run(); return ok({ id, n: v.n + 1 });
  }
  if (v.state !== "borrador") return no(409, "ya_respondida");
  if (sub === "enviar" && way === "POST") { const why = lacks(parse(v.data, {}), v); if (why) return no(400, why); await put("state = 'revision', sent_at = ?", now); return ok({ ok: true }); }
  if (way !== "PUT" || (sub !== "master" && sub !== "portada")) return no(405, "metodo");

  const size = Number(request.headers.get("content-length")) || 0, top = sub === "master" ? TOPS.master : TOPS.cover, had = sub === "master" ? v.audio_size : v.cover_size; if (!size || !request.body) return no(400, "archivo"); if (size > top) return no(413, "muy_grande");
  const used = await db.prepare("SELECT COALESCE(SUM(s), 0) AS a, COALESCE(SUM(CASE WHEN u = ? THEN s END), 0) AS mine FROM (SELECT r.user_id AS u, CASE WHEN v.audio_key IS NULL THEN 0 ELSE v.audio_size END + CASE WHEN v.cover_key IS NULL THEN 0 ELSE v.cover_size END AS s FROM releases r JOIN release_versions v ON v.release_id = r.id)").bind(user.id).first();
  if (used.mine + size - had > TOPS.person) return no(409, "sin_espacio"); if (used.a + size - had > TOPS.all) return no(409, "lleno");
  const key = `revision/${id}/${sub}-${code()}`; let done;
  if (sub === "portada") { const file = await request.arrayBuffer(), type = imageType(file); if (file.byteLength > top) return no(413, "muy_grande"); if (!type || type === "image/webp") return no(400, "imagen"); await env.MEDIA.put(key, file, { httpMetadata: { contentType: type } }); done = await put("cover_key = ?, cover_type = ?, cover_size = ?", key, type, file.byteLength); }
  else {
    const sha = url.searchParams.get("huella") || ""; if (!HEX.test(sha)) return no(400, "huella");
    try { await env.MEDIA.put(key, request.body, { sha256: sha, httpMetadata: { contentType: "audio/wav" } }); } catch (_) { await env.MEDIA.delete(key); return no(400, "huella"); } // R2 rechaza el archivo si no llegó completo y sin cambios
    const head = await env.MEDIA.get(key, { range: { offset: 0, length: Math.min(size, 65536) } }), info = head && wavInfo(new Uint8Array(await new Response(head.body).arrayBuffer())); if (!info) { await env.MEDIA.delete(key); return no(400, "wav"); }
    done = await put("audio_key = ?, audio_size = ?, audio_sha = ?, audio_info = ?", key, size, sha, JSON.stringify(info));
  }
  if (!done.meta.changes) { await env.MEDIA.delete(key); return no(409, "en_revision"); } const old = sub === "master" ? v.audio_key : v.cover_key; if (old) await env.MEDIA.delete(old); return ok({ ok: true });
}

// ── El equipo ──
const STAGE = "SELECT s.*, p.name AS person, p.id AS person_id, p.about FROM stage_songs s LEFT JOIN stage_people p ON p.user_id = s.user_id", LIVE = "s.who = 'todos' AND s.hidden = 0 AND (s.audio_key IS NOT NULL OR s.see = 'video')";
const TEAM = "SELECT r.id, r.user_id, r.n AS now, v.*, p.name AS person, p.id AS person_id, p.about FROM releases r JOIN release_versions v ON v.release_id = r.id LEFT JOIN stage_people p ON p.user_id = r.user_id";
/** Cuántas canciones esperan algo del equipo: una respuesta, o que las retiren de las tiendas. */
export async function pending(db) { await schema(db); return (await db.prepare(`SELECT (SELECT COUNT(*) FROM release_versions WHERE state = 'revision') + (SELECT COUNT(*) FROM stage_songs s WHERE ${LIVE} AND s.rev = 0) AS n`).first()).n + await outsWaiting(db); }
async function queue(request, env, user, now, kind, id, see) {
  const db = env.DB, way = request.method; if (!kind) {
    if (way !== "GET") return no(405, "metodo"); const past = see === "respondidas";
    const a = (await db.prepare(TEAM + (past ? " WHERE v.reviewed_at IS NOT NULL ORDER BY v.reviewed_at DESC LIMIT 60" : " WHERE v.state = 'revision' ORDER BY v.sent_at LIMIT 100")).all()).results, b = (await db.prepare(`${STAGE} WHERE ${past ? "s.rev_at IS NOT NULL AND s.rev > 0 ORDER BY s.rev_at DESC LIMIT 60" : LIVE + " AND s.rev = 0 ORDER BY s.updated_at LIMIT 100"}`).all()).results;
    const known = new Set((await db.prepare("SELECT DISTINCT r.user_id AS u FROM releases r JOIN release_versions v ON v.release_id = r.id WHERE v.state IN ('aprobada', 'recomendada') UNION SELECT DISTINCT user_id FROM stage_songs WHERE rev IN (1, 2)").all()).results.map((x) => x.u));
    const items = [...a.map((v) => { const d = parse(v.data, {}); return { kind: "lanzamiento", id: v.id, n: v.n, title: d.title, by: v.person || "", at: past ? v.reviewed_at : v.sent_at, state: v.state, art: d.art, cover: v.cover_key ? v.updated_at : 0, kids: !!d.says?.kids, again: v.n > 1, fresh: !known.has(v.user_id), old: v.n !== v.now }; }),
      ...b.map((s) => ({ kind: "escenario", id: s.id, n: s.updated_at, title: s.title, by: s.person || "", at: past ? s.rev_at : s.updated_at, state: ["revision", ...ANSWERS][s.rev], art: parse(s.art, null), cover: s.cover_key ? s.updated_at : 0, again: !past && !!s.rev_at, fresh: !known.has(s.user_id) }))].filter((x) => !x.old).sort((x, y) => (past ? y.at - x.at : x.at - y.at));
    return ok({ items, waiting: await pending(db) });
  }
  if (!ID.test(id || "") || !["lanzamiento", "escenario"].includes(kind)) return no(404, "no_esta"); const stage = kind === "escenario", v = await db.prepare((stage ? STAGE + " WHERE s.id = ? AND s.who = 'todos'" : TEAM + " WHERE r.id = ? AND v.n = r.n AND v.state <> 'borrador'")).bind(id).first(); if (!v) return no(404, "no_esta");
  if (way === "GET") {
    const seen = await db.prepare("SELECT (SELECT COUNT(DISTINCT r.id) FROM releases r JOIN release_versions v ON v.release_id = r.id WHERE r.user_id = ?1 AND v.state IN ('aprobada', 'recomendada')) + (SELECT COUNT(*) FROM stage_songs WHERE user_id = ?1 AND rev IN (1, 2)) AS n").bind(v.user_id).first(), who = { id: v.person_id, name: v.person || "", about: v.about || "", approved: seen.n };
    if (stage) return ok({ item: { kind, id, n: v.updated_at, state: ["revision", ...ANSWERS][v.rev], title: v.title, genre: v.genre || "", story: v.story || "", dur: v.dur, see: v.see, video: v.video || "", art: parse(v.art, null), cover: v.cover_key ? v.updated_at : 0, words: parse(v.words, []), wave: [], artist: who, review: v.rev ? { ...parse(v.review, null), at: v.rev_at, reviewer: v.reviewer } : null, past: v.rev || !v.rev_at ? [] : [{ ...parse(v.review, {}), at: v.rev_at }] } });
    const { results } = await db.prepare("SELECT n, review, reviewed_at FROM release_versions WHERE release_id = ? AND n < ? AND reviewed_at IS NOT NULL ORDER BY n DESC LIMIT 10").bind(id, v.n).all(), w = parse(v.review, null);
    return ok({ item: { kind, ...show(v), sha: v.audio_sha, artist: who, review: w && { ...w, at: v.reviewed_at, reviewer: v.reviewer }, past: results.map((x) => ({ n: x.n, ...parse(x.review, {}), at: x.reviewed_at })) } });
  }
  if (way !== "PUT") return no(405, "metodo"); const b = await body(request), w = cleanReview(b), name = line(user.name, 60) || "Estudio"; // si cambió mientras se oía, o ya la respondieron, no se guarda encima
  const r = stage ? await db.prepare("UPDATE stage_songs SET rev = ?, review = ?, reviewer = ?, rev_at = ? WHERE id = ? AND updated_at = ? AND rev = 0 AND who = 'todos'").bind(ANSWERS.indexOf(w.state) + 1, JSON.stringify(w), name, now, id, Number(b.n) || 0).run()
    : await db.prepare("UPDATE release_versions SET state = ?, review = ?, reviewer = ?, reviewed_at = ? WHERE release_id = ? AND n = ? AND state = 'revision'").bind(w.state, JSON.stringify(w), name, now, id, Number(b.n) || 0).run();
  return r.meta.changes ? ok({ ok: true }) : no(409, "cambio");
}
