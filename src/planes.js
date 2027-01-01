// Studio 936 — Planes: Autopilot cobra y avisa; el estudio abre lo que el plan permite.
//
//   POST /api/pagos/autopilot  -> el aviso de pago de Autopilot, firmado (X-Autopilot-Signature). Sin sesión
//   GET  /api/cuentas/pagos?desde=  -> los pagos, de a 50. Solo el dueño
//   PUT  /api/cuentas/pagos  { ref, accion: "asignar" | "terminar" | "seguir", email } -> arregla un pago. Solo el dueño
//
// STUDIO_PAY_SECRET (secreto): el que da Autopilot al elegir la conexión del aviso. Sin él no se recibe nada: la venta queda apagada.
// El plan se reconoce por el código (SKU) del producto en Autopilot: S936-MUSICO-MES, S936-MUSICO-ANO, S936-PRO-MES, S936-PRO-ANO.
// Se guarda un renglón por pago y las fechas se calculan otra vez con todos los pagos de la cuenta: por eso un aviso repetido,
// tarde o una devolución no descuadran nada. Una devolución, aunque sea de una parte, cierra ese pago.
// Lo que trae cada plan (créditos, minutos y canciones para separar) lo ponen los dueños: settings(db).planes, en src/ajustes.js.
//
// Lo que tiene que mandar Autopilot, con la firma del cuerpo tal como sale (sha256= y el HMAC-SHA256 en hexadecimal):
//   { type: "payment.received" | "payment.refunded", mode: "live", occurredAt,
//     payment: { ref, payerEmail, amount, currency, paidAt, receiptNo }, record: { lines: [{ sku, qty: 1 }] } }
// ref es siempre el mismo para un pago y su devolución. Cada mes o año que se cobra es un pago nuevo, con otro ref.
import { settings } from "./ajustes.js";

export const PLANS = { musico: { rank: 1 }, pro: { rank: 2 } };
/** Días de espera después de vencido: el cobro del mes siguiente puede tardar, y mientras tanto no se le corta a quien sí está pagando. */
export const GRACE = 3 * 864e5;
const SKU = /^S936-(MUSICO|PRO)-(MES|ANO)$/, MAX = 64000, PAGE = 50;
const TABLE = `CREATE TABLE IF NOT EXISTS plan_pays (
  ref TEXT PRIMARY KEY, account TEXT NOT NULL, payer TEXT NOT NULL, plan TEXT NOT NULL, months INTEGER NOT NULL, state TEXT NOT NULL,
  amount TEXT NOT NULL, receipt TEXT NOT NULL, paid_at INTEGER NOT NULL, from_at INTEGER NOT NULL, starts INTEGER, ends INTEGER, changed_by TEXT)`;
const ready = new WeakSet();
export const planTable = async (db) => { if (ready.has(db)) return; await db.prepare(TABLE).run(); await db.prepare("CREATE INDEX IF NOT EXISTS plan_pays_account ON plan_pays (account)").run(); ready.add(db); };
const text = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, n) : ""), mail = (v) => text(v, 250).toLowerCase();
const time = (v) => { const t = v == null || v === "" ? NaN : new Date(typeof v === "number" && v < 1e11 ? v * 1000 : v).getTime(); return Number.isFinite(t) ? t : null; };

/** Un mes después del 31 de enero es el último día de febrero, no el 3 de marzo. */
export function addMonths(t, n) { const d = new Date(t), day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate())); return d.getTime(); }

/**
 * Las fechas de cada pago vigente. Renovar antes suma al final. Subir de plan empieza ya, y los días que quedaban del plan
 * menor siguen después. Bajar de plan empieza cuando se acaba el mayor. pays: [{ ref, plan, months, from }].
 */
export function schedule(pays) {
  const done = [];
  for (const p of [...pays].sort((a, b) => a.from - b.from || (a.ref < b.ref ? -1 : 1))) {
    const rank = PLANS[p.plan].rank, starts = Math.max(p.from, ...done.filter((x) => PLANS[x.plan].rank >= rank).map((x) => x.ends)), ends = addMonths(starts, p.months);
    for (const x of done) if (PLANS[x.plan].rank < rank && x.ends > starts) { if (x.starts >= starts) x.starts += ends - starts; x.ends += ends - starts; }
    done.push({ ...p, starts, ends });
  }
  return done;
}

/** Vuelve a calcular los pagos de una cuenta. Si nadie se ha registrado con ese correo, el plan espera sin gastar días. */
async function settle(db, account) {
  const who = await db.prepare(`SELECT createdAt AS born FROM "user" WHERE lower(email) = ?`).bind(account).first(); if (!who) return false;
  const born = time(who.born) || 0, { results } = await db.prepare("SELECT ref, plan, months, from_at FROM plan_pays WHERE account = ? AND state = 'activo'").bind(account).all();
  for (const x of schedule(results.map((r) => ({ ref: r.ref, plan: r.plan, months: r.months, from: Math.max(r.from_at, born) })))) await db.prepare("UPDATE plan_pays SET starts = ?, ends = ? WHERE ref = ? AND account = ? AND state = 'activo'").bind(x.starts, x.ends, x.ref, account).run();
  return true;
}

