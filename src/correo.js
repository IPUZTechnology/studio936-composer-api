// Studio 936 — Los correos del estudio: el código para confirmar una cuenta o para crear otra contraseña. Los manda Resend (resend.com).
//
//   GET /api/correo -> { ready }: si el estudio ya puede mandar correos. La pantalla muestra «Olvidé mi contraseña» solo entonces.
//
// Apagado mientras falte uno de estos dos, que se cargan en Cloudflare como tipo "Secret":
//   STUDIO_RESEND_API_KEY  la clave, con permiso solo de enviar
//   STUDIO_MAIL_FROM       de quién sale, por ejemplo: Studio 9:36 <cuentas@el-dominio>. El dominio se confirma antes en Resend.
// Apagado, las cuentas funcionan como siempre. Al prenderlo se anota la hora: las cuentas que ya existían siguen entrando sin
// confirmar nada, y solo las nuevas confirman su correo.
//
// En un correo nunca va el nombre ni nada que haya escrito la persona: así nadie usa el estudio para mandar mensajes ajenos.
const TIME = 10000, REST = 2 * 60e3, ready = new WeakSet();
export const MINUTES = 15; // lo que vive un código
export const mailReady = (env) => !!env.STUDIO_RESEND_API_KEY && /@/.test(env.STUDIO_MAIL_FROM || "");

const TABLES = ["CREATE TABLE IF NOT EXISTS studio_mail (id INTEGER PRIMARY KEY, start INTEGER NOT NULL, failed INTEGER NOT NULL DEFAULT 0)", "CREATE TABLE IF NOT EXISTS auth_brake (k TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL)"];
const tables = async (db) => { if (!ready.has(db)) { for (const t of TABLES) await db.prepare(t).run(); ready.add(db); } };

/** { on, start, down }. start: cuándo se prendió la primera vez. down: acaba de fallar el servicio y todavía no se insiste. */
export async function mailState(env, now) {
  if (!mailReady(env)) return { on: false, start: 0, down: false };
  await tables(env.DB); const read = () => env.DB.prepare("SELECT start, failed FROM studio_mail WHERE id = 1").first();
  let r = await read(); if (!r) { await env.DB.prepare("INSERT INTO studio_mail (id, start) VALUES (1, ?) ON CONFLICT(id) DO NOTHING").bind(now).run(); r = await read(); }
  return { on: true, start: r.start, down: now - r.failed < REST };
}

const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
/** Una huella que solo se puede repetir con el secreto del servidor: para no guardar códigos, correos ni conexiones a la vista. */
export async function seal(env, text) {
  const e = new TextEncoder(), key = await crypto.subtle.importKey("raw", e.encode("936:" + env.BETTER_AUTH_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, e.encode(text)));
}
/** Cuenta un intento. Devuelve 0 si puede seguir, o los segundos que faltan. rule: [nombre, tope, minutos]. */
export async function brake(env, [name, top, minutes], who, now) {
  await tables(env.DB); const r = await env.DB.prepare(`INSERT INTO auth_brake (k, n, until) VALUES (?1, 1, ?2)
    ON CONFLICT(k) DO UPDATE SET n = CASE WHEN until <= ?3 THEN 1 ELSE n + 1 END, until = CASE WHEN until <= ?3 THEN ?2 ELSE until END RETURNING n, until`).bind(await seal(env, name + "|" + who), now + minutes * 60e3, now).first();
  return r.n > top ? Math.max(1, Math.ceil((r.until - now) / 1000)) : 0;
}
export const release = async (env, [name], who) => env.DB.prepare("DELETE FROM auth_brake WHERE k = ?").bind(await seal(env, name + "|" + who)).run();
export const sweep = (env, now) => env.DB.prepare("DELETE FROM auth_brake WHERE until <= ?").bind(now).run();

