// Studio 936 — El oído del estudio: de la voz a la letra, con el momento de cada palabra.
//
//   POST /api/ai/letra?lang=es   cuerpo: un pedazo de audio en WAV (16 kHz, un canal, hasta 40 segundos)
//        -> { lang, words: [[palabra, empieza, termina]] }   en segundos desde el comienzo del pedazo
//
// Usa Whisper en Workers AI, en la misma cuenta de Cloudflare: no necesita otra clave.
// No gasta créditos. Tiene su propio límite de minutos al mes y su costo cuenta en el tope de dinero del estudio.
// El audio no se guarda y nunca se escribe en los registros, igual que la letra.
import { accessOf } from "./cuentas.js";
import { monthStart, schema } from "./ai.js";
import { settings } from "./ajustes.js";

const MODEL = "@cf/openai/whisper-large-v3-turbo";
const MICRO_PER_MINUTE = 513;             // 0,000513 dólares por minuto de audio
const PER_MINUTE = 40, MAX_SECONDS = 40, RATE = 16000, MAX_BYTES = MAX_SECONDS * RATE * 2 + 4096;
// Palabras del oficio, para que las escriba bien cuando le hablan a Calíope.
const ES = "Calíope, súbele a la voz en el coro. El verso va en La menor y el bajo tapa la guitarra. Pon reverb, cambia el acorde, la clave y la mezcla.", EN = "Calíope, bring up the vocals in the chorus. The verse is in A minor and the bass covers the guitar. Change the chord, the key and the mix.";
const LANGS = new Set(["es", "en", "pt", "fr", "it", "de"]);

/** Los segundos de un WAV de 16 kHz, un canal y 16 bits. null si no lo es. */
export function wavSeconds(buffer) {
  if (buffer.byteLength < 46) return null;
  const v = new DataView(buffer), tag = (i) => String.fromCharCode(v.getUint8(i), v.getUint8(i + 1), v.getUint8(i + 2), v.getUint8(i + 3));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE" || tag(12) !== "fmt " || v.getUint16(20, true) !== 1 || v.getUint16(22, true) !== 1 || v.getUint32(24, true) !== RATE || v.getUint16(34, true) !== 16 || tag(36) !== "data") return null;
  return (buffer.byteLength - 44) / 2 / RATE; // por lo que de verdad llegó, no por lo que diga la cabecera
}

/** De la respuesta del modelo a palabras limpias y en orden. */
export function wordsOf(result, seconds) {
  const out = [], segments = Array.isArray(result?.segments) ? result.segments : [];
  for (const s of segments) for (const w of Array.isArray(s?.words) ? s.words : []) {
    const text = String(w?.word ?? "").trim().slice(0, 60), a = Number(w?.start), b = Number(w?.end);
    if (!text || !Number.isFinite(a) || !Number.isFinite(b) || a > seconds + 1) continue;
    const at = Math.max(0, a); out.push([text, Math.round(at * 100) / 100, Math.round(Math.max(at + .05, Math.min(b, seconds + .5)) * 100) / 100]);
    if (out.length >= 400) return out;
  }
  return out;
}

const sum = (db, sql, ...v) => db.prepare(sql).bind(...v).first().then((r) => r.n);

export async function handleLyrics(request, env, user, deps = {}) {
  const now = deps.now ? deps.now() : Date.now(), since = monthStart(now);
  if (!user) return { status: 401, body: { error: "sin_sesion" } };
  if (request.method !== "POST") return { status: 405, body: { error: "metodo" } };
  const may = await accessOf(env, user), most = may.minutes * 60; // los minutos de audio al mes de esta cuenta
  if (!may.letra) return { status: 403, body: { error: "sin_plan" } };
  const S = await settings(env.DB); if (!S.prendidas.letra) return { status: 503, body: { error: "apagada" } };
  if (!env.AI) return { status: 503, body: { error: "sin_clave" } };
  const lang = new URL(request.url).searchParams.get("lang") || "";
  const charla = new URL(request.url).searchParams.get("uso") === "charla"; // le hablan a Calíope: no es una canción
  if (lang && !LANGS.has(lang)) return { status: 400, body: { error: "pedido" } };
  if (Number(request.headers.get("content-length")) > MAX_BYTES) return { status: 413, body: { error: "muy_largo" } };
  const audio = await request.arrayBuffer(); if (audio.byteLength > MAX_BYTES) return { status: 413, body: { error: "muy_largo" } };
  const seconds = wavSeconds(audio); if (!seconds || seconds < .2) return { status: 400, body: { error: "pedido" } };

  await schema(env.DB);
  const id = crypto.randomUUID(), cost = Math.ceil(seconds / 60 * MICRO_PER_MINUTE), secs = Math.ceil(seconds);
  // Los segundos van en in_tokens. Igual que en ai.js: se aparta antes de gastar, en una sola instrucción.
  const r = await env.DB.prepare(`INSERT INTO ai_usage (id, user_id, task, status, provider, model, in_tokens, credits, cost_micro, created_at)
    SELECT ?1, ?2, 'letra', 'pidiendo', 'cloudflare', ?3, ?4, 0, ?5, ?6
    WHERE (SELECT COALESCE(SUM(in_tokens), 0) FROM ai_usage WHERE user_id = ?2 AND task = 'letra' AND created_at >= ?7) + ?4 <= ?8
      AND (SELECT COALESCE(SUM(cost_micro), 0) FROM ai_usage WHERE created_at >= ?7) + ?5 <= ?9
      AND (SELECT COUNT(*) FROM ai_usage WHERE user_id = ?2 AND task = 'letra' AND created_at > ?6 - 60000) < ?10`)
    .bind(id, user.id, MODEL, secs, cost, now, since, most, S.tope, PER_MINUTE).run();
  if (!r.meta.changes) {
    if (await sum(env.DB, "SELECT COUNT(*) AS n FROM ai_usage WHERE user_id = ? AND task = 'letra' AND created_at > ?", user.id, now - 60000) >= PER_MINUTE) return { status: 429, body: { error: "despacio" } };
    const used = await sum(env.DB, "SELECT COALESCE(SUM(in_tokens), 0) AS n FROM ai_usage WHERE user_id = ? AND task = 'letra' AND created_at >= ?", user.id, since);
    return { status: 429, body: { error: used + secs > most ? "sin_minutos" : "tope_estudio" } };
  }
  const end = (status) => env.DB.prepare("UPDATE ai_usage SET status = ? WHERE id = ?").bind(status, id).run();
  try {
    // Sin arrastrar lo anterior: en las canciones, eso hace que se quede repitiendo la misma frase.
    const out = await env.AI.run(MODEL, { audio: Buffer.from(audio).toString("base64"), task: "transcribe", ...(lang ? { language: lang } : {}), condition_on_previous_text: false, vad_filter: charla, ...(charla ? { initial_prompt: lang === "en" ? EN : ES } : {}) });
    const words = wordsOf(out, seconds); await end("listo");
    return { status: 200, body: { lang: String(out?.transcription_info?.language || lang).slice(0, 5), words } };
  } catch (e) {
    console.warn("Letra", e && e.name); await end("fallo");
    return { status: 502, body: { error: "no_respondio" } };
  }
}
