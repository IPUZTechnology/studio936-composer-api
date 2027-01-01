// Studio 936 — Los servicios de afuera que usa el estudio. Lo que muestra «Conexiones», en la Librería de los dueños.
//
// Cada uno: id, keys (los secretos que pide; backup: funciona sin ese), ready(env) si no va por claves, built (false: todavía no está hecho),
// trial (solo para probar), tasks (con qué nombre queda su gasto en ai_usage, si no es el id) y probe(env, fetch): una prueba que no gasta o casi no gasta; lanza un error si no responde.
// Agregar un servicio es agregar un renglón. Sus textos y su dibujo van en la pantalla (libreria/src/Duenos.jsx).
import { probeSplit } from "./separar.js";
import { Too } from "./toolost.js";
import { probeMail } from "./correo.js";

const TIME = 12000, ask = async (get, url, init) => { const r = await get(url, { ...init, signal: AbortSignal.timeout(TIME) }); if (!r.ok) throw Object.assign(new Error("no"), { status: r.status }); };
const claude = (env, get) => ask(get, "https://api.anthropic.com/v1/models?limit=1", { headers: { "x-api-key": env.STUDIO_ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" } });
const openai = (env, get) => ask(get, "https://api.openai.com/v1/models", { headers: { Authorization: "Bearer " + env.STUDIO_OPENAI_API_KEY } });

export const LINKS = [
  { id: "caliope", tasks: ["caliope", "voz"], keys: [{ name: "STUDIO_ANTHROPIC_API_KEY" }], probe: claude },
  { id: "melodias", tasks: ["melodia", "bateria"], any: true, keys: [{ name: "STUDIO_ANTHROPIC_API_KEY" }, { name: "STUDIO_OPENAI_API_KEY", backup: true }], probe: async (env, get) => { if (env.STUDIO_ANTHROPIC_API_KEY) await claude(env, get); if (env.STUDIO_OPENAI_API_KEY) await openai(env, get); } },
  { id: "letra", keys: [], ready: (env) => !!env.AI },
  { id: "master", keys: [{ name: "STUDIO_ROEX_API_KEY" }], probe: (env, get) => ask(get, "https://tonn.roexaudio.com/upload", { method: "POST", headers: { "Content-Type": "application/json", "X-API-Key": env.STUDIO_ROEX_API_KEY }, body: JSON.stringify({ filename: "prueba.wav", contentType: "audio/wav" }) }) },
  { id: "separar", keys: [{ name: "STUDIO_MUSICAI_API_KEY" }], probe: probeSplit }, // sin la clave, los dueños y el equipo siguen separando en su equipo, solo para probar
  { id: "cobros", keys: [{ name: "STUDIO_PAY_SECRET" }] }, // se prueba desde Autopilot, que es quien avisa
  { id: "tiendas", keys: Too.keys.map((name) => ({ name })) }, // además, el dueño autoriza la cuenta: GET /api/tiendas dice si ya está
  { id: "correo", keys: [{ name: "STUDIO_RESEND_API_KEY" }, { name: "STUDIO_MAIL_FROM" }], probe: probeMail } // no se apaga desde la pantalla: con las claves puestas, una cuenta nueva pide el código
];
/** En qué está: lista, falta (una clave), prueba o obra. */
export function stateOf(l, env) {
  if (l.built === false) return "obra"; const has = (k) => !!env[k.name], must = l.keys.filter((k) => !k.backup);
  if (l.ready ? !l.ready(env) : l.any ? !l.keys.some(has) : !must.every(has)) return "falta"; return l.trial ? "prueba" : "lista";
}
