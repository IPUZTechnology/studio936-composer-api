// Studio 936 — Ganancias: lo que pagan las tiendas, lo que se queda el estudio y lo que le toca a cada artista.
//
//   Del artista:  GET /api/ganancias/mias -> sus canciones por tienda y por mes, lo pagado y lo que tiene por cobrar
//   Del dueño (STUDIO_OWNERS):
//   GET    /api/ganancias               -> { corte, people, reports, payouts }
//   PUT    /api/ganancias/comision      { corte }  -> la parte del estudio, en centésimas de punto (1500 = 15 %). null la cierra
//   POST   /api/ganancias/reporte       { nombre, huella, filas: [[codigo, tienda, mes, escuchas, micro]], seguro } -> sin seguro solo dice qué encontró
//   DELETE /api/ganancias/reporte/:id   -> lo deshace, si ese dinero no se ha pagado ya
//   POST   /api/ganancias/pago          { id, micro, nota }  -> anota un pago que el dueño YA hizo por fuera. De aquí no sale dinero
//   DELETE /api/ganancias/pago/:id
//
// El porcentaje lo deciden los dueños: mientras no lo pongan, nadie puede aceptar un reparto ni salir de verdad a las tiendas.
// Cada canción guarda el corte que aceptó su artista (store_deals, en src/tiendas.js). Cambiar la comisión no toca lo ya aceptado.
// El dinero va en micro-dólares: lo que el distribuidor le entregó al estudio. El redondeo favorece al artista.
import { isOwner } from "./cuentas.js";
import { code, line } from "./escenario.js";
import { gone } from "./cuenta.js";
import { settings, save } from "./ajustes.js";
import { schema as storeSchema } from "./tiendas.js";

export const TOP = { rows: 5000, body: 1e6, cut: 9000, micro: 1e12 };
const ID = /^[A-Za-z0-9_-]{16,24}$/, MONTH = /^20\d\d-(0[1-9]|1[0-2])$/, no = (status, error) => ({ status, body: { error } }), ok = (body) => ({ status: 200, body });
const clean = (v) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20);

const ready = new WeakSet();
async function schema(db) {
  if (ready.has(db)) return; await storeSchema(db);
  for (const q of ["CREATE TABLE IF NOT EXISTS earn_reports (id TEXT PRIMARY KEY, name TEXT NOT NULL, sha TEXT NOT NULL UNIQUE, missed INTEGER NOT NULL DEFAULT 0, by_name TEXT, at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS earn_rows (report_id TEXT NOT NULL, release_id TEXT NOT NULL, user_id TEXT NOT NULL, title TEXT NOT NULL, store TEXT NOT NULL, month TEXT NOT NULL, plays INTEGER NOT NULL, gross INTEGER NOT NULL, net INTEGER NOT NULL, PRIMARY KEY (report_id, release_id, store, month))",
    "CREATE INDEX IF NOT EXISTS earn_rows_user ON earn_rows (user_id)",
    "CREATE TABLE IF NOT EXISTS earn_payouts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, micro INTEGER NOT NULL, note TEXT, by_name TEXT, at INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS earn_payouts_user ON earn_payouts (user_id)"]) await db.prepare(q).run(); ready.add(db);
}
// Las filas cuentan solo si su reporte quedó guardado: se escribe al final, y así un corte a la mitad no deja dinero a medias.
const ROWS = "earn_rows e JOIN earn_reports r ON r.id = e.report_id", DUE = `(SELECT COALESCE(SUM(e.net), 0) FROM ${ROWS} WHERE e.user_id = ?1) - (SELECT COALESCE(SUM(micro), 0) FROM earn_payouts WHERE user_id = ?1)`;

