// El archivo que de verdad se publica: que cargue, que responda y que las puertas cerradas sigan cerradas.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { base, almacen } from "./ayuda-escenario.mjs";

const env = { DB: base(), MEDIA: almacen(), BETTER_AUTH_SECRET: "inventado-inventado-inventado-123", BETTER_AUTH_URL: "https://api.ejemplo" };
const go = (path, o) => worker.fetch(new Request("https://api.ejemplo" + path, o), env, {});

test("el servidor carga y responde", async () => { assert.equal((await go("/")).status, 200); });
test("lo de los dueños pide venir del estudio, y el aviso de pago sin clave no entra", async () => {
  for (const p of ["/api/duenos", "/api/cuentas", "/api/cuentas/pagos", "/api/ai"]) assert.equal((await go(p)).status, 403, p);
  assert.ok((await go("/api/pagos/autopilot", { method: "POST", body: "{}" })).status >= 400);
});
