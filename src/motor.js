// Studio 936 — El motor profesional del Estudio: máster en internet, con costo (RoEx, https://tonn.roexaudio.com). La clave solo vive aquí.
//
//   Con sesión:
//   GET  /api/motor                       -> { ready, pay }: si hay clave, y si esta persona puede pedir la completa
//   POST /api/motor/muestra?inicio=&estilo=&fuerza=  -> recibe la mezcla (WAV) y pide la muestra. { id }
//   GET  /api/motor/:id                   -> { state: espera | lista | mal, at }
//   GET  /api/motor/:id/muestra           -> 30 segundos del máster
//   POST /api/motor/:id/completa          -> la versión completa: gasta saldo, una sola vez. Solo el dueño, hasta que haya cobros
//   GET  /api/motor/:id/completa          -> el archivo, ya guardado en R2
//
// La muestra no gasta saldo, pero RoEx pide tener algo. Lo completo cuesta 220 créditos (cerca de 2,20 dólares), con tope por mes.
// A RoEx no le llega quién es la persona ni cómo se llama la canción.
import { isOwner } from "./cuentas.js";
import { code, giveFile } from "./escenario.js";
import { wavInfo } from "./revision.js";
import { monthStart } from "./ai.js";
import { settings } from "./ajustes.js";

const BASE = "https://tonn.roexaudio.com", DAY = 864e5, ID = /^[A-Za-z0-9_-]{16,24}$/, WAIT = 10 * 60e3;
export const TOPS = { size: 95 * 1024 * 1024, day: 6, all: 60, month: 30, keep: 30 * DAY };
const STYLES = ["ROCK_INDIE", "POP", "ACOUSTIC", "HIPHOP_GRIME", "ELECTRONIC", "REGGAE_DUB", "ORCHESTRAL", "METAL", "OTHER"], LOUD = ["LOW", "MEDIUM", "HIGH"];
const no = (status, error) => ({ status, body: { error } }), ok = (body) => ({ status: 200, body }), pick = (v, all, d) => (all.includes(v) ? v : d);
const TABLE = `CREATE TABLE IF NOT EXISTS motor_jobs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, task TEXT, state TEXT NOT NULL DEFAULT 'espera', at REAL NOT NULL DEFAULT 0, sample_url TEXT,
  full_state TEXT NOT NULL DEFAULT '', full_at INTEGER NOT NULL DEFAULT 0, full_url TEXT, full_key TEXT, full_size INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`;

/** Cuántos másteres completos se han pagado desde ese momento. */
export async function masters(db, since) { await db.prepare(TABLE).run(); return (await db.prepare("SELECT COUNT(*) AS n FROM motor_jobs WHERE full_url IS NOT NULL AND full_at >= ?").bind(since).first()).n; }

export async function handleMotor(request, env, user, deps = {}) {
  try { return await route(request, env, user, deps.now ? deps.now() : Date.now(), deps.fetch || fetch); } catch (e) { if (e && e.motor) return no(e.status || 502, e.motor); throw e; }
}
export const web = (u) => { try { return new URL(u).protocol === "https:" ? u : null; } catch (_) { return null; } };
async function ask(env, get, path, data) {
  let r; try { r = await get(BASE + path, { method: "POST", headers: { "Content-Type": "application/json", "X-API-Key": env.STUDIO_ROEX_API_KEY }, body: JSON.stringify(data), signal: AbortSignal.timeout(60000) }); } catch (_) { throw { motor: "red" }; }
  if (r.status === 202) return null; if (r.ok) return r.json().catch(() => { throw { motor: "motor" }; }); console.error("Motor", path, r.status); throw { motor: r.status === 402 ? "saldo" : r.status === 401 || r.status === 403 ? "sin_motor" : r.status === 429 ? "limite" : "motor" };
}
// Mira el comienzo sin guardar el archivo en memoria: si no es un WAV de verdad, no sale de aquí.
export async function peek(stream, size, tell) {
  const r = stream.getReader(), got = []; let n = 0; while (n < 4096 && n < size) { const { done, value } = await r.read(); if (done) break; got.push(value); n += value.length; }
  const head = new Uint8Array(n); let at = 0; for (const x of got) { head.set(x, at); at += x.length; } const info = wavInfo(head); if (!info) { r.cancel().catch(() => {}); return null; } tell?.(info);
  const all = new ReadableStream({ start(c) { c.enqueue(head); }, async pull(c) { const { done, value } = await r.read(); if (done) c.close(); else c.enqueue(value); }, cancel: (why) => r.cancel(why) });
  return typeof FixedLengthStream === "function" ? all.pipeThrough(new FixedLengthStream(size)) : all; // el almacén de RoEx pide saber el tamaño
}

