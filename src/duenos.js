// Studio 936 — Lo de los dueños: los nueve puntos de la Librería. Todo aquí es solo para quien esté en STUDIO_OWNERS.
//
//   GET  /api/duenos             -> lo que espera: { waiting, reports, pays, missing, spent, cap }
//   GET  /api/duenos/conexiones  -> cada servicio, en qué está, si está prendido y cuánto va este mes. De una clave solo se dice si está puesta
//   PUT  /api/duenos/conexiones  { id, on }        -> prende o apaga un servicio para todos
//   POST /api/duenos/probar      { id }            -> lo llama de verdad, sin gastar: { ok, why }
//   GET  /api/duenos/gasto       -> el mes: por día, por tarea y por persona, y el tope
//   PUT  /api/duenos/tope        { dolares }
//   GET y PUT /api/duenos/planes { musico, pro }   -> qué trae cada plan al mes
//
//   GET  /api/duenos/negocio     -> lo real del mes (cuentas, entradas y gasto) y lo que los dueños han puesto
//   PUT  /api/duenos/negocio     { invested, months, … } -> guarda solo lo que viene; null lo vuelve a lo de antes
//
// Los reportes del Escenario siguen en /api/escenario/mio. El dinero va en micro-dólares y el mes y los días, en hora UTC.
import { accessOf, census, isOwner } from "./cuentas.js";
import { monthStart, schema } from "./ai.js";
import { settings, save, turn, business, patchBusiness } from "./ajustes.js";
import { earned, orphans } from "./planes.js";
import { LINKS, stateOf } from "./conexiones.js";
import { pending } from "./revision.js";
import { reported } from "./escenario.js";
import { masters, TOPS } from "./motor.js";

const DAY = 864e5, MILLION = 1e6, CAP = { min: 1, max: 1000 }, PLAN = { credits: 5000, minutes: 6000, songs: 100 };
const ok = (body) => ({ status: 200, body }), no = (status, error) => ({ status, body: { error } }), whole = (v, top, min = 0) => Number.isInteger(v) && v >= min && v <= top;
const spentOf = async (db, since) => (await db.prepare("SELECT COALESCE(SUM(cost_micro), 0) AS n FROM ai_usage WHERE created_at >= ?").bind(since).first()).n;
const byTask = async (db, since) => (await db.prepare("SELECT task, SUM(cost_micro) AS micro, COUNT(*) AS n, SUM(in_tokens) AS tokens FROM ai_usage WHERE created_at >= ? GROUP BY task ORDER BY micro DESC").bind(since).all()).results;

async function links(env, since) {
  const on = (await settings(env.DB)).prendidas, tasks = await byTask(env.DB, since);
  return LINKS.map((l) => ({ id: l.id, state: stateOf(l, env), ...(l.id in on ? { on: on[l.id] } : {}), keys: l.keys.map((k) => ({ name: k.name, set: !!env[k.name], ...(k.backup ? { backup: true } : {}) })), test: !!l.probe && stateOf(l, env) !== "falta", micro: tasks.filter((t) => (l.tasks || [l.id]).includes(t.task)).reduce((a, t) => a + t.micro, 0) }));
}
async function spend(env, now, since) {
  const db = env.DB, days = Array(Math.floor((now - since) / DAY) + 1).fill(0);
  for (const r of (await db.prepare("SELECT CAST((created_at - ?1) / 86400000 AS INTEGER) AS d, SUM(cost_micro) AS micro FROM ai_usage WHERE created_at >= ?1 GROUP BY d").bind(since).all()).results) if (r.d < days.length) days[r.d] = r.micro;
  const { results } = await db.prepare(`SELECT x.user_id, u.name, u.email, SUM(x.cost_micro) AS micro FROM ai_usage x LEFT JOIN "user" u ON u.id = x.user_id WHERE x.created_at >= ? GROUP BY x.user_id ORDER BY micro DESC LIMIT 6`).bind(since).all(), people = [];
  for (const r of results) if (r.micro > 0) people.push({ name: r.name || r.email || "", group: r.email ? (await accessOf(env, { email: r.email })).group : "", micro: r.micro });
  return { since, now, days, spent: days.reduce((a, v) => a + v, 0), cap: (await settings(db)).tope, caps: CAP, tasks: (await byTask(db, since)).map((t) => ({ task: t.task, micro: t.micro, n: t.n, ...(["letra", "separar"].includes(t.task) ? { seconds: t.tokens } : {}) })), people, master: { n: await masters(db, since), top: TOPS.month } };
}
// split: en qué está separar canales, para no prometer canciones que todavía no se pueden dar.
const plans = async (env) => ({ plans: (await settings(env.DB)).planes, tops: PLAN, split: stateOf(LINKS.find((l) => l.id === "separar"), env) });
// Lo que se puede poner en «Negocio» y hasta cuánto. Dólares al mes, cuentas, o de 0 a 1 en use.
const FIELDS = { free: 1e6, musico: 1e5, pro: 1e5, gift: 5000, use: 1, fee: 50, fee0: 10, invested: 1e7, months: 120, cloud: 1e6, ia: 1e6, work: 1e6, ads: 1e6 };
const MASTER = 2200000; // un máster completo en RoEx, en micro-dólares
async function trade(env, now, since) {
  const db = env.DB, people = await census(env, since, now), s = await settings(db), all = await spentOf(db, since), full = await masters(db, since) * MASTER;
  return { saved: await business(db), plans: s.planes, cap: s.tope, now, real: { free: people.free, musico: people.musico, pro: people.pro, own: people.own + full, clients: all - people.own, ...(await earned(db, since)) } };
}
async function probe(env, id, get) {
  const l = LINKS.find((x) => x.id === id); if (!l?.probe) return no(400, "pedido"); if (stateOf(l, env) === "falta") return ok({ ok: false, why: "clave_falta" });
  try { await l.probe(env, get); return ok({ ok: true }); } catch (e) { console.warn("Conexión", id, e.status || e.name); return ok({ ok: false, why: [401, 403].includes(e.status) ? "clave_mala" : e.status === 402 ? "saldo" : e.status === 429 ? "limite" : e.status ? "servicio" : "red" }); }
}

