// Studio 936 — Cuentas y permisos: quién puede usar la IA, la letra automática y separar canales, y cuánto.
//
//   GET    /api/cuentas?q=&grupo=&desde=   -> la lista, de a 50. Solo el dueño
//   PUT    /api/cuentas  { email, grupo, ia, letra, canales, creditos, minutos } -> guarda los permisos de una cuenta
//   DELETE /api/cuentas?email=             -> quita una cuenta que se agregó y todavía no se ha registrado
//
// STUDIO_OWNERS (secreto): los correos de los dueños, separados por coma. Solo se cambia en Cloudflare: desde la pantalla
// nadie se puede nombrar dueño ni cambiarle los permisos a uno.
// OJO: mientras los correos estén apagados (src/correo.js), el correo de un dueño tiene que estar registrado en el estudio ANTES de
// ponerlo ahí, y un permiso que espera a alguien lo toma quien se registre con ese correo. Prendidos, una cuenta nueva no entra sin confirmarlo.
//
// Un plan pagado (src/planes.js) se suma a lo guardado aquí: mientras está vigente, abre la IA, la letra y separar canales con sus límites.
//
// STUDIO_AI_ACCOUNTS sigue valiendo para las cuentas que no tengan permisos guardados aquí. Lo guardado aquí manda.

import { settings } from "./ajustes.js";
import { activePlan, planOf, planSql, planTable, untilSql } from "./planes.js";