// El plan vigente de cada cuenta: el mayor de los que cubren este momento, y hasta cuándo va contando lo ya renovado.
export const planSql = (now) => `(SELECT account, CASE MAX(CASE plan WHEN 'pro' THEN 2 ELSE 1 END) WHEN 2 THEN 'pro' ELSE 'musico' END AS plan FROM plan_pays WHERE state = 'activo' AND starts <= ${Math.trunc(now)} AND ends > ${Math.trunc(now - GRACE)} GROUP BY account)`;
export const untilSql = "(SELECT MAX(ends) FROM plan_pays x WHERE x.account = p.email AND x.state = 'activo' AND x.plan = p.plan)";
export const planOf = (plan, until, planes) => (Object.hasOwn(PLANS, plan || "") ? { id: plan, until, credits: planes[plan].credits, minutes: planes[plan].minutes, songs: planes[plan].songs } : null);

/** El plan pagado de esta cuenta ahora mismo, o null. */
export async function activePlan(env, email, now = Date.now()) {
  await planTable(env.DB);
  if (await env.DB.prepare("SELECT 1 AS si FROM plan_pays WHERE account = ? AND state = 'activo' AND starts IS NULL LIMIT 1").bind(email).first()) await settle(env.DB, email);
  const r = await env.DB.prepare(`SELECT p.*, ${untilSql} AS until FROM (SELECT account AS email, plan FROM ${planSql(now)} WHERE account = ?) p`).bind(email).first();
  return r ? planOf(r.plan, r.until, (await settings(env.DB)).planes) : null;
}

async function signed(secret, body, header) {
  const m = /^sha256=([0-9a-f]{64})$/.exec(header || ""); if (!m) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, Uint8Array.from(m[1].match(/../g), (h) => parseInt(h, 16)), body);
}

async function readCapped(request) {
  if (Number(request.headers.get("Content-Length") || 0) > MAX) return null;
  const parts = []; let n = 0; const r = request.body?.getReader(); if (!r) return new Uint8Array();
  for (;;) { const { done, value } = await r.read(); if (done) break; n += value.byteLength; if (n > MAX) { await r.cancel().catch(() => {}); return null; } parts.push(value); }
  const all = new Uint8Array(n); let at = 0; for (const p of parts) { all.set(p, at); at += p.byteLength; } return all;
}

/** El aviso de Autopilot. Un 200 quiere decir «recibido»: con otra respuesta, Autopilot lo vuelve a mandar. */
export async function handlePayNotice(request, env, { now = Date.now() } = {}) {
  const out = (status, body) => ({ status, body });
  if (request.method !== "POST") return out(405, { error: "metodo" });
  const secret = String(env.STUDIO_PAY_SECRET || "").trim(); if (secret.length < 16) return out(503, { error: "apagado" });
  const raw = await readCapped(request); if (!raw) return out(413, { error: "pedido" });
  if (!await signed(secret, raw, request.headers.get("X-Autopilot-Signature"))) return out(401, { error: "firma" });
  let e; try { e = JSON.parse(new TextDecoder().decode(raw)); } catch (_) { return out(400, { error: "pedido" }); }
  const skip = (why) => out(200, { ok: true, sinCambios: why }), kind = e?.type; if (kind !== "payment.received" && kind !== "payment.refunded") return skip("tipo");
  const p = e.payment && typeof e.payment === "object" ? e.payment : {}, id = text(p.ref, 120), lines = Array.isArray(e.record?.lines) ? e.record.lines : [];
  const test = e.mode !== "live"; // un pago de prueba se anota para verlo llegar, pero no abre nada
  const ours = lines.filter((l) => /^S936-/i.test(text(l?.sku, 40))); if (!id) return out(400, { error: "pedido" });
  if (!ours.length && !test) return skip("otro_producto"); // la compañía puede vender otras cosas
  const m = ours.length === 1 && Number(ours[0].qty) === 1 ? SKU.exec(text(ours[0].sku, 40).toUpperCase()) : null;
  const ref = test ? "prueba:" + (ours.length ? id : "conexion") : id, state = test ? "prueba" : kind === "payment.refunded" ? "devuelto" : m ? "activo" : "revisar";
  const payer = mail(p.payerEmail), paid = Math.min(time(p.paidAt) || time(e.occurredAt) || now, now), amount = (Number.isFinite(p.amount) ? String(p.amount) : "?") + " " + text(p.currency, 3);
  await planTable(env.DB);
  // Una devolución que llega antes que su pago también queda anotada: así el pago atrasado ya no abre el plan.
  await env.DB.prepare(`INSERT INTO plan_pays (ref, account, payer, plan, months, state, amount, receipt, paid_at, from_at) VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
    ON CONFLICT(ref) DO UPDATE SET state = excluded.state, paid_at = CASE WHEN excluded.state = 'prueba' THEN excluded.paid_at ELSE paid_at END WHERE excluded.state IN ('devuelto', 'prueba')`)
    .bind(ref, payer, m ? m[1].toLowerCase() : "", m ? (m[2] === "ANO" ? 12 : 1) : 0, state, amount, text(p.receiptNo, 40), paid).run();
  if (test) return out(200, { ok: true, prueba: true });
  const { account } = await env.DB.prepare("SELECT account FROM plan_pays WHERE ref = ?").bind(ref).first(); await settle(env.DB, account);
  return out(200, { ok: true });
}

