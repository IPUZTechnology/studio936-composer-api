// Studio 936 — La voz de Calíope: de su texto a un audio.
//
//   POST /api/ai/voz  { texto, lang: "es" | "en", voz: "clara" | "serena" | "calida" }  -> audio/mpeg
//
// Usa Aura 2 en Workers AI, en la misma cuenta de Cloudflare: no necesita otra clave.
// Cuesta por letra, así que gasta créditos y cuenta en el tope de dinero del estudio, igual que una respuesta.
// Ni el texto ni el audio se guardan o se escriben en los registros.
import { accessOf } from "./cuentas.js";
import { CREDIT_MICRO, monthStart, schema } from "./ai.js";
import { settings } from "./ajustes.js";

const MICRO_PER_CHAR = 30;                // 0,03 dólares por cada mil letras
const MAX_CHARS = 700, PER_MINUTE = 20;
export const VOCES = { clara: { es: "celeste", en: "hera" }, serena: { es: "selena", en: "cordelia" }, calida: { es: "estrella", en: "phoebe" } };

/** Atiende /api/ai/voz. Devuelve { status, body } o { status, audio }. */
export async function handleVoice(request, env, user, deps = {}) {
  const now = deps.now ? deps.now() : Date.now(), since = monthStart(now);
  if (!user) return { status: 401, body: { error: "sin_sesion" } };
  if (request.method !== "POST") return { status: 405, body: { error: "metodo" } };
  const may = await accessOf(env, user, now);
  if (!may.ia) return { status: 403, body: { error: "sin_plan" } };
  const S = await settings(env.DB); if (!S.prendidas.caliope) return { status: 503, body: { error: "apagada" } };
  if (!env.AI) return { status: 503, body: { error: "sin_clave" } };
  let b; try { b = await request.json(); } catch (_) { return { status: 400, body: { error: "pedido" } }; }
  const texto = typeof b?.texto === "string" ? b.texto.replace(/\s+/g, " ").trim() : "", voz = b?.voz ?? "clara", lang = b?.lang ?? "es";
  if (!texto || typeof voz !== "string" || !Object.hasOwn(VOCES, voz) || (lang !== "es" && lang !== "en")) return { status: 400, body: { error: "pedido" } };
  if (texto.length > MAX_CHARS) return { status: 413, body: { error: "muy_largo" } };

  await schema(env.DB);
  const id = crypto.randomUUID(), model = "@cf/deepgram/aura-2-" + lang, cost = texto.length * MICRO_PER_CHAR, credits = Math.ceil(cost / CREDIT_MICRO);
  // Las letras van en in_tokens. Igual que en ai.js: se aparta antes de gastar, en una sola instrucción.
  const r = await env.DB.prepare(`INSERT INTO ai_usage (id, user_id, task, status, provider, model, in_tokens, credits, cost_micro, created_at)
    SELECT ?1, ?2, 'voz', 'pidiendo', 'cloudflare', ?3, ?4, ?5, ?6, ?7
    WHERE (SELECT COALESCE(SUM(credits), 0) FROM ai_usage WHERE user_id = ?2 AND created_at >= ?8) + ?5 <= ?9
      AND (SELECT COALESCE(SUM(cost_micro), 0) FROM ai_usage WHERE created_at >= ?8) + ?6 <= ?10
      AND (SELECT COUNT(*) FROM ai_usage WHERE user_id = ?2 AND task = 'voz' AND created_at > ?7 - 60000) < ?11`)
    .bind(id, user.id, model, texto.length, credits, cost, now, since, may.credits, S.tope, PER_MINUTE).run();
  if (!r.meta.changes) {
    const n = (sql, ...v) => env.DB.prepare(sql).bind(...v).first().then((x) => x.n);
    if (await n("SELECT COUNT(*) AS n FROM ai_usage WHERE user_id = ? AND task = 'voz' AND created_at > ?", user.id, now - 60000) >= PER_MINUTE) return { status: 429, body: { error: "despacio" } };
    return { status: 429, body: { error: await n("SELECT COALESCE(SUM(credits), 0) AS n FROM ai_usage WHERE user_id = ? AND created_at >= ?", user.id, since) + credits > may.credits ? "sin_creditos" : "tope_estudio" } };
  }
  const end = (status, c) => env.DB.prepare("UPDATE ai_usage SET status = ?, credits = ? WHERE id = ?").bind(status, c, id).run();
  try {
    const out = await env.AI.run(model, { text: texto, speaker: VOCES[voz][lang], encoding: "mp3" });
    const audio = await new Response(out).arrayBuffer(); if (audio.byteLength < 400) throw new Error("vacio");
    await end("listo", credits); return { status: 200, audio };
  } catch (e) {
    console.warn("Voz", e && e.name); await end("fallo", 0); // el costo queda contado: no se sabe si alcanzó a gastar
    return { status: 502, body: { error: "no_respondio" } };
  }
}