/** Atiende /api/duenos. Devuelve { status, body }. */
export async function handleOwners(request, env, user, deps = {}) {
  const now = deps.now ? deps.now() : Date.now(), since = monthStart(now), db = env.DB, way = request.method, part = new URL(request.url).pathname.split("/").slice(3).join("/");
  if (!user) return no(401, "sin_sesion"); if (!isOwner(env, user)) return no(403, "solo_dueno"); await schema(db);
  let b = null; if (way !== "GET") { const t = await request.text(); if (t.length > 2000) return no(413, "pedido"); try { b = JSON.parse(t); } catch (_) {} if (!b || typeof b !== "object") return no(400, "pedido"); }
  if (way === "GET") {
    if (part === "") { const s = await settings(db); return ok({ waiting: await pending(db), reports: await reported(db), pays: await orphans(db), missing: LINKS.filter((l) => stateOf(l, env) === "falta").length, spent: await spentOf(db, since), cap: s.tope }); }
    if (part === "conexiones") return ok({ links: await links(env, since) });
    if (part === "gasto") return ok(await spend(env, now, since));
    if (part === "planes") return ok(await plans(env));
    if (part === "negocio") return ok(await trade(env, now, since));
  }
  if (way === "POST" && part === "probar") return probe(env, b.id, deps.fetch || fetch);
  if (way === "PUT") {
    if (part === "conexiones") { if (typeof b.on !== "boolean" || typeof b.id !== "string" || !Object.hasOwn((await settings(db)).prendidas, b.id)) return no(400, "pedido"); await turn(db, b.id, b.on, user.name, now); return ok({ links: await links(env, since) }); }
    if (part === "tope") { if (!whole(b.dolares, CAP.max, CAP.min)) return no(400, "pedido"); await save(db, "tope", b.dolares * MILLION, user.name, now); return ok(await spend(env, now, since)); }
    if (part === "negocio") {
      const list = Object.entries(b); if (!list.length || !list.every(([k, v]) => Object.hasOwn(FIELDS, k) && (v === null || (Number.isFinite(v) && v >= 0 && v <= FIELDS[k])))) return no(400, "pedido");
      await patchBusiness(db, b, user.name, now); return ok({ saved: await business(db) });
    }
    if (part === "planes") {
      const clean = {}; for (const k of ["musico", "pro"]) { const p = b[k]; if (!p || Object.entries(PLAN).some(([f, top]) => !whole(p[f], top))) return no(400, "pedido"); clean[k] = { credits: p.credits, minutes: p.minutes, songs: p.songs }; }
      if (clean.musico.songs) return no(409, "solo_pro"); await save(db, "planes", clean, user.name, now); return ok(await plans(env));
    }
  }
  return ["", "conexiones", "gasto", "planes", "negocio", "tope", "probar"].includes(part) ? no(405, "metodo") : no(404, "no_esta");
}