async function route(request, env, user, now, get) {
  if (!user) return no(401, "sin_sesion"); const db = env.DB, url = new URL(request.url), [id, sub] = url.pathname.split("/").slice(3), way = request.method, keyed = !!env.STUDIO_ROEX_API_KEY, ready = keyed && (await settings(db)).prendidas.master, pay = isOwner(env, user);
  if (!id) return way === "GET" ? ok({ ready, pay }) : no(405, "metodo"); if (!keyed || (!ready && id === "muestra")) return no(503, "sin_motor"); await db.prepare(TABLE).run();

  if (id === "muestra") {
    if (way !== "POST") return no(405, "metodo"); const size = Number(request.headers.get("content-length")); if (!(size > 1000) || !request.body) return no(400, "archivo"); if (size > TOPS.size) return no(413, "muy_grande");
    const q = url.searchParams, at = Math.max(0, Math.min(1800, Number(q.get("inicio")) || 0)), n = code();
    // El cupo se aparta de una vez: dos pedidos al tiempo no se lo saltan.
    const r = await db.prepare("INSERT INTO motor_jobs (id, user_id, at, created_at) SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM motor_jobs WHERE user_id = ?2 AND created_at > ?5) < ?6 AND (SELECT COUNT(*) FROM motor_jobs WHERE created_at > ?5) < ?7").bind(n, user.id, at, now, now - DAY, TOPS.day, TOPS.all).run(); if (!r.meta.changes) return no(429, "limite");
    const drop = () => db.prepare("DELETE FROM motor_jobs WHERE id = ?").bind(n).run();
    try {
      const mix = await peek(request.body, size); if (!mix) { await drop(); return no(400, "archivo"); }
      const up = await ask(env, get, "/upload", { filename: "mezcla.wav", contentType: "audio/wav" }), to = web(up?.signed_url), from = web(up?.readable_url); if (!to || !from) throw { motor: "motor" };
      const s = await get(to, { method: "PUT", headers: { "Content-Type": "audio/wav" }, body: mix, duplex: "half" }); if (!s.ok) throw { motor: "motor" };
      const t = await ask(env, get, "/masteringpreview", { masteringData: { trackData: [{ trackURL: from }], musicalStyle: pick(q.get("estilo"), STYLES, "OTHER"), desiredLoudness: pick(q.get("fuerza"), LOUD, "MEDIUM"), sampleRate: "44100", forcedLoudness: true, forcedLoudnessInLUFS: -14, previewStartTime: at } });
      if (!t?.mastering_task_id) throw { motor: "motor" }; await db.prepare("UPDATE motor_jobs SET task = ? WHERE id = ?").bind(String(t.mastering_task_id), n).run();
    } catch (e) { await drop(); throw e; }
    const { results } = await db.prepare("SELECT id, full_key FROM motor_jobs WHERE user_id = ? AND full_key IS NOT NULL AND created_at < ? LIMIT 20").bind(user.id, now - TOPS.keep).all(); for (const o of results) { await env.MEDIA.delete(o.full_key); await db.prepare("UPDATE motor_jobs SET full_key = NULL, full_state = 'vieja' WHERE id = ?").bind(o.id).run(); }
    return ok({ id: n });
  }

  if (!ID.test(id)) return no(404, "no_esta"); const j = await db.prepare("SELECT * FROM motor_jobs WHERE id = ? AND user_id = ?").bind(id, user.id).first(); if (!j || !j.task) return no(404, "no_esta"); const task = { masteringData: { masteringTaskId: j.task } };
  if (!sub) {
    if (way !== "GET") return no(405, "metodo"); if (j.state !== "espera") return ok({ state: j.state, at: j.at }); if (now - j.created_at > 30 * 60e3) { await db.prepare("UPDATE motor_jobs SET state = 'mal' WHERE id = ?").bind(id).run(); return ok({ state: "mal", at: j.at }); }
    const d = (await ask(env, get, "/retrievepreviewmaster", task))?.previewMasterTaskResults, u = web(d?.download_url_mastered_preview); if (!u) return ok({ state: "espera", at: j.at });
    const at = Number(d.preview_start_time) >= 0 ? Number(d.preview_start_time) : j.at; await db.prepare("UPDATE motor_jobs SET state = 'lista', at = ?, sample_url = ? WHERE id = ?").bind(at, u, id).run(); return ok({ state: "lista", at });
  }
  if (sub === "muestra" && way === "GET") {
    if (!j.sample_url) return no(409, "espera"); const r = await get(j.sample_url); if (!r.ok) return no(502, "motor"); return { status: 200, stream: r.body, headers: { "Content-Type": "audio/wav", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" } };
  }
  if (sub !== "completa") return no(404, "no_esta");
  if (way === "GET") return j.full_key ? giveFile(env, request, j.full_key, "audio/wav", j.full_size) : no(409, "espera");
  if (way !== "POST") return no(405, "metodo"); if (!pay) return no(402, "cobros"); if (j.full_key) return ok({ state: "lista" }); if (j.state !== "lista") return no(409, "espera"); if (!ready && !j.full_url) return no(503, "sin_motor"); // apagado, solo se termina lo ya pagado
  // Solo un pedido a la vez, y con cupo del mes: así un doble clic no se cobra dos veces.
  const mine = await db.prepare("UPDATE motor_jobs SET full_state = 'pide', full_at = ?1 WHERE id = ?2 AND (full_state IN ('', 'cobrada') OR (full_state = 'pide' AND full_at < ?3)) AND (full_url IS NOT NULL OR (SELECT COUNT(*) FROM motor_jobs WHERE full_url IS NOT NULL AND full_at >= ?4) < ?5)").bind(now, id, now - WAIT, monthStart(now), TOPS.month).run();
  if (!mine.meta.changes) { const w = await db.prepare("SELECT full_state FROM motor_jobs WHERE id = ?").bind(id).first(); return w.full_state === "pide" ? ok({ state: "espera" }) : no(409, w.full_state === "vieja" ? "no_esta" : "tope"); }
  const back = (s) => db.prepare("UPDATE motor_jobs SET full_state = ? WHERE id = ?").bind(s, id).run(); let link = j.full_url;
  try {
    if (!link) { const d = (await ask(env, get, "/retrievefinalmaster", task))?.finalMasterTaskResults; link = web(d?.download_url_mastered); if (!link) { await back(""); return ok({ state: "espera" }); } await db.prepare("UPDATE motor_jobs SET full_url = ? WHERE id = ?").bind(link, id).run(); } // ya se pagó: si algo falla después, se baja de aquí sin volver a pagar
    const r = await get(link); if (!r.ok) throw { motor: "motor" }; const file = await r.arrayBuffer(); if (file.byteLength > 2 * TOPS.size || file.byteLength < 1000) throw { motor: "motor" };
    const key = "motor/" + id + ".wav"; await env.MEDIA.put(key, file, { httpMetadata: { contentType: "audio/wav" } }); await db.prepare("UPDATE motor_jobs SET full_state = 'lista', full_key = ?, full_size = ? WHERE id = ?").bind(key, file.byteLength, id).run(); return ok({ state: "lista" });
  } catch (e) { await back(link ? "cobrada" : ""); throw e; }
}
