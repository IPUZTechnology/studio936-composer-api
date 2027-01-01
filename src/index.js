// Studio 936 — Escenario API
//
// Endpoints:
//   GET  /                -> confirma que el Worker está vivo
//   GET  /api/health      -> confirma que D1 y R2 responden de verdad
//   GET  /api/songs       -> lista canciones publicadas (tabla de prueba)
//   POST /api/songs       -> publica una canción de prueba (requiere sesión)
//   *    /api/auth/*      -> las cuentas: entrar, crear, confirmar el correo y recuperar la contraseña (src/puerta.js y src/auth.js)
//   GET  /api/correo      -> si ya se pueden mandar correos (src/correo.js)
//   GET  /api/me          -> confirma tu sesión activa
//   GET y POST /api/ai    -> la IA del estudio (src/ai.js), con sesión y créditos
//   POST /api/ai/letra    -> la letra de un audio con sus tiempos (src/oido.js), con sesión
//
//   *    /api/cuentas      -> quién puede usar la IA y cuánto (src/cuentas.js), solo el dueño
//
//   *    /api/cuentas/pagos, POST /api/pagos/autopilot -> los planes pagados (src/planes.js)
//   *    /api/duenos/*     -> conexiones, gasto, tope y planes (src/duenos.js), solo el dueño
//
//   *    /api/escenario/*  -> el Escenario: subir canciones y verlas con su enlace (src/escenario.js)
//
//   *    /api/revision/*   -> la revisión antes de publicar (src/revision.js), con sesión
//   *    /api/motor/*      -> el motor profesional del Estudio (src/motor.js), con sesión
//   *    /api/separar/*    -> separar una canción en sus canales, con licencia (src/separar.js), con sesión
//   *    /api/tiendas/*    -> llevar a las tiendas lo aprobado, por un distribuidor (src/tiendas.js)
//   *    /api/ganancias/*  -> lo que pagan las tiendas y lo que le toca a cada artista (src/ganancias.js), con sesión
//
//   *    /api/nube/*       -> Mi nube: karaokes, audios y el trabajo del Estudio (src/nube.js), con sesión
//
//   *    /api/cuenta/*     -> lo que la persona aceptó, y borrar su cuenta completa (src/cuenta.js), con sesión
//
//   Fase B — Composiciones (requieren sesión activa):
//   GET    /api/compositions      -> lista TUS composiciones
//   POST   /api/compositions      -> crea una composición nueva
//   PUT    /api/compositions/:id  -> actualiza una composición tuya
//   DELETE /api/compositions/:id  -> borra una composición tuya
//
//   Cambio 254 — Pistas grabadas (voz/instrumento), a R2 + D1:
//   POST   /api/tracks?compositionId=&section=&instrument=&label=&durationSec=
//                                  -> sube el audio (cuerpo crudo) y lo registra
//   GET    /api/tracks?compositionId=X -> lista tus pistas de esa composición
//   GET    /api/tracks/:id/file    -> sirve el audio real desde R2 (con sesión)
//   DELETE /api/tracks/:id         -> borra la pista (D1 + R2)

import { createAuth, TRUSTED_ORIGINS } from "./auth.js";
import { handleAuth } from "./puerta.js";
import { mailReady } from "./correo.js";
import { handleAI, monthStart, schema } from "./ai.js";
import { handleAccounts, isOwner } from "./cuentas.js";
import { handlePayNotice, handlePays } from "./planes.js";
import { handleLyrics } from "./oido.js";
import { handleVoice } from "./voz.js";
import { handleStage } from "./escenario.js";
import { handleReview } from "./revision.js";
import { handleMotor } from "./motor.js";
import { handleCloud } from "./nube.js";
import { listTracks, binTrack, eraseTrack } from "./grabaciones.js";
import { handleSplit } from "./separar.js";
import { handleStores } from "./tiendas.js";
import { handleEarnings } from "./ganancias.js";
import { handleOwners } from "./duenos.js";
import { handleMine, tidy } from "./cuenta.js";

function json(data, status = 200, request = null) {
  const origin = request ? request.headers.get("Origin") : null;
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": origin || "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Credentials": "true",
      "Vary": "Origin",
    },
  });
}

