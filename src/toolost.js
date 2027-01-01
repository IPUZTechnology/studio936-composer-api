// Studio 936 — Too Lost: lo que es solo de este distribuidor. Lo común a todos está en src/tiendas.js.
//
// OJO, POR CONFIRMAR CON ELLOS: su documentación (developer.toolost.com/docs) no se pudo leer desde aquí. Las direcciones y los campos salen de
// la librería abierta «toolost» 1.0.9 (MIT, hecha por terceros a partir de esa documentación), y el ambiente de pruebas, de lo leído el 30 de diciembre.
// Nada se ha probado contra su servicio. Sin confirmar: que la portada se reciba por dirección web (coverUrl), los nombres de los papeles
// de autores, si el ambiente de pruebas autoriza en la misma página, y cómo entregan las ganancias (no se construyó).
//
// Por eso va SIEMPRE al ambiente de pruebas, a menos que STUDIO_TOOLOST_REAL diga "si". Eso se cambia con el acuerdo firmado.
const AUTH = "https://toolost.com/oauth", REAL = "https://api.toolost.com/v1", TEST = "https://api-sandbox.toolost.com/v1", LABEL = "Studio 9:36";
const STATES = { draft: "borrador", in_review: "tienda_revisa", live: "publicada", takedown_pending: "retirando", takedown_complete: "retirada" };
const fail = (store, x) => Object.assign(new Error(store), { store, ...x }), enough = (v) => typeof v === "string" && v.length > 0;

