// Studio 936 — La puerta de las cuentas: todo /api/auth pasa por aquí antes de llegar a Better Auth (src/auth.js).
//
//   POST /api/auth/sign-in/email                     { email, password }
//   POST /api/auth/sign-up/email                     { name, email, password }   con el correo prendido no abre sesión: manda un código
//   POST /api/auth/sign-out   ·   GET /api/auth/get-session
//   POST /api/auth/email-otp/request-password-reset  { email }                   manda un código
//   POST /api/auth/email-otp/reset-password          { email, otp, password }    con el código, deja esa contraseña y confirma el correo
//   POST /api/auth/email-otp/send-verification-otp   { }                         con sesión: un código para confirmar su propio correo
//   POST /api/auth/email-otp/verify-email            { otp }                     con sesión
//
// Por qué así:
// - Crear cuenta, volver a crearla y recuperar terminan igual: código + contraseña. Si alguien abrió antes una cuenta con un correo ajeno, el
//   dueño del correo se queda con ella, con SU contraseña, y al otro se le cierra todo.
// - Un código y no un enlace: se escribe donde la persona está trabajando. Un enlace abre otra ventana (en el iPad, fuera de la aplicación),
//   y la sesión no pasa de una a otra.
// - Nunca se dice si un correo tiene cuenta: la respuesta, los topes y los errores son iguales en los dos casos.
// - Un correo que todavía no está confirmado solo entra si su cuenta es de antes de prender los correos.
import { createAuth, TRUSTED_ORIGINS } from "./auth.js";
import { mailState, brake, release, sweep, seal, post, MINUTES } from "./correo.js";