/** Lo que entró por planes desde ese momento, en dólares; others: pagos en otra moneda, que no se suman. */
export async function earned(db, since) {
  await planTable(db); const { results } = await db.prepare("SELECT amount FROM plan_pays WHERE state IN ('activo', 'terminado') AND paid_at >= ?").bind(since).all(), o = { dollars: 0, pays: 0, others: 0 };
  for (const { amount } of results) { const m = /^(\d+(?:\.\d+)?) USD$/i.exec(amount); if (m) { o.dollars += Number(m[1]); o.pays++; } else o.others++; } o.dollars = Math.round(o.dollars * 100) / 100; return o;
}
/** Pagos que nadie está usando: llegaron con un correo que no tiene cuenta. */
export async function orphans(db) { await planTable(db); return (await db.prepare(`SELECT COUNT(*) AS n FROM plan_pays y WHERE y.state = 'activo' AND NOT EXISTS (SELECT 1 FROM "user" u WHERE lower(u.email) = y.account)`).first()).n; }

const show = (r) => ({ ref: r.ref, email: r.account, payer: r.payer, plan: r.plan, months: r.months, state: r.state === "activo" && !r.starts ? "espera" : r.state, amount: r.amount, receipt: r.receipt, paid: r.paid_at, starts: r.starts, ends: r.ends, changedBy: r.changed_by || "", known: !!r.known });
const PAYS = `SELECT y.*, EXISTS (SELECT 1 FROM "user" u WHERE lower(u.email) = y.account) AS known FROM plan_pays y`;

/** Atiende /api/cuentas/pagos. Quien llama ya revisó que es el dueño. */
export async function handlePays(request, env, user, { now = Date.now() } = {}) {
  const no = (status, error) => ({ status, body: { error } }); await planTable(env.DB);
  if (request.method === "GET") {
    const from = Number(new URL(request.url).searchParams.get("desde") || 0); if (!Number.isInteger(from) || from < 0 || from > 1e6) return no(400, "pedido");
    const { results } = await env.DB.prepare(`${PAYS} ORDER BY y.paid_at DESC, y.ref LIMIT ? OFFSET ?`).bind(PAGE + 1, from).all();
    return { status: 200, body: { on: String(env.STUDIO_PAY_SECRET || "").trim().length >= 16, pays: results.slice(0, PAGE).map(show), more: results.length > PAGE } };
  }
  if (request.method !== "PUT") return no(405, "metodo");
  let b; try { const t = await request.text(); if (t.length > 2000) return no(413, "pedido"); b = JSON.parse(t); } catch (_) { return no(400, "pedido"); }
  const ref = typeof b?.ref === "string" ? b.ref : "", was = ref && await env.DB.prepare("SELECT * FROM plan_pays WHERE ref = ?").bind(ref).first(); if (!was) return no(404, "sin_pago");
  const by = text(user.name, 80) || "Dueño"; let account = was.account;
  if (b.accion === "asignar") {
    account = mail(b.email); if (was.state !== "activo") return no(409, "no_se_puede");
    if (!await env.DB.prepare(`SELECT 1 AS si FROM "user" WHERE lower(email) = ?`).bind(account).first()) return no(404, "sin_cuenta");
    // Los días que el pago estuvo en el correo equivocado no se le descuentan a la persona.
    if (account !== was.account) await env.DB.prepare("UPDATE plan_pays SET account = ?, from_at = ?, starts = NULL, ends = NULL, changed_by = ? WHERE ref = ?").bind(account, now, by, ref).run();
  } else if (b.accion === "terminar" || b.accion === "seguir") {
    const [a, z] = b.accion === "terminar" ? ["activo", "terminado"] : ["terminado", "activo"];
    if (!(await env.DB.prepare("UPDATE plan_pays SET state = ?, changed_by = ? WHERE ref = ? AND state = ?").bind(z, by, ref, a).run()).meta.changes) return no(409, "no_se_puede");
  } else return no(400, "pedido");
  for (const x of new Set([was.account, account])) await settle(env.DB, x);
  return { status: 200, body: { pay: show(await env.DB.prepare(`${PAYS} WHERE y.ref = ?`).bind(ref).first()) } };
}