async function token(env, get, form) {
  let r; try { r = await get(AUTH + "/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ ...form, client_id: env.STUDIO_TOOLOST_CLIENT_ID, client_secret: env.STUDIO_TOOLOST_CLIENT_SECRET }).toString(), signal: AbortSignal.timeout(20000) }); } catch (_) { throw fail("red"); }
  const d = await r.json().catch(() => null); if (!r.ok) { console.error("Too Lost token", r.status); throw fail(r.status < 500 ? "autorizar" : "tienda"); }
  const access = d?.access_token || d?.accessToken, refresh = d?.refresh_token || d?.refreshToken, secs = Number(d?.expires_in || d?.expiresIn); if (!enough(access) || !(secs > 0)) throw fail("tienda"); return { access, refresh: enough(refresh) ? refresh : form.refresh_token || "", secs };
}
async function call(env, get, access, way, path, data) {
  let r; try { r = await get((Too.real(env) ? REAL : TEST) + path, { method: way, headers: { Authorization: "Bearer " + access, Accept: "application/json", ...(data ? { "Content-Type": "application/json" } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}), signal: AbortSignal.timeout(30000) }); } catch (_) { throw fail("red"); }
  const d = await r.json().catch(() => null); if (r.ok) return d && "data" in d ? d.data : d;
  console.error("Too Lost", way, path.replace(/\d+/g, "#"), r.status); const why = r.status === 422 && d?.errors && typeof d.errors === "object" ? Object.keys(d.errors).slice(0, 12).map((k) => String(k).slice(0, 60)) : []; // los campos que no le gustaron, para mostrarlos
  throw fail(r.status === 401 || r.status === 403 ? "autorizar" : r.status === 404 ? "no_esta" : r.status === 422 ? "datos" : r.status === 429 ? "limite" : "tienda", { why });
}

export const Too = {
  id: "toolost", name: "Too Lost", keys: ["STUDIO_TOOLOST_CLIENT_ID", "STUDIO_TOOLOST_CLIENT_SECRET"], real: (env) => env.STUDIO_TOOLOST_REAL === "si",
  /** A dónde se manda al dueño para que autorice la cuenta del estudio. */
  door: (env, { state, challenge, back }) => AUTH + "/authorize?" + new URLSearchParams({ response_type: "code", client_id: env.STUDIO_TOOLOST_CLIENT_ID, redirect_uri: back, scope: "read:profile read:releases write:releases", state, code_challenge: challenge, code_challenge_method: "S256" }),
  enter: (env, get, { code, verifier, back }) => token(env, get, { grant_type: "authorization_code", code, redirect_uri: back, code_verifier: verifier }),
  renew: (env, get, refresh) => token(env, get, { grant_type: "refresh_token", refresh_token: refresh }),
  /** Los géneros y los idiomas que acepta, para escogerlos en la pantalla. */
  async options(env, get, access) { const [generos, idiomas] = await Promise.all(["/lookup/genres", "/lookup/languages"].map((p) => call(env, get, access, "GET", p))); return { generos, idiomas }; },

  /** Manda una canción. at: lo que ya se hizo antes (si se cortó, sigue de ahí); keep(x) lo guarda. song: lo arma src/tiendas.js. */
  async send(env, get, access, song, at, keep) {
    const go = (way, path, data) => call(env, get, access, way, path, data), who = [{ name: song.artist, role: ["primary"] }], lang = song.instrumental ? null : song.language;
    if (!at.release) { const d = await go("POST", "/releases", { type: "Single", title: song.title, participants: who, label: LABEL }); if (!/^\d{1,15}$/.test(String(d?.id))) throw fail("tienda"); await keep({ release: String(d.id) }); at.release = String(d.id); }
    else if (at.asked) { const d = await go("GET", "/releases/" + at.release); if (d?.status && d.status !== "draft") return; } // ya se había entregado y se perdió la respuesta
    const R = "/releases/" + at.release;
    if (!at.file) {
      const u = await go("POST", R + "/tracks/upload-url", { kind: "audio", fileName: "master.flac", contentType: "audio/flac" }); if (!/^https:\/\//.test(u?.uploadUrl || "") || !enough(u.fileKey)) throw fail("tienda"); const f = await song.flac();
      let r; try { r = await get(u.uploadUrl, { method: u.method === "POST" ? "POST" : "PUT", headers: { ...(u.headers || {}), "Content-Type": "audio/flac" }, body: f, duplex: "half" }); } catch (_) { throw fail("red"); } if (!r.ok) throw fail("tienda"); await keep({ file: u.fileKey }); at.file = u.fileKey;
    }
    await go("PUT", R + "/tracks", { tracks: [{ title: song.title, language: lang, audioFileKey: at.file, lyrics: { content: song.lyrics || null, explicit: song.explicit, cleanVersion: false }, aiAssisted: song.ai, artists: who, writers: [...(song.lyricist ? [{ name: song.lyricist, role: ["Lyricist"] }] : []), { name: song.composer, role: ["Composer"] }] }] });
    const year = Number(song.date.slice(0, 4)); await go("PATCH", R + "/metadata", { primaryGenre: song.genre, language: lang, releaseDate: song.date, cYear: year, cLine: song.artist, pYear: year, pLine: song.artist, coverUrl: song.cover }); // los derechos son del artista
    await keep({ asked: true }); await go("POST", R + "/submit", { acceptTerms: true, confirmRights: true, idempotencyKey: song.key }); // el sí lo dio el dueño: src/tiendas.js no llega aquí sin él
  },
  // Retirar se hace a mano en su página: su API dice en qué va el retiro, pero no encontramos documentado cómo pedirlo (1 ene 2027).
  // Los pasos y los días salen de help.toolost.com, «How do I takedown a release». Si confirman una dirección para pedirlo, va aquí.
  out: { site: "https://toolost.com", wait: "de 2 a 7 días hábiles", steps: ["Entra a la cuenta del estudio en Too Lost y abre «Releases».", "Busca la canción y toca el círculo con una raya que sale debajo.", "Confirma el retiro. Vuelve aquí y toca «Ya la pedí allá»."], late: "Si en dos semanas sigue en alguna tienda, escríbeles a su soporte con el motivo «Other Reason»." },
  async look(env, get, access, at) { const d = await call(env, get, access, "GET", "/releases/" + at.release); return { state: STATES[d?.status] || "", upc: enough(d?.upc) ? d.upc : "", isrc: enough(d?.tracks?.[0]?.isrc) ? d.tracks[0].isrc : "" }; }
};