async function ensureSchema(env) {
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS songs (id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT, created_at INTEGER NOT NULL)"
  ).run();
  // Fase B: composiciones reales, una por usuario.
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS compositions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      author TEXT,
      genre TEXT,
      album_id TEXT,
      playlists TEXT,
      preview_audio_id TEXT,
      project TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      updated_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`
  ).run();
  // Cambio 235: agregar columna status a tablas existentes que no la tengan
  // (ALTER TABLE IF NOT EXISTS no existe en SQLite, así que ignoramos el error)
  try { await env.DB.prepare("ALTER TABLE compositions ADD COLUMN status TEXT NOT NULL DEFAULT 'draft'").run(); } catch(_) {}

  // Cambio 254: pistas grabadas (voz/instrumento) por sección — el audio
  // real vive en R2 (binding MEDIA); aquí solo la metadata + la llave R2.
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS tracks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      composition_id TEXT NOT NULL,
      section TEXT NOT NULL,
      instrument TEXT NOT NULL,
      label TEXT,
      r2_key TEXT NOT NULL,
      content_type TEXT,
      duration_sec INTEGER,
      created_at INTEGER NOT NULL
    )`
  ).run();
  // Lo que pesa cada grabación, para el espacio de Mi nube (src/nube.js). Las de antes quedan en NULL y se pesan solas.
  try { await env.DB.prepare("ALTER TABLE tracks ADD COLUMN size INTEGER").run(); } catch (_) {}
  // Una grabación que se borra queda 30 días en la papelera (src/grabaciones.js).
  try { await env.DB.prepare("ALTER TABLE tracks ADD COLUMN gone_at INTEGER").run(); } catch (_) {}
}

// Fase B: helper compartido — confirma que hay sesión activa, o corta con
// un 401 claro. Se usa en cada endpoint que necesita saber "de quién" son
// los datos.
async function requireSession(request, env) {
  const auth = createAuth(env, new URL(request.url).origin);
  const session = await auth.api.getSession({ headers: request.headers });
  return session; // null si no hay sesión
}

function rowToComposition(row) {
  return {
    id: row.id,
    title: row.title,
    author: row.author || "",
    genre: row.genre || "",
    albumId: row.album_id || null,
    playlists: row.playlists ? JSON.parse(row.playlists) : [],
    previewAudioId: row.preview_audio_id || null,
    project: row.project ? JSON.parse(row.project) : {},
    status: row.status || 'draft',
    updated: row.updated_at,
  };
}

function rowToTrack(row) {
  return {
    id: row.id,
    compositionId: row.composition_id,
    section: row.section,
    instrument: row.instrument,
    label: row.label || "",
    durationSec: row.duration_sec || 0,
    createdAt: row.created_at,
    // La app pide el audio real a este endpoint aparte (con sesión),
    // no se manda la llave interna de R2 al frontend.
    fileUrl: `/api/tracks/${row.id}/file`,
  };
}