export const LIMITS = { credits: 500, minutes: 600, songs: 10 };
const TOP = { credits: 5000, minutes: 6000 }, PAGE = 50, EMAIL = /^[^\s@<>"',;]{1,64}@[a-z0-9.-]{1,180}\.[a-z]{2,24}$/, NOTHING = { group: "cliente", ia: false, letra: false, canales: false, ...LIMITS };
const listed = (s) => String(s || "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean), mail = (s) => String(s || "").trim().toLowerCase();
/** Separar canales con licencia para vender (src/separar.js). Sin esa clave solo está el motor de prueba, que es del equipo. */
export const licensed = (env) => !!env.STUDIO_MUSICAI_API_KEY;
export const isOwner = (env, user) => !!user && !!user.email && listed(env.STUDIO_OWNERS).includes(mail(user.email));

const TABLE = `CREATE TABLE IF NOT EXISTS ai_access (
  email TEXT PRIMARY KEY, grp TEXT NOT NULL, ia INTEGER NOT NULL, letra INTEGER NOT NULL, canales INTEGER NOT NULL,
  credits INTEGER NOT NULL, minutes INTEGER NOT NULL, changed_by TEXT, changed_at INTEGER NOT NULL)`;

/** Lo que esta cuenta puede usar. Es la única función que decide un permiso. */
export async function accessOf(env, user, now = Date.now()) {
  const may = await savedAccess(env, user), plan = may.owner || !user?.email ? null : await activePlan(env, mail(user.email), now);
  return plan ? { ...may, ia: true, letra: true, canales: may.canales || (licensed(env) && plan.songs > 0), credits: Math.max(plan.credits, may.ia ? may.credits : 0), minutes: Math.max(plan.minutes, may.letra ? may.minutes : 0), songs: Math.max(plan.songs, may.canales ? may.songs : 0), plan } : may;
}
async function savedAccess(env, user) {
  const email = mail(user && user.email); if (!email) return { ...NOTHING, owner: false };
  if (isOwner(env, user)) return { group: "dueno", ia: true, letra: true, canales: true, ...LIMITS, owner: true };
  await env.DB.prepare(TABLE).run();
  const r = await env.DB.prepare("SELECT grp, ia, letra, canales, credits, minutes FROM ai_access WHERE email = ?").bind(email).first();
  // Sin el motor con licencia, un cliente no separa aunque la base diga otra cosa.
  if (r) return { group: r.grp, ia: !!r.ia, letra: !!r.letra, canales: !!r.canales && (r.grp === "equipo" || licensed(env)), credits: r.credits, minutes: r.minutes, songs: LIMITS.songs, owner: false };
  return listed(env.STUDIO_AI_ACCOUNTS).includes(email) ? { group: "equipo", ia: true, letra: true, canales: true, ...LIMITS, owner: false } : { ...NOTHING, owner: false };
}

// Todas las personas registradas, más las que se agregaron y no han entrado, con sus permisos ya resueltos igual que en accessOf.
const PEOPLE = (now, sells) => `WITH who AS (
    SELECT u.id AS id, u.name AS name, lower(u.email) AS email FROM "user" u
    UNION ALL SELECT NULL, '', a.email FROM ai_access a WHERE NOT EXISTS (SELECT 1 FROM "user" u WHERE lower(u.email) = a.email)),
  base AS (SELECT w.*, a.email IS NOT NULL AS saved, w.email IN (SELECT value FROM json_each(?1)) AS own, w.email IN (SELECT value FROM json_each(?2)) AS old,
      a.grp, a.ia, a.letra, a.canales, a.credits, a.minutes, a.changed_by, a.changed_at FROM who w LEFT JOIN ai_access a ON a.email = w.email),
  p AS (SELECT id, name, email, CASE WHEN own THEN 'dueno' WHEN saved THEN grp WHEN old THEN 'equipo' ELSE 'cliente' END AS grp,
      CASE WHEN own THEN 1 WHEN saved THEN ia ELSE old END AS ia, CASE WHEN own THEN 1 WHEN saved THEN letra ELSE old END AS letra,
      CASE WHEN own THEN 1 WHEN saved THEN (canales AND (grp = 'equipo' OR ${sells ? 1 : 0})) ELSE old END AS canales,
      CASE WHEN own OR NOT saved THEN ${LIMITS.credits} ELSE credits END AS credits, CASE WHEN own OR NOT saved THEN ${LIMITS.minutes} ELSE minutes END AS minutes, changed_by, changed_at, CASE WHEN own THEN '' ELSE COALESCE(l.plan, '') END AS plan FROM base LEFT JOIN ${planSql(now)} l ON l.account = base.email)`;
const KINDS = { todas: "1", equipo: "grp IN ('dueno', 'equipo')", clientes: "grp = 'cliente'", plan: "plan <> ''", ninguno: "ia + letra + canales = 0 AND plan = ''" };
const lists = (env) => [JSON.stringify(listed(env.STUDIO_OWNERS)), JSON.stringify(listed(env.STUDIO_AI_ACCOUNTS))];
const when = (v) => { const t = v == null ? NaN : new Date(typeof v === "number" && v < 1e11 ? v * 1000 : v).getTime(); return Number.isFinite(t) ? t : null; };
const show = (r, planes) => ({ id: r.id, name: r.name || "", email: r.email, group: r.grp, ia: !!r.ia, letra: !!r.letra, canales: !!r.canales, credits: r.credits, minutes: r.minutes, used: r.used || 0, heard: Math.ceil((r.heard || 0) / 60), seen: when(r.seen), changedBy: r.changed_by || "", changedAt: r.changed_at || null, plan: planOf(r.plan, r.until, planes) });
const FULL = `SELECT p.*, (SELECT SUM(credits) FROM ai_usage x WHERE x.user_id = p.id AND x.created_at >= ?3) AS used,
  (SELECT SUM(in_tokens) FROM ai_usage x WHERE x.user_id = p.id AND x.task = 'letra' AND x.created_at >= ?3) AS heard,
  (SELECT MAX(updatedAt) FROM session s WHERE s.userId = p.id) AS seen, ${untilSql} AS until FROM p`;
const one = async (env, since, email, now) => { const r = await env.DB.prepare(`${PEOPLE(now, licensed(env))} ${FULL} WHERE p.email = ?4`).bind(...lists(env), since, email).first(); return r && show(r, (await settings(env.DB)).planes); };
/** Cuántas cuentas hay de cada clase, sin contar dueños ni equipo, y cuánta IA de este mes gastaron los dueños y el equipo (micro-dólares). */
export async function census(env, since, now) {
  await env.DB.prepare(TABLE).run(); await planTable(env.DB);
  const r = await env.DB.prepare(`${PEOPLE(now, licensed(env))} SELECT COALESCE(SUM(grp = 'cliente' AND plan = ''), 0) AS free, COALESCE(SUM(plan = 'musico'), 0) AS musico, COALESCE(SUM(plan = 'pro'), 0) AS pro,
    (SELECT COALESCE(SUM(x.cost_micro), 0) FROM ai_usage x JOIN p q ON q.id = x.user_id WHERE q.grp <> 'cliente' AND x.created_at >= ?3) AS own FROM p WHERE id IS NOT NULL`).bind(...lists(env), since).first();
  return { ...r };
}
const whole = (v, top) => Number.isInteger(v) && v >= 0 && v <= top;

/** Atiende /api/cuentas. since: el comienzo del mes; schema: crea la tabla del gasto. Devuelve { status, body }. */
export async function handleAccounts(request, env, user, { since, schema, now = Date.now() }) {
  const no = (status, error) => ({ status, body: { error } });
  if (!user) return no(401, "sin_sesion"); if (!isOwner(env, user)) return no(403, "solo_dueno");
  await schema(env.DB); await env.DB.prepare(TABLE).run(); await planTable(env.DB); const q = new URL(request.url).searchParams;
  if (request.method === "GET") {
    const kind = q.get("grupo") || "todas", find = mail(q.get("q")).slice(0, 80), from = Number(q.get("desde") || 0);
    if (!Object.hasOwn(KINDS, kind) || !whole(from, 1e6)) return no(400, "pedido");
    const { planes } = await settings(env.DB), n = await env.DB.prepare(`${PEOPLE(now, licensed(env))} SELECT ${Object.entries(KINDS).map(([k, w]) => `COALESCE(SUM(${w}), 0) AS ${k}`).join(", ")} FROM p`).bind(...lists(env)).first();
    const { results } = await env.DB.prepare(`${PEOPLE(now, licensed(env))} ${FULL} WHERE (${KINDS[kind]}) AND (?4 = '' OR instr(p.email, ?4) OR instr(lower(p.name), ?4)) ORDER BY p.grp = 'dueno' DESC, p.id IS NULL, p.grp = 'equipo' DESC, p.email LIMIT ?5 OFFSET ?6`)
      .bind(...lists(env), since, find, PAGE + 1, from).all();
    return { status: 200, body: { accounts: results.slice(0, PAGE).map((r) => show(r, planes)), more: results.length > PAGE, counts: n, tops: TOP, sells: licensed(env) } };
  }
  if (request.method === "DELETE") {
    const email = mail(q.get("email")); if (!EMAIL.test(email)) return no(400, "correo");
    const r = await env.DB.prepare(`DELETE FROM ai_access WHERE email = ? AND NOT EXISTS (SELECT 1 FROM "user" u WHERE lower(u.email) = ai_access.email)`).bind(email).run();
    return r.meta.changes ? { status: 200, body: { ok: true } } : no(409, "registrada");
  }
  if (request.method !== "PUT") return no(405, "metodo");
  let b; try { const t = await request.text(); if (t.length > 2000) return no(413, "pedido"); b = JSON.parse(t); } catch (_) { return no(400, "pedido"); }
  const email = typeof b?.email === "string" ? mail(b.email) : ""; if (!EMAIL.test(email)) return no(400, "correo");
  if (isOwner(env, { email })) return no(409, "dueno");
  if (!["equipo", "cliente"].includes(b.grupo) || ![b.ia, b.letra, b.canales].every((x) => typeof x === "boolean") || !whole(b.creditos, TOP.credits) || !whole(b.minutos, TOP.minutes)) return no(400, "pedido");
  if (b.canales && b.grupo !== "equipo" && !licensed(env)) return no(409, "sin_licencia");
  if (b.nueva && await one(env, since, email, now)) return no(409, "ya_esta");
  await env.DB.prepare(`INSERT INTO ai_access (email, grp, ia, letra, canales, credits, minutes, changed_by, changed_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
    ON CONFLICT(email) DO UPDATE SET grp = ?2, ia = ?3, letra = ?4, canales = ?5, credits = ?6, minutes = ?7, changed_by = ?8, changed_at = ?9`)
    .bind(email, b.grupo, +b.ia, +b.letra, +b.canales, b.creditos, b.minutos, String(user.name || "Dueño").slice(0, 80), now).run();
  return { status: 200, body: { account: await one(env, since, email, now) } };
}