const IN = "/sign-in/email", UP = "/sign-up/email", ASK = "/email-otp/request-password-reset", SET = "/email-otp/reset-password", MINE = "/email-otp/send-verification-otp", YES = "/email-otp/verify-email";
const OPEN = new Map([[IN, "POST"], [UP, "POST"], ["/sign-out", "POST"], ["/get-session", "GET"], [ASK, "POST"], [SET, "POST"], [MINE, "POST"], [YES, "POST"]]);
// [nombre, tope, minutos]. Los del correo se cuentan haya o no haya cuenta.
const R = { inIp: ["entrar-ip", 60, 15], inPair: ["entrar", 10, 15], upIp: ["crear-ip", 30, 60], mailIp: ["correo-ip", 20, 60], mailHour: ["correo-hora", 5, 60], mailDay: ["correo-dia", 10, 24 * 60], code: ["codigo", 15, 15], codeIp: ["codigo-ip", 60, 15] };
const PASS = { min: 8, max: 128 }, low = (s) => (typeof s === "string" ? s.trim().toLowerCase() : "");
const say = (status, code, more) => new Response(JSON.stringify({ code, ...more }), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const when = (v) => new Date(typeof v === "number" && v < 1e11 ? v * 1000 : v).getTime();

/** Atiende /api/auth. Devuelve una Response, sin las cabeceras de CORS. */
export async function handleAuth(request, env, ctx, deps = {}) {
  const now = deps.now ? deps.now() : Date.now(), url = new URL(request.url), path = url.pathname.slice("/api/auth".length), way = OPEN.get(path);
  if (!way) return say(404, "NO_ESTA"); if (request.method !== way) return say(405, "METODO");
  const later = (p) => { p = Promise.resolve(p).catch((e) => console.error("Cuentas", e?.name)); ctx?.waitUntil ? ctx.waitUntil(p) : 0; return p; };
  if (path === "/sign-out" || path === "/get-session") return createAuth(env, url.origin).handler(request);

  const text = await request.text(); if (text.length > 4000) return say(413, "PEDIDO");
  let b; try { b = JSON.parse(text); } catch (_) {} if (!b || typeof b !== "object" || Array.isArray(b)) return say(400, "PEDIDO");
  const mail = await mailState(env, now), ip = request.headers.get("cf-connecting-ip") || "sin-ip";
  if (path.startsWith("/email-otp/")) {
    if (!TRUSTED_ORIGINS.includes(request.headers.get("Origin"))) return say(403, "ORIGEN");
    if (!mail.on) return say(503, "CORREO_APAGADO");
  }
  // Estas dos son para quien ya está adentro, y solo con su propio correo.
  if (path === MINE || path === YES) {
    const s = await createAuth(env, url.origin).api.getSession({ headers: request.headers }); if (!s) return say(401, "SIN_SESION"); if (s.user.emailVerified) return say(200, "YA_ESTA", { ok: true });
    b = path === MINE ? { email: s.user.email, type: "email-verification" } : { email: s.user.email, otp: String(b.otp || "") };
  } else if (path === SET) b = { email: low(b.email), otp: String(b.otp || ""), password: b.password };
  else if (path === ASK) b = { email: low(b.email) };
  else b = { ...b, email: low(b.email) };
  const email = low(b.email); if (!email || email.length > 254) return say(400, "INVALID_EMAIL");
  if (path === UP || path === SET) { const n = typeof b.password === "string" ? b.password.length : 0; if (n < PASS.min) return say(400, "PASSWORD_TOO_SHORT"); if (n > PASS.max) return say(400, "PASSWORD_TOO_LONG"); }
  if (path === SET || path === YES) { b.otp = b.otp.replace(/\D/g, ""); if (b.otp.length !== 6) return say(400, "CODIGO"); }
  if ((path === UP || path === ASK) && mail.on && !/^[^\s@<>"',;]{1,64}@[a-z0-9.-]{1,180}\.[a-z]{2,24}$/.test(email)) return say(400, "INVALID_EMAIL");

  const pair = email + "|" + ip, mails = [[R.mailIp, ip], [R.mailHour, email], [R.mailDay, email]], checks = path === IN ? [[R.inIp, ip], [R.inPair, pair]] : path === SET || path === YES ? [[R.codeIp, ip], [R.code, pair]] : path === UP ? [[R.upIp, ip], ...(mail.on ? mails : [])] : mails;
  for (const [rule, who] of checks) { const wait = await brake(env, rule, who, now); if (wait) return say(429, "ESPERA", { wait }); }
  if (Math.random() < .02) later(sweep(env, now));
  if (mail.on && mail.down && (path === UP || path === ASK || path === MINE)) return say(503, "CORREO_FALLA");

  // Quien tenía cuenta desde antes de prender los correos sigue entrando igual.
  let strict = mail.on, old = false;
  if (mail.on && (path === IN || path === SET)) { const u = await env.DB.prepare('SELECT createdAt FROM "user" WHERE lower(email) = ?').bind(email).first(); old = !!u && when(u.createdAt) < mail.start; if (path === IN) strict = !old; }

  const out = { failed: false, wait: 0, all: [] }, send = (to, kind, code) => { const p = post(env, to, kind, code, { fetch: deps.fetch, now }).catch(() => { out.failed = true; }); out.all.push(p); later(p); };
  const auth = createAuth(env, url.origin, mail.on && {
    strict, minutes: MINUTES, seal: (code) => seal(env, "codigo|" + code), later,
    code: ({ email: to, otp, type }) => send(to, type === "forget-password" ? "clave" : "confirmar", otp),
    // Cuenta nueva, cuenta repetida, o alguien que entra bien pero no ha confirmado.
    join: async (user, again) => {
      if (path === IN) for (const [rule, who] of mails) { out.wait = await brake(env, rule, who, now); if (out.wait) return; }
      send(user.email, again && (user.emailVerified || when(user.createdAt) < mail.start) ? "ya" : "alta", await auth.api.createVerificationOTP({ body: { email: user.email, type: "forget-password" } }));
    },
    changed: (user) => { if (user.emailVerified || old) send(user.email, "cambio"); }
  });
  const head = new Headers(request.headers); head.set("Content-Type", "application/json"); head.delete("Content-Length");
  const res = await auth.handler(new Request(request.url, { method: "POST", headers: head, body: JSON.stringify(b) }));
  if (path !== ASK && path !== SET) await Promise.all(out.all); // al recuperar no se espera: la demora diría si la cuenta existe
  if (path === IN && res.ok) later(release(env, R.inPair, pair));
  if (out.wait) return say(429, "ESPERA", { wait: out.wait });
  if (out.failed && path !== SET && path !== ASK) return say(503, "CORREO_FALLA");
  if (res.status === 429) return say(429, "ESPERA", { wait: Number(res.headers.get("X-Retry-After")) || 30 });
  if ((path === SET || path === YES) && res.status >= 400 && res.status < 500) return say(400, "CODIGO"); // uno solo para todo: malo, vencido, gastado o sin cuenta
  return res;
}