const WORDS = {
  alta: ["es tu código de Studio 9:36", "Confirma tu correo", "Escribe este código en el estudio para abrir tu cuenta.", "Si no estás creando una cuenta, no hagas nada: sin el código no se abre."],
  ya: ["es tu código de Studio 9:36", "Ya tenías una cuenta", "Alguien quiso crear una cuenta con este correo, y ya existe. Si fuiste tú, escribe este código en el estudio: entras a tu cuenta de siempre y te queda la contraseña que acabas de escribir.", "Si no fuiste tú, no hagas nada: tu cuenta y tu contraseña siguen igual."],
  clave: ["es tu código de Studio 9:36", "Crea otra contraseña", "Escribe este código en el estudio para cambiar tu contraseña.", "Si no lo pediste, no hagas nada: tu contraseña sigue igual."],
  confirmar: ["es tu código de Studio 9:36", "Confirma tu correo", "Escribe este código en el estudio para confirmar que este correo es tuyo.", "Si no lo pediste, no hagas nada."],
  cambio: ["Tu contraseña de Studio 9:36 cambió", "Tu contraseña cambió", "Se creó otra contraseña para tu cuenta, y se cerró la sesión en todos los equipos.", "Si no fuiste tú, entra al estudio y pide otra con «Olvidé mi contraseña»."],
  cerrada: ["Tu cuenta de Studio 9:36 se borró", "Tu cuenta se borró", "Borramos tu cuenta y la música que guardaba en la nube, como lo pediste. Lo que está en tus equipos sigue ahí.", "Quedan solo los pagos y la constancia que la ley pide conservar. Si no fuiste tú, responde a este correo."]
};
/** El correo armado: { subject, text, html }. */
export function letter(kind, code) {
  const [subject, title, body, foot] = WORDS[kind], life = `Sirve durante ${MINUTES} minutos y una sola vez. No se lo des a nadie, ni a quien diga que es del estudio.`;
  const p = (t, s) => `<p style="margin:0 0 18px;font-size:16px;line-height:1.55;${s || ""}">${t}</p>`;
  return {
    subject: code ? `${code} ${subject}` : subject,
    text: [title, body, ...(code ? [code, life] : []), foot, "Studio 9:36"].join("\n\n"),
    html: `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title></head><body style="margin:0;padding:0;background:#eef2f2"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef2f2"><tr><td align="center" style="padding:32px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:18px;overflow:hidden;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#12201f"><tr><td style="background:#0e1417;padding:20px 30px;color:#5ff5ee;font-size:17px;font-weight:700">Studio 9:36</td></tr><tr><td style="padding:30px 30px 14px"><h1 style="margin:0 0 14px;font-size:24px;line-height:1.25">${title}</h1>${p(body)}${code ? `<p style="margin:0 0 18px;padding:18px 0;background:#e6f7f6;border-radius:12px;text-align:center;font-size:34px;font-weight:700;letter-spacing:9px;font-family:Menlo,Consolas,monospace">${code}</p>${p(life, "font-size:14px;color:#4c5f5e")}` : ""}${p(foot, "font-size:14px;color:#4c5f5e")}</td></tr></table></td></tr></table></body></html>`
  };
}
/** Manda uno. Lanza un error si no salió. De la dirección no queda nada en los registros. */
export async function post(env, to, kind, code, { fetch: get = fetch, now = Date.now() } = {}) {
  let status = 0, name = "";
  try {
    const r = await get("https://api.resend.com/emails", { method: "POST", signal: AbortSignal.timeout(TIME), headers: { Authorization: "Bearer " + env.STUDIO_RESEND_API_KEY, "Content-Type": "application/json", "User-Agent": "studio936/1.0" }, body: JSON.stringify({ from: env.STUDIO_MAIL_FROM, to: [to], ...letter(kind, code) }) });
    if (r.ok) return; status = r.status; name = String((await r.json().catch(() => ({})))?.name || "").slice(0, 40);
  } catch (e) { name = e.name; }
  console.error("Correo", status, name);
  // 422 es por esa dirección, no por el servicio, y «rate_limit_exceeded» pasa en un segundo.
  if (status !== 422 && name !== "rate_limit_exceeded") await env.DB.prepare("UPDATE studio_mail SET failed = ? WHERE id = 1").bind(now).run();
  throw new Error("correo");
}
/** ¿Sirve la clave? No manda nada. Una clave que solo envía no puede leer los dominios, pero Resend contesta que la conoce. */
export async function probeMail(env, get) {
  const r = await get("https://api.resend.com/domains", { headers: { Authorization: "Bearer " + env.STUDIO_RESEND_API_KEY, "User-Agent": "studio936/1.0" }, signal: AbortSignal.timeout(TIME) }); if (r.ok) return;
  if ((await r.json().catch(() => null))?.name !== "restricted_api_key") throw Object.assign(new Error("no"), { status: r.status });
}