async function mine(db, user) {
  const { results } = await db.prepare(`SELECT e.release_id AS id, e.title, e.store, e.month, SUM(e.plays) AS plays, SUM(e.gross) AS gross, SUM(e.net) AS net FROM ${ROWS} WHERE e.user_id = ? GROUP BY e.release_id, e.store, e.month ORDER BY e.month DESC`).bind(user.id).all();
  const songs = new Map(), months = new Map(); let earned = 0;
  for (const x of results) {
    earned += x.net; months.set(x.month, (months.get(x.month) || 0) + x.net); const s = songs.get(x.id) || { id: x.id, title: x.title, plays: 0, gross: 0, net: 0, stores: new Map() }, t = s.stores.get(x.store) || { store: x.store, plays: 0, gross: 0, net: 0 };
    for (const o of [s, t]) { o.plays += x.plays; o.gross += x.gross; o.net += x.net; } s.stores.set(x.store, t); songs.set(x.id, s);
  }
  const payouts = (await db.prepare("SELECT id, micro, note, at FROM earn_payouts WHERE user_id = ? ORDER BY at DESC LIMIT 100").bind(user.id).all()).results, paid = (await db.prepare("SELECT COALESCE(SUM(micro), 0) AS n FROM earn_payouts WHERE user_id = ?").bind(user.id).first()).n, by = (a, b) => b.net - a.net;
  return { earned, paid, due: earned - paid, songs: [...songs.values()].map((s) => ({ ...s, stores: [...s.stores.values()].sort(by) })).sort(by), months: [...months].map(([month, net]) => ({ month, net })), payouts };
}
async function all(db) {
  const people = (await db.prepare(`SELECT x.user_id AS user, p.id, p.name, SUM(x.net) AS earned, SUM(x.paid) AS paid FROM (SELECT e.user_id, e.net, 0 AS paid FROM ${ROWS} UNION ALL SELECT user_id, 0, micro FROM earn_payouts) x LEFT JOIN stage_people p ON p.user_id = x.user_id GROUP BY x.user_id ORDER BY SUM(x.net) - SUM(x.paid) DESC LIMIT 500`).all()).results;
  const left = await gone(db), reports = (await db.prepare(`SELECT r.id, r.name, r.missed, r.by_name AS by, r.at, COALESCE(SUM(e.gross), 0) AS gross, COALESCE(SUM(e.net), 0) AS net FROM earn_reports r LEFT JOIN earn_rows e ON e.report_id = r.id GROUP BY r.id ORDER BY r.at DESC LIMIT 60`).all()).results, sum = await db.prepare(`SELECT COALESCE(SUM(e.gross), 0) AS gross, COALESCE(SUM(e.net), 0) AS net FROM ${ROWS}`).first();
  const payouts = (await db.prepare("SELECT y.id, p.name, y.micro, y.note, y.by_name AS by, y.at FROM earn_payouts y LEFT JOIN stage_people p ON p.user_id = y.user_id ORDER BY y.at DESC LIMIT 60").all()).results;
  return { corte: (await settings(db)).comision, gross: sum.gross, net: sum.net, people: people.map((p) => ({ id: p.id || "", name: p.name || "", ...(left[p.user] ? { closed: left[p.user].email } : {}), earned: p.earned, paid: p.paid, due: p.earned - p.paid })), reports, payouts };
}
/** Une cada fila con su canción por el ISRC o el UPC, y suma las repetidas. */
async function match(db, rows) {
  const songs = new Map(); for (const s of (await db.prepare("SELECT s.release_id AS id, s.user_id AS user, s.data, s.remote, d.cut FROM store_sends s JOIN store_deals d ON d.release_id = s.release_id WHERE s.link LIKE '%:real'").all()).results) { const r = JSON.parse(s.remote || "{}"); for (const k of [clean(r.isrc), clean(r.upc)]) if (k) songs.set(k, { id: s.id, user: s.user, cut: s.cut, title: JSON.parse(s.data).title || "" }); }
  const out = new Map(), lost = new Map(); let missed = 0;
  for (const f of rows) {
    if (!Array.isArray(f)) throw "filas"; const key = clean(f[0]), store = line(f[1], 40), [, , month, plays, micro] = f; if (!key || !store || !MONTH.test(month) || !Number.isInteger(plays) || plays < 0 || !Number.isInteger(micro) || Math.abs(micro) > TOP.micro) throw "filas";
    const s = songs.get(key); if (!s) { missed += micro; lost.set(key, (lost.get(key) || 0) + micro); continue; } const k = [s.id, store, month].join("|"), o = out.get(k) || { ...s, store, month, plays: 0, gross: 0 }; o.plays += plays; o.gross += micro; out.set(k, o);
  }
  return { list: [...out.values()].map((o) => ({ ...o, net: o.gross - Math.floor(o.gross * o.cut / 10000) })), missed, lost: [...lost].map(([codigo, micro]) => ({ codigo, micro })) };
}

