// Studio 936 — La papelera de las grabaciones de los canales (/api/tracks).
//
// Borrar una grabación la deja 30 días en la papelera, con su audio. Mientras tanto se puede oír y traer de vuelta.
// Aunque pasen los 30 días, no se bota si alguna canción de la cuenta todavía la nombra: una copia de la canción, o un equipo que no se había puesto al día.

const KEEP = 30 * 864e5;
// ¿La usa alguna canción, o un trabajo del Estudio? Se busca su número en lo guardado.
const LOOSE = "NOT EXISTS (SELECT 1 FROM compositions c WHERE c.user_id = tracks.user_id AND instr(c.project, tracks.id) > 0)";
const things = async (db) => { try { await db.prepare("SELECT 1 FROM cloud_things LIMIT 1").first(); return " AND NOT EXISTS (SELECT 1 FROM cloud_things t WHERE t.user_id = tracks.user_id AND t.gone_at IS NULL AND instr(t.data, tracks.id) > 0)"; } catch (_) { return ""; } };

export async function listTracks(db, user) {
  const { results } = await db.prepare("SELECT id, composition_id AS song, instrument, label, duration_sec AS dur, size, created_at AS at, gone_at AS gone FROM tracks WHERE user_id = ? ORDER BY created_at DESC").bind(user).all(); return results;
}
export async function binTrack(db, user, id, now) {
  const r = await db.prepare("UPDATE tracks SET gone_at = COALESCE(gone_at, ?) WHERE id = ? AND user_id = ?").bind(now, id, user).run();
  return r.meta.changes ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "no_esta" } };
}
async function erase(env, where, ...v) {
  const { results } = await env.DB.prepare(`DELETE FROM tracks WHERE gone_at IS NOT NULL AND ${where} AND ${LOOSE}${await things(env.DB)} RETURNING r2_key`).bind(...v).all();
  if (results.length && env.MEDIA) await env.MEDIA.delete(results.map((r) => r.r2_key)); return results.length;
}
/** Para siempre, solo si ya estaba en la papelera y nadie la usa. */
export async function eraseTrack(env, user, id) { return await erase(env, "user_id = ? AND id = ?", user, id) ? { status: 200, body: { ok: true } } : { status: 409, body: { error: "en_uso" } }; }
/** Lo que ya cumplió sus 30 días. */
export const sweepTracks = (env, user, now) => erase(env, "user_id = ? AND gone_at < ?", user, now - KEEP);
