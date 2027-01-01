// node pruebas/cloudflare-local.mjs — borrar una cuenta en el motor de Cloudflare de verdad (workerd, con D1 y R2 locales), con varias cuentas.
// No toca Cloudflare ni internet. No corre con `npm test` porque arma el Worker completo. Necesita `npm install`.
import assert from "node:assert/strict"; import { createHash } from "node:crypto"; import { execFileSync } from "node:child_process"; import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path"; import { fileURLToPath } from "node:url"; import { Miniflare } from "miniflare"; import { baseCuentas } from "./ayuda-escenario.mjs";
const root = fileURLToPath(new URL("..", import.meta.url)), dir = mkdtempSync(join(tmpdir(), "s936-cf-")), API = "https://api.ejemplo", ORIGIN = "https://ipuztechnology.github.io", CLAVE = "clave-segura-1", BIG = +(process.env.ARCHIVOS || 1200);
execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", dir + "/w"], { cwd: root, stdio: "ignore", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
const start = () => new Miniflare({ modules: [{ type: "ESModule", path: "index.js", contents: readFileSync(dir + "/w/index.js", "utf8") }], compatibilityDate: "2025-07-01", compatibilityFlags: ["nodejs_compat"], d1Databases: ["DB"], r2Buckets: ["MEDIA"], d1Persist: dir + "/d1", r2Persist: dir + "/r2", bindings: { BETTER_AUTH_SECRET: "un-secreto-inventado-para-las-pruebas-936", BETTER_AUTH_URL: API, STUDIO_OWNERS: "jefe@ejemplo.com", STAGE_OPEN: "no" } });
const children = () => readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((p) => { try { const s = readFileSync(`/proc/${p}/stat`, "utf8"); return s.includes("(workerd)") && +s.split(") ")[1].split(" ")[1] === process.pid; } catch (_) { return false; } });
let mf = start(), db = await mf.getD1Database("DB"), media = await mf.getR2Bucket("MEDIA"), ip = 1, bad = 0;
const ok = (t, v, d) => { console.log(v ? "BIEN " : "FALLA", t, d === undefined ? "" : JSON.stringify(d)); if (!v) bad++; };
const reopen = async () => { try { await mf.dispose(); } catch (_) {} mf = start(); db = await mf.getD1Database("DB"); media = await mf.getR2Bucket("MEDIA"); };
const call = async (u, way, path, body, origin = ORIGIN, extra = {}) => { const r = await mf.dispatchFetch(API + path, { method: way, headers: { Origin: origin, "Content-Type": "application/json", "cf-connecting-ip": "10.9.0." + ip++ % 250, ...(u ? { Cookie: u.cookie } : {}), ...extra }, ...(body === undefined ? {} : { body: body instanceof Uint8Array ? body : JSON.stringify(body) }) }), t = await r.text(); let d; try { d = JSON.parse(t); } catch (_) { d = t; } return { status: r.status, d, cookie: r.headers.get("set-cookie")?.split(";")[0] }; };
const must = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, a[1] + " " + a[2] + " " + JSON.stringify(r.d)); return r; };
const enter = async (email) => { const r = await must(null, "POST", "/api/auth/sign-up/email", { name: email.split("@")[0], email, password: CLAVE }); return { ...r.d.user, email, cookie: r.cookie }; };
const files = async () => { const l = []; let cursor; do { const r = await media.list({ cursor }); l.push(...r.objects.map((o) => o.key)); cursor = r.truncated ? r.cursor : null; } while (cursor); return l.sort(); };
/** Todo lo guardado: cada renglón de cada tabla, y los archivos. */
const photo = async () => { const o = {}; for (const { name } of (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%' AND name NOT LIKE '_cf%' ORDER BY name").all()).results) o[name] = (await db.prepare(`SELECT * FROM "${name}"`).all()).results.map((r) => JSON.stringify(r)).sort(); o.R2 = await files(); return o; };
const of = (p, ...words) => Object.fromEntries(Object.entries(p).map(([t, l]) => [t, l.filter((r) => words.some((w) => r.includes(w)))]).filter(([, l]) => l.length)), count = (p) => Object.fromEntries(Object.entries(p).map(([t, l]) => [t, l.length]));
const same = new TextEncoder().encode("el mismo audio en las dos cuentas"), sha = createHash("sha256").update(same).digest("hex"), PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
/** Lo que guarda una persona, por las mismas puertas que usa el estudio. Las dos cuentas suben el mismo archivo. */
async function fill(u) {
  await must(u, "POST", "/api/compositions", { id: "c-" + u.id, title: "Faro" }); const t = await must(u, "POST", "/api/tracks?compositionId=c-" + u.id + "&section=s", same);
  await must(u, "PUT", "/api/nube/pieza/" + sha, same, ORIGIN, { "content-length": String(same.length) }); await must(u, "PUT", "/api/nube/cosa/audio/a1", { base: 0, title: "x", data: {}, files: [{ n: "0", type: "a", size: same.length, parts: [sha] }] });
  const s = (await must(u, "POST", "/api/escenario", { title: "Faro", see: "portada", who: "enlace", mine: true })).d.id; await must(u, "PUT", `/api/escenario/${s}/portada`, PNG); await must(u, "POST", "/api/revision", { title: "Faro" }); await must(u, "POST", "/api/cuenta/acepto", { adulto: true, textos: [{ id: "terminos", version: 1, huella: "a".repeat(64) }] });
  return { track: t.d.id, stage: s };
}
const big = async (u) => { for (let i = 0; i < BIG; i += 100) await Promise.all(Array.from({ length: Math.min(100, BIG - i) }, async (_, j) => { const k = `tracks/${u.id}/c/s/g${i + j}`; await media.put(k, "x"); await db.prepare("INSERT INTO tracks (id, user_id, composition_id, section, instrument, r2_key, created_at) VALUES (?, ?, 'c', 's', 'voz', ?, 1)").bind("g" + u.id + (i + j), u.id, k).run(); })); };
const clean = async () => { const w = await mf.getWorker(); return w.scheduled({ cron: "17 * * * *" }); };
try {
  for (const { sql } of baseCuentas().raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table'").all()) await db.prepare(sql.replace(/\s+/g, " ")).run(); await must(null, "GET", "/api/health");
  const [ana, mariana, leo, jefe] = [await enter("ana@ejemplo.com"), await enter("mariana@ejemplo.com"), await enter("leo@ejemplo.com"), await enter("jefe@ejemplo.com")], it = {}; for (const u of [ana, mariana, leo]) it[u.id] = await fill(u); const before = await photo(); console.log("cuatro cuentas", JSON.stringify(count(before)));

  // Nadie puede borrar la de otro
  const go = (u, clave = CLAVE, body = {}, origin) => call(u, "POST", "/api/cuenta/borrar", { clave, ...body }, origin), tries = { "sin sesión": [await go(null), 401], "con una sesión inventada": [await go({ cookie: ana.cookie.slice(0, -6) + "AAAAAA" }), 401], "con otra contraseña": [await go(leo, "no-es-esta-9"), 403], "desde otra página": [await go(leo, CLAVE, {}, "https://otra.com"), 403], "a un dueño": [await go(jefe), 409], "con GET": [await call(leo, "GET", "/api/cuenta/borrar"), 200], "con DELETE": [await call(leo, "DELETE", "/api/cuenta/borrar"), 405] };
  for (const [t, [r, s]] of Object.entries(tries)) ok("no borra " + t, r.status === s, [r.status, r.d.error]); const strip = (p) => { const { auth_brake, session, ...o } = p; return JSON.stringify(o); }; ok("y nada cambió", strip(await photo()) === strip(before));

  // Leo borra la suya diciendo que es la de Ana: solo cae la de Leo
  const r = await go(leo, CLAVE, { id: ana.id, user_id: ana.id, userId: ana.id, email: ana.email }); ok("Leo borra, y pide la de Ana en el mismo mensaje", r.status === 200, r.d); let now = await photo(); for (const u of [ana, mariana, jefe]) ok("lo de " + u.name + " sigue idéntico", JSON.stringify(of(now, u.id, u.email)) === JSON.stringify(of(before, u.id, u.email)), count(of(now, u.id, u.email)));
  ok("de Leo queda solo lo que la ley pide", JSON.stringify(count(of(now, leo.id, leo.email))) === '{"closed_accounts":1,"legal_yes":1}', count(of(now, leo.id, leo.email))); ok("y ningún archivo suyo", now.R2.length === before.R2.length * 2 / 3, [before.R2.length, now.R2.length]); ok("su sesión ya no abre", (await call(leo, "GET", "/api/me")).status === 401); ok("ni su contraseña", (await call(null, "POST", "/api/auth/sign-in/email", { email: leo.email, password: CLAVE })).status === 401);
  const f = await mf.dispatchFetch(API + "/api/tracks/" + it[ana.id].track + "/file", { headers: { Origin: ORIGIN, Cookie: ana.cookie } }); ok("el audio de Ana, igual al de Leo, todavía suena", Buffer.from(await f.arrayBuffer()).equals(Buffer.from(same)));
  ok("Ana (ana@) no arrastra a Mariana (mariana@)", of(now, mariana.id).user.length === 1);

  // Corte en el peor momento: el último renglón de la base
  const a0 = JSON.stringify(of(await photo(), ana.id, ana.email)); await db.prepare(`CREATE TRIGGER corte BEFORE DELETE ON "user" BEGIN SELECT RAISE(ABORT, 'corte'); END`).run(); const c1 = await go(ana); ok("si la base falla al final, avisa", c1.status === 500, c1); ok("y la cuenta de Ana queda intacta", JSON.stringify(of(await photo(), ana.id, ana.email)) === a0); await db.prepare("DROP TRIGGER corte").run();

  // Se apaga el servidor de golpe, en distintos momentos, con una cuenta grande
  const seen = {}; for (const ms of (process.env.CORTES || "15,40,80,120,160,200,260,340,450").split(",").map(Number)) {
    const u = await enter(`corte${ms}@ejemplo.com`); await fill(u); await big(u); const was = count(of(await photo(), u.id, u.email)); const p = go(u).catch(() => null); await new Promise((s) => setTimeout(s, ms)); for (const pid of children()) process.kill(+pid, "SIGKILL"); await Promise.race([p, new Promise((s) => setTimeout(s, 500))]); await reopen();
    const mid = count(of(await photo(), u.id, u.email)), whole = mid.user === 1; delete mid.auth_brake; const full = JSON.stringify(mid) === JSON.stringify(was), gone = !mid.user && !mid.session && !mid.account && !mid.tracks && !mid.compositions && !mid.cloud_things && !mid.stage_songs; const kind = whole ? "intacta" : mid.R2 ? "borrada, faltan archivos" : "borrada"; seen[kind] = (seen[kind] || 0) + 1;
    ok(`apagón a los ${ms} ms: ${kind}`, whole ? full : gone, { archivos: mid.R2 || 0, de: was.R2 }); if (whole) ok("  y puede volver a pedirlo", (await go(u)).status === 200); else await clean(); ok("  al final no queda ningún archivo", !of(await photo(), u.id).R2);
  }
  console.log("apagones", JSON.stringify(seen)); now = await photo(); ok("después de todo, lo de Ana y Mariana sigue igual", JSON.stringify(of(now, ana.id, ana.email)) === a0 && JSON.stringify(of(now, mariana.id, mariana.email)) === JSON.stringify(of(before, mariana.id, mariana.email)));

  // Dos toques a la vez, y volver con el mismo correo
  const two = await Promise.all([go(ana), go(ana)]); ok("dos pedidos a la vez no hacen daño", two.some((x) => x.status === 200) && two.every((x) => [200, 401, 403].includes(x.status)), two.map((x) => x.status)); const otra = await enter("ana@ejemplo.com"); ok("puede volver con el mismo correo, y empieza de cero", (await call(otra, "GET", "/api/compositions")).d.compositions.length === 0);
} catch (e) { console.log("FALLA", e.stack); bad++; }
await mf.dispose().catch(() => {}); rmSync(dir, { recursive: true, force: true }); console.log(bad ? "FALLAS " + bad : "TODO BIEN"); process.exit(bad ? 1 : 0);
