// Studio 936 — Separar una canción en sus canales, en internet: con licencia para vender y con costo (Music AI, la empresa de Moises). La clave solo vive aquí.
//
//   Con sesión y permiso (accessOf, en src/cuentas.js):
//   GET    /api/separar                  -> { ready, songs: { used, limit } }
//   POST   /api/separar?huella=          -> recibe la canción (WAV estéreo de 16 o 24 bits) y la manda a separar. { id }
//   GET    /api/separar/:id              -> { state: espera | lista | mal, canales: [rol, …] }
//   GET    /api/separar/:id/:n           -> el sonido del canal número n
//   DELETE /api/separar/:id              -> ya se bajó todo: se borra también allá
//
// Sin STUDIO_MUSICAI_API_KEY esto está apagado y el estudio separa como antes, en el equipo de cada quien (solo dueños y equipo).
// Cuesta 0,07 dólares por minuto y por canal (music.ai/pricing). Se aparta antes de gastar: cupo de canciones de la cuenta y tope de dinero del mes.
// Una canción que falla no le cuesta a la persona. La misma canción (huella) pedida otra vez antes de dos días no se vuelve a pagar.
// A Music AI no le llega quién es la persona ni cómo se llama la canción.
//
// STUDIO_MUSICAI_WORKFLOW (variable, no es secreto): el flujo de la cuenta de Music AI que separa en voz, batería, bajo, guitarra y lo demás.
import { accessOf, licensed } from "./cuentas.js";
import { settings } from "./ajustes.js";
import { code } from "./escenario.js";
import { peek, web } from "./motor.js";
import { monthStart, schema } from "./ai.js";

const BASE = "https://api.music.ai/v1", FLOW = "music-ai/stems-vocals-drums-bass-guitar-other", ID = /^[A-Za-z0-9_-]{16,24}$/, HEX = /^[a-f0-9]{64}$/;
export const TOPS = { size: 95 * 1024 * 1024, min: 5, wait: 45 * 60e3, keep: 40 * 36e5, channels: 5 };
export const MICRO_PER_MINUTE = 70000; // por cada canal
const no = (status, error) => ({ status, body: { error } }), ok = (body) => ({ status: 200, body });
const TABLE = `CREATE TABLE IF NOT EXISTS separar_jobs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, print TEXT, seconds INTEGER NOT NULL, job TEXT, state TEXT NOT NULL DEFAULT 'espera', channels TEXT, created_at INTEGER NOT NULL)`;
// Cómo llama Music AI a cada canal y cómo lo llama el estudio. Lo que no se reconoce es «otros».
const ROLES = [[/vocal|voice/, "voz"], [/drum/, "bateria"], [/bass/, "bajo"], [/guitar/, "guitarra"], [/piano|key/, "piano"], [/string/, "cuerdas"], [/wind|brass/, "vientos"]];
export const roleOf = (k) => (ROLES.find(([r]) => r.test(k.toLowerCase())) || [0, /accompan|instrumental/i.test(k) ? "musica" : "otros"])[1];
/** Los canales de una respuesta, siempre en el mismo orden: [[nombre, dirección], …]. */
const outputs = (result) => Object.entries(result && typeof result === "object" ? result : {}).filter(([, u]) => typeof u === "string" && web(u)).sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, 16);

export async function handleSplit(request, env, user, deps = {}) {
  try { return await route(request, env, user, deps.now ? deps.now() : Date.now(), deps.fetch || fetch); } catch (e) { if (e && e.split) return no(502, e.split); throw e; }
}
async function ask(env, get, way, path, data) {
  let r; try { r = await get(BASE + path, { method: way, headers: { Authorization: env.STUDIO_MUSICAI_API_KEY, ...(data ? { "Content-Type": "application/json" } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}), signal: AbortSignal.timeout(30000) }); } catch (_) { throw { split: "red" }; }
  if (r.ok) return r.json().catch(() => { throw { split: "motor" }; });
  console.error("Separar", way, path.split("/")[1], r.status); throw { refused: true, status: r.status, split: r.status === 402 ? "saldo" : r.status === 401 || r.status === 403 ? "sin_motor" : r.status === 422 ? "flujo" : r.status === 429 ? "limite" : "motor" };
}
/** La prueba de «Conexiones»: pregunta de quién es la clave. No cuesta. */
export const probeSplit = async (env, get) => { await ask(env, get, "GET", "/application"); };

