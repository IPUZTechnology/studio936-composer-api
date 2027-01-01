// El servidor completo abre y cada puerta responde. Las demás pruebas usan cada parte suelta y no ven si index.js está roto.
import test from "node:test";
import assert from "node:assert/strict";
import { base, almacen } from "./ayuda-escenario.mjs";
import server from "../src/index.js";

// batch y exec: better-auth reconoce así la base de Cloudflare. Sin sesión no la consulta.
const env = () => ({ DB: Object.assign(base(), { batch() {}, exec() {} }), MEDIA: almacen(), AI: {}, BETTER_AUTH_SECRET: "valor-inventado-de-prueba-123456789", BETTER_AUTH_URL: "https://x.ejemplo.com", STUDIO_OWNERS: "jefe@ejemplo.com" });
const go = async (path, init = {}) => (await server.fetch(new Request("https://x.ejemplo.com" + path, init), env(), { waitUntil() {} })).status, home = { Origin: "https://ipuztechnology.github.io" };
test("abre, y lo privado pide sesión", async () => {
  assert.equal(await go("/"), 200);
  for (const p of ["/api/me", "/api/ai", "/api/cuentas", "/api/cuentas/pagos", "/api/duenos", "/api/duenos/gasto", "/api/duenos/negocio", "/api/motor", "/api/separar", "/api/tiendas", "/api/revision/mias", "/api/compositions"]) assert.equal(await go(p, { headers: home }), 401, p);
});
test("lo de los dueños no atiende a otra página, y los pagos piden su secreto", async () => {
  for (const p of ["/api/duenos", "/api/cuentas", "/api/ai"]) assert.equal(await go(p, { headers: { Origin: "https://otra.ejemplo.com" } }), 403, p); assert.equal(await go("/api/pagos/autopilot", { method: "POST", body: "{}" }), 503);
});
