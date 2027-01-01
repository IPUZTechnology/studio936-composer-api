// Una base y un almacén de mentira para probar el Escenario. También los usa la prueba de pantalla.
import { DatabaseSync } from "node:sqlite";
export function base() { const db = new DatabaseSync(":memory:"); return { raw: db, prepare(sql) { const st = db.prepare(sql); let a = []; return { bind(...v) { if (v.some((x) => x === undefined)) throw new Error("D1 no acepta undefined"); a = v; return this; }, async run() { return { meta: { changes: Number(st.run(...a).changes) } }; }, async first() { return st.get(...a) || null; }, async all() { return { results: st.all(...a) }; } }; } }; }
export function almacen() { const m = new Map(); return { m, async put(k, b, o) { const d = new Uint8Array(b instanceof ReadableStream ? await new Response(b).arrayBuffer() : b); if (o?.sha256 && Buffer.from(await crypto.subtle.digest("SHA-256", d)).toString("hex") !== o.sha256) throw new Error("huella"); m.set(k, d); }, async get(k, o) { const b = m.get(k); return b ? { body: o?.range ? b.slice(o.range.offset, o.range.offset + o.range.length) : b } : null; }, async head(k) { const b = m.get(k); return b ? { size: b.length } : null; }, async delete(k) { for (const x of [k].flat()) m.delete(x); } }; }
// La misma base, hablando como D1 también con Better Auth, y con sus cuatro tablas. Para probar las cuentas de verdad.
export function baseCuentas() {
  const d = base(), one = d.prepare.bind(d); d.exec = async (q) => { d.raw.exec(q); }; d.batch = async (l) => Promise.all(l.map((x) => x.all()));
  d.prepare = (sql) => { const s = one(sql), plain = s.all.bind(s); s.all = async () => /^\s*(insert|update|delete)/i.test(sql) && !/returning/i.test(sql) ? { results: [], ...(await s.run()) } : { ...(await plain()), meta: { changes: d.raw.prepare("SELECT changes() AS n").get().n } }; return s; };
  d.raw.exec(`CREATE TABLE "user" (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, emailVerified INTEGER NOT NULL, image TEXT, createdAt DATE NOT NULL, updatedAt DATE NOT NULL);
    CREATE TABLE session (id TEXT PRIMARY KEY, expiresAt DATE NOT NULL, token TEXT NOT NULL UNIQUE, createdAt DATE NOT NULL, updatedAt DATE NOT NULL, ipAddress TEXT, userAgent TEXT, userId TEXT NOT NULL);
    CREATE TABLE account (id TEXT PRIMARY KEY, accountId TEXT NOT NULL, providerId TEXT NOT NULL, userId TEXT NOT NULL, accessToken TEXT, refreshToken TEXT, idToken TEXT, accessTokenExpiresAt DATE, refreshTokenExpiresAt DATE, scope TEXT, password TEXT, createdAt DATE NOT NULL, updatedAt DATE NOT NULL);
    CREATE TABLE verification (id TEXT PRIMARY KEY, identifier TEXT NOT NULL, value TEXT NOT NULL, expiresAt DATE NOT NULL, createdAt DATE NOT NULL, updatedAt DATE NOT NULL)`);
  return d;
}
