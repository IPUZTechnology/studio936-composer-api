// Confirmar el correo y recuperar la contraseña, con Better Auth de verdad. Lo único de mentira es Resend.
import test from "node:test";
import assert from "node:assert/strict";
import { baseCuentas } from "./ayuda-escenario.mjs";
import { handleAuth } from "../src/puerta.js";
import { letter, probeMail } from "../src/correo.js";
import worker from "../src/index.js";

const ORIGIN = "https://ipuztechnology.github.io", KEYS = { STUDIO_RESEND_API_KEY: "inventada", STUDIO_MAIL_FROM: "Studio 9:36 <cuentas@ejemplo.com>" };
console.error = console.warn = () => {};
function house(on = true) {
  const env = { DB: baseCuentas(), BETTER_AUTH_SECRET: "un-secreto-inventado-para-las-pruebas-936", ...(on ? KEYS : {}) }, box = []; let reply = () => new Response("{}"), skew = 0;
  const go = async (path, body, { cookie, origin = ORIGIN, from } = {}) => {
    const wait = [], r = await handleAuth(new Request("https://api.ejemplo/api/auth" + path, { method: body ? "POST" : "GET", headers: { Origin: origin, "Content-Type": "application/json", "cf-connecting-ip": from || "10.0." + (ip >> 8) + "." + (ip++ & 255), ...(cookie ? { Cookie: cookie } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }), env, { waitUntil: (p) => wait.push(p) }, { now: () => Date.now() + skew, fetch: async (u, i) => { const x = JSON.parse(i.body), a = reply(x); if (a.ok) box.push(x); return a; } });
    await Promise.all(wait); const d = await r.json().catch(() => null);
    return { status: r.status, d, code: d?.code, cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
  };
  const last = () => box.at(-1).subject.match(/^\d{6}/)?.[0];
  return { env, box, go, last, fail: (f) => { reply = f; }, later: (ms) => { skew += ms; }, up: (email, password = "clave-segura-1", o) => go("/sign-up/email", { name: "Alguien", email, password }, o), into: (email, password = "clave-segura-1", o) => go("/sign-in/email", { email, password }, o), set: (email, otp, password, o) => go("/email-otp/reset-password", { email, otp, password }, o), ask: (email, o) => go("/email-otp/request-password-reset", { email }, o) };
}
let ip = 1; const other = (c) => String((Number(c) + 1) % 1e6).padStart(6, "0");

test("apagado: todo igual que antes, y nada de correos", async () => {
  const h = house(false), a = await h.up("ana@ejemplo.com"); assert.equal(a.status, 200); assert.ok(a.d.token && a.cookie);
  assert.ok((await h.into("ana@ejemplo.com")).d.token); assert.equal((await h.into("ana@ejemplo.com", "otra-cosa-9")).status, 401); assert.equal((await h.up("ana@ejemplo.com")).status, 422);
  assert.equal((await h.ask("ana@ejemplo.com")).code, "CORREO_APAGADO"); assert.equal(h.box.length, 0);
  const solo = house(false); solo.env.STUDIO_RESEND_API_KEY = "x"; assert.equal((await solo.ask("a@ejemplo.com")).code, "CORREO_APAGADO");
});
test("al prenderlo, quien ya tenía cuenta sigue entrando sin confirmar", async () => {
  const h = house(false); await h.up("rafa@ejemplo.com"); const s = await h.into("rafa@ejemplo.com"); await new Promise((r) => setTimeout(r, 5)); Object.assign(h.env, KEYS);
  assert.ok((await h.into("Rafa@Ejemplo.com")).d.token); assert.equal((await h.go("/get-session", null, { cookie: s.cookie })).d.user.email, "rafa@ejemplo.com"); assert.equal(h.box.length, 0);
  // y confirma cuando quiera, desde su cuenta
  assert.equal((await h.go("/email-otp/send-verification-otp", {})).status, 401); assert.equal((await h.go("/email-otp/send-verification-otp", { email: "otra@ejemplo.com", type: "sign-in" }, { cookie: s.cookie })).status, 200);
  assert.deepEqual(h.box.at(-1).to, ["rafa@ejemplo.com"]); assert.equal((await h.go("/email-otp/verify-email", { otp: other(h.last()) }, { cookie: s.cookie })).code, "CODIGO");
  assert.equal((await h.go("/email-otp/verify-email", { otp: h.last() }, { cookie: s.cookie })).status, 200); assert.equal((await h.go("/get-session", null, { cookie: s.cookie })).d.user.emailVerified, true);
});
test("una cuenta nueva no entra hasta escribir el código", async () => {
  const h = house(), a = await h.up("Nueva@Ejemplo.com"); assert.equal(a.status, 200); assert.equal(a.d.token, null); assert.ok(!a.cookie); assert.match(h.box[0].html, /Confirma tu correo/);
  const b = await h.into("nueva@ejemplo.com"); assert.equal(b.status, 403); assert.equal(b.code, "EMAIL_NOT_VERIFIED"); assert.equal(h.box.length, 2);
  assert.equal((await h.into("nueva@ejemplo.com", "mala-mala-9")).status, 401); assert.equal(h.box.length, 2, "con la clave mala no se manda nada");
  assert.equal((await h.set("nueva@ejemplo.com", h.last(), "clave-segura-1")).status, 200); assert.ok((await h.into("nueva@ejemplo.com")).d.token); assert.equal(h.box.length, 2, "crear la cuenta no manda el aviso de cambio");
});
test("recuperar: entra la clave nueva, sale la vieja y se cierran las sesiones", async () => {
  const h = house(false); await h.up("ana@ejemplo.com"); const s = await h.into("ana@ejemplo.com"); Object.assign(h.env, KEYS); await new Promise((r) => setTimeout(r, 5));
  assert.equal((await h.ask("ANA@ejemplo.com")).status, 200); const c = h.last(); assert.equal((await h.set("ana@ejemplo.com", c, "corta")).code, "PASSWORD_TOO_SHORT"); assert.equal((await h.set("ana@ejemplo.com", c.slice(0, 3) + " " + c.slice(3), "clave-nueva-22")).status, 200, "una clave corta no gasta el código");
  assert.equal((await h.into("ana@ejemplo.com")).status, 401); assert.ok((await h.into("ana@ejemplo.com", "clave-nueva-22")).d.token); assert.equal((await h.go("/get-session", null, { cookie: s.cookie })).d, null);
  assert.match(h.box.at(-1).subject, /cambió/); assert.equal((await h.set("ana@ejemplo.com", c, "clave-tercera-3")).code, "CODIGO", "sirve una sola vez");
});
test("no se dice si un correo existe", async () => {
  const h = house(); await h.up("ana@ejemplo.com"); await h.set("ana@ejemplo.com", h.last(), "clave-segura-1");
  const shape = (x) => [x.status, x.cookie, Object.keys(x.d || {}).sort(), Object.keys(x.d?.user || {}).sort(), x.d?.token];
  assert.deepEqual(shape(await h.up("ana@ejemplo.com", "de-un-extraño")), shape(await h.up("nadie@ejemplo.com"))); assert.match(h.box.find((m) => /Ya tenías/.test(m.html)).to[0], /ana@/); assert.ok((await h.into("ana@ejemplo.com")).d.token, "el intento de otro no le cambia nada");
  assert.deepEqual((await h.ask("ana@ejemplo.com")).d, (await h.ask("inventada@ejemplo.com")).d); const n = h.box.length; await h.ask("inventada2@ejemplo.com"); assert.equal(h.box.length, n);
  const bad = async (e) => { const r = []; for (let i = 0; i < 6; i++) { const x = await h.set(e, "000000", "clave-segura-1", { from: "9.9.9.9" }); r.push(x.status + x.code); } return r; };
  assert.deepEqual(await bad("ana@ejemplo.com"), await bad("inventada@ejemplo.com")); const tries = async (e) => { const r = []; for (let i = 0; i < 7; i++) r.push((await h.ask(e)).status); return r; };
  await h.ask("inventada3@ejemplo.com"); h.later(61 * 60e3); assert.deepEqual(await tries("ana@ejemplo.com"), await tries("inventada3@ejemplo.com"));
});
test("quien abrió una cuenta con un correo ajeno la pierde cuando llega el dueño", async () => {
  const h = house(); await h.up("victima@ejemplo.com", "clave-del-malo"); await h.up("victima@ejemplo.com", "clave-de-ella"); assert.match(h.box.at(-1).html, /Confirma tu correo/);
  assert.equal((await h.set("victima@ejemplo.com", h.last(), "clave-de-ella")).status, 200); assert.equal((await h.into("victima@ejemplo.com", "clave-del-malo")).status, 401); assert.ok((await h.into("victima@ejemplo.com", "clave-de-ella")).d.token);
});
test("el código vence, se gasta con tres errores y queda guardado en huella", async () => {
  const h = house(); await h.up("ana@ejemplo.com"); let c = h.last(); assert.ok(!JSON.stringify(h.env.DB.raw.prepare("SELECT value FROM verification").all()).includes(c)); assert.ok(!JSON.stringify(h.env.DB.raw.prepare("SELECT k FROM auth_brake").all()).includes("ana"));
  for (let i = 0; i < 3; i++) assert.equal((await h.set("ana@ejemplo.com", other(c), "clave-segura-1")).code, "CODIGO"); assert.equal((await h.set("ana@ejemplo.com", c, "clave-segura-1")).code, "CODIGO");
  await h.ask("ana@ejemplo.com"); c = h.last(); h.env.DB.raw.exec("UPDATE verification SET expiresAt = '2020-01-01T00:00:00.000Z'"); assert.equal((await h.set("ana@ejemplo.com", c, "clave-segura-1")).code, "CODIGO");
  await h.ask("ana@ejemplo.com"); const first = h.last(); await h.ask("ana@ejemplo.com"); if (first !== h.last()) assert.equal((await h.set("ana@ejemplo.com", first, "clave-segura-1")).code, "CODIGO", "solo vale el último"); assert.equal((await h.set("ana@ejemplo.com", h.last(), "clave-segura-1")).status, 200);
});
test("topes: claves, códigos y correos", async () => {
  const h = house(); await h.up("ana@ejemplo.com"); await h.set("ana@ejemplo.com", h.last(), "clave-segura-1"); let r;
  const tryIn = async () => { h.env.N = 0; return h.into("ana@ejemplo.com", "mala-mala-9", { from: "7.7.7.7" }); }, real = Date.now; let jump = 0; Date.now = () => real() + jump;
  try { for (let i = 0; i < 10; i++) { jump += 11e3; h.later(-11e3); assert.equal((await tryIn()).status, 401); } jump += 11e3; h.later(-11e3); r = await tryIn(); assert.equal(r.status, 429); assert.equal(r.code, "ESPERA"); assert.ok(r.d.wait > 0 && r.d.wait <= 900); assert.ok((await h.into("ana@ejemplo.com")).d.token, "desde otra conexión sí entra"); h.later(16 * 60e3); jump += 11e3; assert.ok((await h.into("ana@ejemplo.com", undefined, { from: "7.7.7.7" })).d.token); } finally { Date.now = real; }
  const g = house(), n = []; for (let i = 0; i < 7; i++) n.push((await g.ask("bea@ejemplo.com")).status); assert.deepEqual(n, [200, 200, 200, 200, 200, 429, 429]);
  const k = house(), all = []; for (let i = 0; i < 21; i++) all.push((await k.ask("p" + i + "@ejemplo.com", { from: "8.8.8.8" })).status); assert.equal(all.filter((x) => x === 200).length, 20);
});
test("si el servicio falla se dice, sin revelar nada, y se vuelve a intentar", async () => {
  const h = house(); h.fail(() => new Response('{"name":"invalid_api_key"}', { status: 403 })); assert.equal((await h.up("ana@ejemplo.com")).code, "CORREO_FALLA"); assert.equal((await h.ask("ana@ejemplo.com")).code, "CORREO_FALLA"); assert.equal((await h.ask("nadie@ejemplo.com")).code, "CORREO_FALLA");
  h.fail(() => new Response("{}")); h.later(3 * 60e3); assert.equal((await h.up("ana@ejemplo.com")).status, 200); assert.equal((await h.set("ana@ejemplo.com", h.last(), "clave-segura-1")).status, 200);
  h.fail(() => new Response('{"name":"validation_error"}', { status: 422 })); await h.up("rara@ejemplo.com"); assert.notEqual((await h.ask("ana@ejemplo.com")).code, "CORREO_FALLA", "una dirección mala no apaga a las demás");
});
test("solo pasa lo que usa el estudio", async () => {
  const h = house(); for (const p of ["/sign-in/email-otp", "/email-otp/check-verification-otp", "/request-password-reset", "/verify-email", "/update-user", "//sign-in/email", "/sign-in/email/", "/sign-in/%65mail"]) assert.equal((await h.go(p, { email: "a@ejemplo.com", otp: "1" })).status, 404, p);
  assert.equal((await h.ask("a@ejemplo.com", { origin: "https://malo.ejemplo" })).code, "ORIGEN"); assert.equal((await h.go("/sign-in/email", [1])).status, 400); for (const e of ["no", "a@b", 5, "a@ejemplo.com,b@ejemplo.com", "x<b>@ejemplo.com"]) assert.equal((await h.ask(e)).status, 400, String(e));
});
test("el correo: sin nada escrito por la persona, y el servidor dice si está listo", async () => {
  const h = house(); await h.go("/sign-up/email", { name: "Gana plata en malo.ejemplo", email: "ana@ejemplo.com", password: "clave-segura-1" }); assert.ok(!JSON.stringify(h.box).includes("malo.ejemplo"));
  for (const k of ["alta", "ya", "clave", "confirmar"]) { const l = letter(k, "482913"); assert.match(l.text, /482913/); assert.match(l.html, /15 minutos/); } assert.ok(!/undefined/.test(JSON.stringify(letter("cambio"))));
  const ask = async (env) => (await worker.fetch(new Request("https://x/api/correo", { headers: { Origin: ORIGIN } }), env, {})).json(); assert.deepEqual(await ask({}), { ready: false }); assert.deepEqual(await ask(KEYS), { ready: true });
  const r = await worker.fetch(new Request("https://x/api/auth/sign-in/email", { method: "POST", headers: { Origin: ORIGIN, "cf-connecting-ip": "1.1.1.1" }, body: '{"email":"ana@ejemplo.com","password":"mala-mala-9"}' }), h.env, { waitUntil() {} }); assert.equal(r.status, 401); assert.equal(r.headers.get("Access-Control-Allow-Origin"), ORIGIN);
});
test("probar la conexión no manda nada y acepta la clave que solo envía", async () => {
  const say = (status, name) => probeMail(KEYS, async (u, i) => { assert.ok(!i.method && /domains$/.test(u)); return new Response(JSON.stringify({ name }), { status }); });
  await say(200); await say(401, "restricted_api_key"); await assert.rejects(say(403, "validation_error"), { status: 403 }); await assert.rejects(say(500), { status: 500 });
});