export default {
  // Cada hora (wrangler.toml, [triggers]): borra los archivos que sobran de las cuentas cerradas. Sin cuentas cerradas no hace nada.
  async scheduled(event, env) { await tidy(env, Date.now()); },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return json({ ok: true }, 200, request);
    }

    if (url.pathname === "/") {
      return json({
        service: "Studio 936 — Escenario API",
        status: "vivo",
      }, 200, request);
    }

    if (url.pathname === "/api/health") {
      try {
        await ensureSchema(env);
        const { results } = await env.DB.prepare("SELECT COUNT(*) as total FROM songs").all();
        return json({
          ok: true,
          d1: "conectado",
          cancionesEnD1: results[0].total,
          r2: env.MEDIA ? "conectado" : "no configurado",
        }, 200, request);
      } catch (err) {
        return json({ ok: false, error: String(err) }, 500, request);
      }
    }

    if (url.pathname === "/api/songs" && request.method === "GET") {
      await ensureSchema(env);
      const { results } = await env.DB.prepare(
        "SELECT id, title, author, created_at FROM songs ORDER BY created_at DESC LIMIT 50"
      ).all();
      return json({ songs: results }, 200, request);
    }

    if (url.pathname === "/api/songs" && request.method === "POST") {
      if (!await requireSession(request, env)) return json({ error: "No autenticado." }, 401, request);
      await ensureSchema(env);
      let body;
      try { body = await request.json(); } catch (_) {
        return json({ error: "JSON inválido." }, 400, request);
      }
      if (!body.title) return json({ error: "Falta 'title'." }, 400, request);
      const id = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO songs (id, title, author, created_at) VALUES (?, ?, ?, ?)"
      ).bind(id, body.title, body.author || "", Date.now()).run();
      return json({ ok: true, id }, 200, request);
    }

    if (url.pathname.startsWith("/api/auth/")) {
      let made;
      try { made = await handleAuth(request, env, ctx); } catch (e) { console.error("Cuentas", e && e.name); made = new Response('{"code":"INTERNO"}', { status: 500, headers: { "Content-Type": "application/json" } }); }
      const response = new Response(made.body, made);
      const origin = request.headers.get("Origin");
      if (origin) {
        response.headers.set("Access-Control-Allow-Origin", origin);
        response.headers.set("Access-Control-Allow-Credentials", "true");
        response.headers.set("Vary", "Origin");
      }
      return response;
    }

    if (url.pathname === "/api/correo") return json({ ready: mailReady(env) }, 200, request);

    if (url.pathname === "/api/me") {
      const session = await requireSession(request, env);
      if (!session) return json({ error: "No autenticado." }, 401, request);
      return json({ user: session.user }, 200, request);
    }

    // La IA gasta dinero: solo desde la página del estudio y con sesión.
    if (["/api/ai", "/api/ai/letra", "/api/ai/voz"].includes(url.pathname)) {
      if (!TRUSTED_ORIGINS.includes(request.headers.get("Origin"))) return json({ error: "origen" }, 403, request);
      try {
        const session = await requireSession(request, env);
        const r = await (url.pathname === "/api/ai" ? handleAI : url.pathname === "/api/ai/voz" ? handleVoice : handleLyrics)(request, env, session && session.user);
        if (r.audio) { const o = json({}, 200, request); return new Response(r.audio, { headers: { ...Object.fromEntries(o.headers), "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } }); }
        return json(r.body, r.status, request);
      } catch (e) {
        console.error("IA", e && e.name);
        return json({ error: "interno" }, 500, request);
      }
    }

    // El aviso de pago lo manda Autopilot, no un navegador: no hay sesión ni origen, manda la firma.
    if (url.pathname === "/api/pagos/autopilot") {
      try { const r = await handlePayNotice(request, env); return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } }); }
      catch (e) { console.error("Pagos", e && e.name); return new Response('{"error":"interno"}', { status: 500, headers: { "Content-Type": "application/json" } }); }
    }

    // Lo de los dueños: solo desde la página del estudio y solo ellos.
    if (/^\/api\/duenos(\/|$)/.test(url.pathname)) {
      if (!TRUSTED_ORIGINS.includes(request.headers.get("Origin"))) return json({ error: "origen" }, 403, request);
      try {
        const session = await requireSession(request, env), r = await handleOwners(request, env, session && session.user);
        return json(r.body, r.status, request);
      } catch (e) {
        console.error("Dueños", e && e.name);
        return json({ error: "interno" }, 500, request);
      }
    }

    // Cuentas y permisos: solo desde la página del estudio y solo el dueño.
    if (url.pathname === "/api/cuentas" || url.pathname === "/api/cuentas/pagos") {
      if (!TRUSTED_ORIGINS.includes(request.headers.get("Origin"))) return json({ error: "origen" }, 403, request);
      try {
        const session = await requireSession(request, env), user = session && session.user;
        if (url.pathname === "/api/cuentas/pagos") { const r = !user ? { status: 401, body: { error: "sin_sesion" } } : !isOwner(env, user) ? { status: 403, body: { error: "solo_dueno" } } : await handlePays(request, env, user); return json(r.body, r.status, request); }
        const r = await handleAccounts(request, env, user, { since: monthStart(Date.now()), schema });
        return json(r.body, r.status, request);
      } catch (e) {
        console.error("Cuentas", e && e.name);
        return json({ error: "interno" }, 500, request);
      }
    }

    // Mi cuenta: lo que aceptó, y borrarla.
    if (/^\/api\/cuenta(\/|$)/.test(url.pathname)) {
      if (!TRUSTED_ORIGINS.includes(request.headers.get("Origin"))) return json({ error: "origen" }, 403, request);
      try {
        const session = await requireSession(request, env), r = await handleMine(request, env, session && session.user);
        return json(r.body, r.status, request);
      } catch (e) {
        console.error("Cuenta", e && e.name);
        return json({ error: "interno" }, 500, request);
      }
    }

    // Mi nube es privada: solo responde a la página del estudio, también al leer.
    if (/^\/api\/nube(\/|$)/.test(url.pathname)) {
      if (!TRUSTED_ORIGINS.includes(request.headers.get("Origin"))) return json({ error: "origen" }, 403, request);
      try {
        await ensureSchema(env); const session = await requireSession(request, env), r = await handleCloud(request, env, session && session.user), h = new Headers(json({}, 200, request).headers);
        if ("stream" in r) for (const [k, v] of Object.entries(r.headers)) h.set(k, v);
        return new Response("stream" in r ? r.stream : JSON.stringify(r.body), { status: r.status, headers: h });
      } catch (e) {
        console.error("Mi nube", e && e.name);
        return json({ error: "interno" }, 500, request);
      }
    }

    // El Escenario, la revisión, el motor profesional, separar canales y las tiendas. Escribir, solo desde la página del estudio; leer lo público del Escenario no pide cuenta.
    const part = /^\/api\/(motor|revision|separar|tiendas|ganancias|escenario)(\/|$)/.exec(url.pathname)?.[1];
    if (part) {
      if (request.method !== "GET" && !TRUSTED_ORIGINS.includes(request.headers.get("Origin"))) return json({ error: "origen" }, 403, request);
      try {
        const session = await requireSession(request, env), handle = { motor: handleMotor, revision: handleReview, separar: handleSplit, tiendas: handleStores, ganancias: handleEarnings, escenario: handleStage }[part], r = await handle(request, env, session && session.user);
        if (!("stream" in r)) return json(r.body, r.status, request);
        const h = new Headers(r.headers); h.set("Access-Control-Allow-Origin", request.headers.get("Origin") || "*"); h.set("Access-Control-Allow-Credentials", "true"); h.set("Vary", "Origin");
        return new Response(r.stream, { status: r.status, headers: h });
      } catch (e) {
        console.error(part, e && e.name);
        return json({ error: "interno" }, 500, request);
      }
    }

    // -----------------------------------------------------------------
    // Fase B: Composiciones — todas requieren sesión activa
    // -----------------------------------------------------------------
    if (url.pathname === "/api/compositions" && request.method === "GET") {
      await ensureSchema(env);
      const session = await requireSession(request, env);
      if (!session) return json({ error: "No autenticado." }, 401, request);
      const { results } = await env.DB.prepare(
        "SELECT * FROM compositions WHERE user_id = ? ORDER BY updated_at DESC"
      ).bind(session.user.id).all();
      return json({ compositions: results.map(rowToComposition) }, 200, request);
    }

    if (url.pathname === "/api/compositions" && request.method === "POST") {
      await ensureSchema(env);
      const session = await requireSession(request, env);
      if (!session) return json({ error: "No autenticado." }, 401, request);
      let body;
      try { body = await request.json(); } catch (_) {
        return json({ error: "JSON inválido." }, 400, request);
      }
      if (!body.title) return json({ error: "Falta 'title'." }, 400, request);
      const id = body.id || crypto.randomUUID();
      const now = Date.now();
      await env.DB.prepare(
        `INSERT INTO compositions
          (id, user_id, title, author, genre, album_id, playlists, preview_audio_id, project, status, updated_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        id, session.user.id, body.title, body.author || "", body.genre || "",
        body.albumId || null, JSON.stringify(body.playlists || []),
        body.previewAudioId || null, JSON.stringify(body.project || {}),
        body.status || 'draft', now, now
      ).run();
      return json({ ok: true, id, updated: now }, 200, request);
    }

    if (url.pathname.startsWith("/api/compositions/") && request.method === "PUT") {
      await ensureSchema(env);
      const session = await requireSession(request, env);
      if (!session) return json({ error: "No autenticado." }, 401, request);
      const id = url.pathname.split("/").pop();
      let body;
      try { body = await request.json(); } catch (_) {
        return json({ error: "JSON inválido." }, 400, request);
      }
      // base: la versión sobre la que trabajó este equipo. Si otro la cambió mientras tanto, no se pisa: se avisa, y el estudio junta o deja las dos.
      // Un estudio de antes no la manda y guarda como siempre.
      const base = Number(url.searchParams.get("base")) || 0, now = Date.now();
      // Solo se actualiza si la composición es tuya (user_id coincide).
      const result = await env.DB.prepare(
        `UPDATE compositions SET
           title = ?, author = ?, genre = ?, album_id = ?, playlists = ?,
           preview_audio_id = ?, project = ?, status = ?, updated_at = MAX(?, updated_at + 1)
         WHERE id = ? AND user_id = ? AND (? = 0 OR updated_at = ?) RETURNING updated_at`
      ).bind(
        body.title, body.author || "", body.genre || "", body.albumId || null,
        JSON.stringify(body.playlists || []), body.previewAudioId || null,
        JSON.stringify(body.project || {}), body.status || 'draft',
        now, id, session.user.id, base, base
      ).first();
      if (!result) {
        const there = base && await env.DB.prepare("SELECT 1 AS si FROM compositions WHERE id = ? AND user_id = ?").bind(id, session.user.id).first();
        return there ? json({ error: "cambio" }, 409, request) : json({ error: "No encontrada, o no es tuya." }, 404, request);
      }
      return json({ ok: true, updated: result.updated_at }, 200, request);
    }

    if (url.pathname.startsWith("/api/compositions/") && request.method === "DELETE") {
      await ensureSchema(env);
      const session = await requireSession(request, env);
      if (!session) return json({ error: "No autenticado." }, 401, request);
      const id = url.pathname.split("/").pop();
      const result = await env.DB.prepare(
        "DELETE FROM compositions WHERE id = ? AND user_id = ?"
      ).bind(id, session.user.id).run();
      if (result.meta.changes === 0) {
        return json({ error: "No encontrada, o no es tuya." }, 404, request);
      }
      return json({ ok: true }, 200, request);
    }

    // -----------------------------------------------------------------
    // Cambio 254: Pistas grabadas (voz/instrumento) — audio real en R2,
    // metadata en D1. Todas requieren sesión activa.
    // -----------------------------------------------------------------
    if (url.pathname === "/api/tracks" && request.method === "POST") {
      await ensureSchema(env);
      const session = await requireSession(request, env);
      if (!session) return json({ error: "No autenticado." }, 401, request);
      if (!env.MEDIA) return json({ error: "R2 no configurado en este Worker." }, 500, request);

      const compositionId = url.searchParams.get("compositionId") || "";
      const section = url.searchParams.get("section") || "";
      const instrument = url.searchParams.get("instrument") || "otro";
      const label = url.searchParams.get("label") || "";
      const durationSec = parseInt(url.searchParams.get("durationSec") || "0", 10) || 0;
      if (!compositionId || !section) {
        return json({ error: "Faltan 'compositionId' o 'section'." }, 400, request);
      }

      const audioBuffer = await request.arrayBuffer();
      if (!audioBuffer || audioBuffer.byteLength === 0) {
        return json({ error: "Cuerpo de audio vacío." }, 400, request);
      }
      // Límite honesto: 25 MB por toma (una toma vocal/instrumento de
      // varios minutos cabe de sobra; esto evita que un error del
      // navegador mande un archivo gigante sin querer).
      if (audioBuffer.byteLength > 25 * 1024 * 1024) {
        return json({ error: "Archivo de audio demasiado grande (máximo 25 MB por toma)." }, 413, request);
      }

      const contentType = request.headers.get("Content-Type") || "audio/webm";
      const id = crypto.randomUUID();
      const r2Key = `tracks/${session.user.id}/${compositionId}/${section}/${id}`;

      await env.MEDIA.put(r2Key, audioBuffer, {
        httpMetadata: { contentType },
      });

      const now = Date.now();
      await env.DB.prepare(
        `INSERT INTO tracks
          (id, user_id, composition_id, section, instrument, label, r2_key, content_type, duration_sec, created_at, size)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        id, session.user.id, compositionId, section, instrument, label,
        r2Key, contentType, durationSec, now, audioBuffer.byteLength
      ).run();

      return json({ ok: true, id, fileUrl: `/api/tracks/${id}/file` }, 200, request);
    }

    if (url.pathname === "/api/tracks" && request.method === "GET") {
      await ensureSchema(env);
      const session = await requireSession(request, env);
      if (!session) return json({ error: "No autenticado." }, 401, request);
      const compositionId = url.searchParams.get("compositionId") || "";
      // Sin canción: todas las de la cuenta, para que el estudio confirme que de verdad llegaron y para la papelera.
      if (!compositionId) return json({ tracks: await listTracks(env.DB, session.user.id), days: 30 }, 200, request);
      const { results } = await env.DB.prepare(
        "SELECT * FROM tracks WHERE user_id = ? AND composition_id = ? AND gone_at IS NULL ORDER BY created_at ASC"
      ).bind(session.user.id, compositionId).all();
      return json({ tracks: results.map(rowToTrack) }, 200, request);
    }

    if (url.pathname.startsWith("/api/tracks/") && url.pathname.endsWith("/file") && request.method === "GET") {
      await ensureSchema(env);
      const session = await requireSession(request, env);
      if (!session) return json({ error: "No autenticado." }, 401, request);
      if (!env.MEDIA) return json({ error: "R2 no configurado en este Worker." }, 500, request);
      const id = url.pathname.split("/")[3]; // /api/tracks/:id/file
      const row = await env.DB.prepare(
        "SELECT * FROM tracks WHERE id = ? AND user_id = ?"
      ).bind(id, session.user.id).first();
      if (!row) return json({ error: "No encontrada, o no es tuya." }, 404, request);
      const object = await env.MEDIA.get(row.r2_key);
      if (!object) return json({ error: "El audio ya no está en R2." }, 404, request);
      const origin = request.headers.get("Origin");
      return new Response(object.body, {
        status: 200,
        headers: {
          "Content-Type": row.content_type || "audio/webm",
          "Access-Control-Allow-Origin": origin || "*",
          "Access-Control-Allow-Credentials": "true",
          "Vary": "Origin",
        },
      });
    }

    if (url.pathname.startsWith("/api/tracks/") && request.method === "DELETE") {
      await ensureSchema(env);
      const session = await requireSession(request, env);
      if (!session) return json({ error: "No autenticado." }, 401, request);
      const id = url.pathname.split("/")[3]; // /api/tracks/:id
      // A la papelera: otro equipo, una copia de la canción o «Deshacer» todavía la pueden necesitar. Con ya=1, para siempre, si ninguna canción la usa.
      const r = url.searchParams.get("ya") === "1" ? await eraseTrack(env, session.user.id, id) : await binTrack(env.DB, session.user.id, id, Date.now());
      return json(r.body, r.status, request);
    }

    if (/^\/api\/tracks\/[^/]+\/vuelve$/.test(url.pathname) && request.method === "POST") {
      await ensureSchema(env);
      const session = await requireSession(request, env);
      if (!session) return json({ error: "No autenticado." }, 401, request);
      const r = await env.DB.prepare("UPDATE tracks SET gone_at = NULL WHERE id = ? AND user_id = ?").bind(url.pathname.split("/")[3], session.user.id).run();
      return r.meta.changes ? json({ ok: true }, 200, request) : json({ error: "no_esta" }, 404, request);
    }

    return json({ error: "No encontrado." }, 404, request);
  },
};