const USED = "(SELECT COUNT(*) FROM ai_usage WHERE user_id = ?2 AND task = 'separar' AND status IN ('pidiendo', 'listo') AND created_at >= ?6)", SPENT = "(SELECT COALESCE(SUM(cost_micro), 0) FROM ai_usage WHERE created_at >= ?6)";
export const songsUsed = async (db, user, since) => (await db.prepare("SELECT COUNT(*) AS n FROM ai_usage WHERE user_id = ? AND task = 'separar' AND status IN ('pidiendo', 'listo') AND created_at >= ?").bind(user, since).first()).n;

async function route(request, env, user, now, get) {
  if (!user) return no(401, "sin_sesion"); const may = await accessOf(env, user, now); if (!may.canales) return no(403, "sin_plan");
  const db = env.DB, url = new URL(request.url), [id, sub] = url.pathname.split("/").slice(3), way = request.method, since = monthStart(now), set = await settings(db), on = licensed(env) && set.prendidas.separar;
  await schema(db); await db.prepare(TABLE).run();
  if (!id && way === "GET") return ok({ ready: on, songs: { used: await songsUsed(db, user.id, since), limit: may.songs } });
  if (!licensed(env)) return no(503, "sin_motor");

  if (!id) {
    if (way !== "POST") return no(405, "metodo"); if (!set.prendidas.separar) return no(503, "apagada");
    const size = Number(request.headers.get("content-length")), print = url.searchParams.get("huella") || ""; if (!(size > 1000) || !request.body) return no(400, "archivo"); if (size > TOPS.size) return no(413, "muy_larga"); if (print && !HEX.test(print)) return no(400, "pedido");
    const had = print && await db.prepare("SELECT id FROM separar_jobs WHERE user_id = ? AND print = ? AND state IN ('espera', 'lista') AND job IS NOT NULL AND created_at > ? ORDER BY created_at DESC LIMIT 1").bind(user.id, print, now - TOPS.keep).first();
    if (had) { await request.body.cancel().catch(() => {}); return ok({ id: had.id, again: true }); }
    let info = null; const mix = await peek(request.body, size, (x) => (info = x)); if (!mix) return no(400, "archivo");
    const stop = (r) => { mix.cancel().catch(() => {}); return r; }, seconds = Math.ceil((size - 44) / (info.rate * info.bits / 4)); if (seconds < TOPS.min) return stop(no(400, "muy_corta"));
    const n = code(), cost = Math.ceil(seconds / 60 * TOPS.channels * MICRO_PER_MINUTE);
    // Se aparta de una vez, en una sola instrucción: dos pedidos al tiempo no se saltan ni el cupo ni el tope.
    const r = await db.prepare(`INSERT INTO ai_usage (id, user_id, task, status, provider, in_tokens, credits, cost_micro, created_at) SELECT ?1, ?2, 'separar', 'pidiendo', 'musicai', ?3, 0, ?4, ?5 WHERE ${USED} < ?7 AND ${SPENT} + ?4 <= ?8`).bind(n, user.id, seconds, cost, now, since, may.songs, set.tope).run();
    if (!r.meta.changes) return stop(no(429, await songsUsed(db, user.id, since) >= may.songs ? "sin_canciones" : "tope_estudio"));
    const end = (status, spent) => db.prepare("UPDATE ai_usage SET status = ?, cost_micro = ? WHERE id = ?").bind(status, spent, n).run(); let sent = false;
    try {
      await db.prepare("INSERT INTO separar_jobs (id, user_id, print, seconds, created_at) VALUES (?, ?, ?, ?, ?)").bind(n, user.id, print || null, seconds, now).run();
      const up = await ask(env, get, "GET", "/upload"), to = web(up?.uploadUrl), from = web(up?.downloadUrl); if (!to || !from) throw { split: "motor" };
      let s; try { s = await get(to, { method: "PUT", headers: { "Content-Type": "audio/wav" }, body: mix, duplex: "half" }); } catch (_) { throw { split: "red" }; } if (!s.ok) throw { split: "motor" };
      sent = true; const j = await ask(env, get, "POST", "/job", { name: "s936-" + n, workflow: env.STUDIO_MUSICAI_WORKFLOW || FLOW, params: { inputUrl: from } }); if (!/^[\w-]{1,80}$/.test(j?.id || "")) throw { split: "motor" };
      await db.prepare("UPDATE separar_jobs SET job = ? WHERE id = ?").bind(j.id, n).run(); await end("listo", cost); return ok({ id: n });
    } catch (e) { mix.cancel().catch(() => {}); await db.prepare("UPDATE separar_jobs SET state = 'mal' WHERE id = ?").bind(n).run(); await end("fallo", sent && !e?.refused ? cost : 0); throw e; } // si se pidió y no hubo respuesta, pudo haber cobrado: eso sí cuenta en el tope
  }

  if (!ID.test(id)) return no(404, "no_esta"); const j = await db.prepare("SELECT * FROM separar_jobs WHERE id = ? AND user_id = ? AND created_at > ?").bind(id, user.id, now - TOPS.keep).first(); if (!j || j.state === "cerrada" || (!j.job && j.state !== "mal")) return no(404, "no_esta");
  const bad = async () => { await db.prepare("UPDATE separar_jobs SET state = 'mal' WHERE id = ?").bind(id).run(); await db.prepare("UPDATE ai_usage SET status = 'fallo' WHERE id = ?").bind(id).run(); return ok({ state: "mal" }); };
  const state = () => ok({ state: "lista", canales: JSON.parse(j.channels).map(roleOf) });
  if (!sub && way === "DELETE") { if (j.state !== "lista") return no(409, "espera"); await db.prepare("UPDATE separar_jobs SET state = 'cerrada' WHERE id = ?").bind(id).run(); await ask(env, get, "DELETE", "/job/" + j.job).catch(() => {}); return ok({ ok: true }); } // si no se pudo borrar allá, se vence solo a las 48 horas
  if (way !== "GET") return no(405, "metodo");
  if (!sub) {
    if (j.state === "mal") return ok({ state: "mal" }); if (j.state === "lista") return state();
    const d = await ask(env, get, "GET", "/job/" + j.job); if (d?.status === "FAILED") { console.error("Separar", String(d.error?.code || "").slice(0, 40)); return bad(); }
    if (d?.status !== "SUCCEEDED") return now - j.created_at > TOPS.wait ? bad() : ok({ state: "espera" });
    const all = outputs(d.result).map(([k]) => k); if (!all.length) return bad();
    j.channels = JSON.stringify(all); await db.prepare("UPDATE separar_jobs SET state = 'lista', channels = ? WHERE id = ?").bind(j.channels, id).run();
    await db.prepare("UPDATE ai_usage SET cost_micro = ? WHERE id = ?").bind(Math.ceil(j.seconds / 60 * all.length * MICRO_PER_MINUTE), id).run(); return state();
  }
  if (j.state !== "lista") return no(409, "espera"); const name = JSON.parse(j.channels)[/^\d{1,2}$/.test(sub) ? Number(sub) : -1]; if (!name) return no(404, "no_esta");
  const d = await ask(env, get, "GET", "/job/" + j.job), from = outputs(d?.result).find(([k]) => k === name); if (!from) return no(502, "motor"); // las direcciones se piden cada vez, porque se vencen
  let r; try { r = await get(from[1]); } catch (_) { throw { split: "red" }; } if (!r.ok) return no(502, "motor");
  return { status: 200, stream: r.body, headers: { "Content-Type": "audio/wav", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" } };
}