/** Atiende /api/ganancias. Devuelve { status, body }. */
export async function handleEarnings(request, env, user, deps = {}) {
  try { return await route(request, env, user, deps.now ? deps.now() : Date.now()); } catch (e) { if (typeof e === "string") return no(400, e); throw e; }
}
async function route(request, env, user, now) {
  const db = env.DB, way = request.method, [what, id] = new URL(request.url).pathname.split("/").slice(3); if (!user) return no(401, "sin_sesion"); await schema(db);
  if (what === "mias") return way === "GET" ? ok(await mine(db, user)) : no(405, "metodo"); if (!isOwner(env, user)) return no(403, "solo_dueno"); if (!what) return way === "GET" ? ok(await all(db)) : no(405, "metodo");
  let b = {}; if (way === "POST" || way === "PUT") { const t = await request.text(); if (t.length > TOP.body) return no(413, "muy_grande"); try { b = JSON.parse(t) || {}; } catch (_) { return no(400, "pedido"); } } const who = line(user.name, 60) || "Dueño";
  if (what === "comision" && way === "PUT") { if (b.corte !== null && !(Number.isInteger(b.corte) && b.corte >= 0 && b.corte <= TOP.cut)) return no(400, "pedido"); await save(db, "comision", b.corte, who, now); return ok(await all(db)); }
  if (what === "reporte" && way === "POST") {
    const name = line(b.nombre, 80), sha = String(b.huella || ""); if (!name || !/^[a-f0-9]{64}$/.test(sha)) return no(400, "pedido"); if (!Array.isArray(b.filas) || !b.filas.length) return no(400, "filas"); if (b.filas.length > TOP.rows) return no(413, "muy_grande");
    if (await db.prepare("SELECT 1 AS si FROM earn_reports WHERE sha = ?").bind(sha).first()) return no(409, "repetido"); const m = await match(db, b.filas), sum = (k) => m.list.reduce((a, x) => a + x[k], 0);
    if (b.seguro !== true) return ok({ songs: new Set(m.list.map((x) => x.id)).size, gross: sum("gross"), net: sum("net"), missed: m.missed, lost: m.lost.slice(0, 20) }); if (!m.list.length) return no(409, "nada");
    const key = code(); await db.prepare("INSERT INTO earn_rows (report_id, release_id, user_id, title, store, month, plays, gross, net) SELECT ?1, j.value ->> 'id', j.value ->> 'user', j.value ->> 'title', j.value ->> 'store', j.value ->> 'month', j.value ->> 'plays', j.value ->> 'gross', j.value ->> 'net' FROM json_each(?2) j").bind(key, JSON.stringify(m.list)).run();
    const r = await db.prepare("INSERT OR IGNORE INTO earn_reports (id, name, sha, missed, by_name, at) VALUES (?, ?, ?, ?, ?, ?)").bind(key, name, sha, m.missed, who, now).run(); if (!r.meta.changes) { await db.prepare("DELETE FROM earn_rows WHERE report_id = ?").bind(key).run(); return no(409, "repetido"); } return ok(await all(db));
  }
  if (what === "reporte" && way === "DELETE") { // no se deshace si a alguien ya se le pagó con ese dinero
    if (!ID.test(id || "")) return no(404, "no_esta");
    const r = await db.prepare(`DELETE FROM earn_reports WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM (SELECT user_id, SUM(net) AS n FROM earn_rows WHERE report_id = ?1 GROUP BY user_id) x WHERE x.n > 0 AND (SELECT COALESCE(SUM(e.net), 0) FROM ${ROWS} WHERE e.user_id = x.user_id) - x.n < (SELECT COALESCE(SUM(micro), 0) FROM earn_payouts p WHERE p.user_id = x.user_id))`).bind(id).run();
    if (!r.meta.changes) return (await db.prepare("SELECT 1 AS si FROM earn_reports WHERE id = ?").bind(id).first()) ? no(409, "ya_pagado") : no(404, "no_esta"); await db.prepare("DELETE FROM earn_rows WHERE report_id = ?").bind(id).run(); return ok(await all(db));
  }
  if (what === "pago" && way === "POST") {
    if (!ID.test(b.id || "") || !Number.isInteger(b.micro) || b.micro <= 0) return no(400, "pedido"); const p = await db.prepare("SELECT user_id FROM stage_people WHERE id = ?").bind(b.id).first(); if (!p) return no(404, "no_esta");
    const r = await db.prepare(`INSERT INTO earn_payouts (id, user_id, micro, note, by_name, at) SELECT ?2, ?1, ?3, ?4, ?5, ?6 WHERE ${DUE} >= ?3`).bind(p.user_id, code(), b.micro, line(b.nota, 120), who, now).run(); return r.meta.changes ? ok(await all(db)) : no(409, "de_mas");
  }
  if (what === "pago" && way === "DELETE") { const r = ID.test(id || "") && await db.prepare("DELETE FROM earn_payouts WHERE id = ?").bind(id).run(); return r && r.meta.changes ? ok(await all(db)) : no(404, "no_esta"); }
  return no(404, "no_esta");
}
