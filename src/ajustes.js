// Studio 936 — Ajustes: lo que los dueños deciden desde la Librería y el servidor obedece (src/duenos.js los guarda).
//
// Qué servicios están prendidos, el tope de dinero del mes y qué trae cada plan. Un ajuste que nadie ha tocado vale lo de DEFAULTS.
// Aquí no hay claves: esas solo viven en Cloudflare.
const MILLION = 1e6;
export const DEFAULTS = {
  prendidas: { caliope: true, melodias: true, letra: true, master: true, separar: true },
  tope: 10 * MILLION, // de todo el estudio, en micro-dólares por mes
  planes: { musico: { credits: 300, minutes: 120, songs: 0 }, pro: { credits: 1000, minutes: 600, songs: 0 } } // al mes. songs: canciones para separar
};
const TABLE = "CREATE TABLE IF NOT EXISTS studio_settings (name TEXT PRIMARY KEY, value TEXT NOT NULL, changed_by TEXT, changed_at INTEGER NOT NULL)", ready = new WeakSet();
const table = async (db) => { if (!ready.has(db)) { await db.prepare(TABLE).run(); ready.add(db); } };
const parse = (t) => { try { return JSON.parse(t); } catch (_) { return null; } };

/** Todos los ajustes: { prendidas, tope, planes, comision }. comision es null hasta que los dueños la decidan. Se lee en cada pedido, para que apagar algo valga de inmediato. */
export async function settings(db) {
  await table(db); const { results } = await db.prepare("SELECT name, value FROM studio_settings").all(), v = Object.fromEntries(results.map((r) => [r.name, parse(r.value)]));
  return { prendidas: { ...DEFAULTS.prendidas, ...v.prendidas }, tope: Number.isInteger(v.tope) ? v.tope : DEFAULTS.tope, comision: Number.isInteger(v.comision) ? v.comision : null, planes: Object.fromEntries(Object.entries(DEFAULTS.planes).map(([k, d]) => [k, { ...d, ...v.planes?.[k] }])) };
}
/** Lo que los dueños han puesto en «Negocio»: solo lo que han tocado. */
export async function business(db) { await table(db); return parse((await db.prepare("SELECT value FROM studio_settings WHERE name = 'negocio'").first())?.value || "{}") || {}; }
/** Cambia solo lo que viene; null lo borra. En una instrucción, para no pisar lo que otro dueño cambie al tiempo. */
export async function patchBusiness(db, patch, who, now) {
  await table(db); await db.prepare("INSERT INTO studio_settings (name, value, changed_by, changed_at) VALUES ('negocio', json_patch('{}', ?1), ?2, ?3) ON CONFLICT(name) DO UPDATE SET value = json_patch(value, ?1), changed_by = ?2, changed_at = ?3").bind(JSON.stringify(patch), String(who || "Dueño").slice(0, 80), now).run();
}
/** Guarda uno. name: prendidas, tope, planes o comision (la parte del estudio, en centésimas de punto: 1500 es 15 %). */
export async function save(db, name, value, who, now) {
  await table(db); await db.prepare("INSERT INTO studio_settings (name, value, changed_by, changed_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(name) DO UPDATE SET value = ?2, changed_by = ?3, changed_at = ?4").bind(name, JSON.stringify(value), String(who || "Dueño").slice(0, 80), now).run();
}
/** Prende o apaga un servicio, sin pisar lo que otro dueño cambie al mismo tiempo. */
export async function turn(db, id, on, who, now) {
  await table(db); await db.prepare("INSERT INTO studio_settings (name, value, changed_by, changed_at) VALUES ('prendidas', json_object(?1, json(?2)), ?3, ?4) ON CONFLICT(name) DO UPDATE SET value = json_set(value, '$.' || ?1, json(?2)), changed_by = ?3, changed_at = ?4").bind(id, on ? "true" : "false", String(who || "Dueño").slice(0, 80), now).run();
}
