# Studio 936 — Escenario API (Backend)

Backend real de "Escenario" — separado por completo de `Studio936-Composer`
(ese sigue siendo la app estática de GitHub Pages). Este repo es el
Cloudflare Worker: login de usuarios, base de datos, almacenamiento de
archivos.

---

## Arquitectura

```
┌─────────────────────────────┐
│   GitHub (este repo)         │
│   studio936-escenario-api    │
└──────────────┬───────────────┘
               │ push a main
               ▼
┌─────────────────────────────┐
│   GitHub Actions             │
│   .github/workflows/deploy.yml│
│   (usa CLOUDFLARE_API_TOKEN  │
│   y CLOUDFLARE_ACCOUNT_ID)   │
└──────────────┬───────────────┘
               │ wrangler deploy
               ▼
┌─────────────────────────────────────────────┐
│   Cloudflare Worker: studio936-escenario-api │
│   https://studio936-escenario-api            │
│         .ripuz.workers.dev                   │
│                                               │
│   ┌─────────────┐      ┌──────────────┐     │
│   │  D1 (SQLite) │      │ R2 (archivos)│     │
│   │  binding: DB │      │ binding:MEDIA│     │
│   └─────────────┘      └──────────────┘     │
└───────────────────────────────────────────────┘
```

## Stack tecnológico

| Pieza | Tecnología | Para qué |
|---|---|---|
| Cómputo | Cloudflare Workers | El backend en sí, corre el código de `src/` |
| Base de datos | Cloudflare D1 (SQLite) | Usuarios, sesiones, canciones publicadas, listas |
| Almacenamiento | Cloudflare R2 | Audio/video/carátulas (sin costo de descarga) |
| Autenticación | better-auth 1.5+ | Login correo/contraseña, con soporte nativo D1 |
| Despliegue | GitHub Actions + Wrangler | Automático en cada push a `main` |
| Lenguaje | JavaScript (ES modules) | Sin TypeScript por ahora, mantenerlo simple |

## Recursos reales ya creados (Cuenta de Cloudflare: Rafael.ipuz@ripuz.co)

- **Cuenta de Cloudflare (Account ID):** `19c55805abbb6fa8c09d35cc52da0700`
- **Worker desplegado:** `studio936-escenario-api`
  → `https://studio936-escenario-api.ripuz.workers.dev`
- **Base de datos D1:** `studio936-escenario`
  → `database_id: a8702683-2da2-448b-bd6a-d8284f8f20df`
- **Bucket R2:** `studio936-escenario-media`
- **Secreto guardado en Cloudflare:** `BETTER_AUTH_SECRET` (generado con `openssl rand -hex 32`, nunca visible en texto plano)
- **Secretos guardados en GitHub** (repo → Settings → Secrets and variables → Actions): `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`

## Estructura de archivos

```
wrangler.toml              # Configuración de Cloudflare (D1, R2, variables)
package.json                # Dependencias (better-auth, wrangler)
src/
  ├── index.js              # El Worker: todos los endpoints
  └── auth.js                # Configuración de better-auth
.github/workflows/deploy.yml # Despliegue automático al hacer push a main
README.md                   # Este archivo — arquitectura + bitácora
```

## Endpoints actuales

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/` | Confirma que el Worker está vivo |
| GET | `/api/health` | Confirma que D1 y R2 responden |
| GET | `/api/songs` | Lista canciones (tabla de prueba) |
| POST | `/api/songs` | Publica una canción de prueba (sin protección aún) |
| * | `/api/auth/*` | Registro, login, sesión (maneja better-auth) |
| GET | `/api/me` | Ejemplo de endpoint protegido (requiere sesión) |
| POST | `/api/setup-auth-db` | ⚠️ Crea tablas de auth — **pendiente de borrar**, ver Pendientes |

---

## Cómo desplegar cambios (flujo normal)

```bash
# Si es una terminal nueva, primero:
export CLOUDFLARE_API_TOKEN="tu-token"

# Editar archivos, luego:
npx wrangler deploy        # para probar de una vez sin esperar el push
git add .
git commit -m "Descripción del cambio"
git push                    # dispara el despliegue automático también
```

## Lecciones aprendidas (para no repetir los mismos tropiezos)

1. **Nunca subir `node_modules/`** — agregar `.gitignore` desde el día 1 en cualquier repo con Node.
2. **`CLOUDFLARE_API_TOKEN` no se comparte entre terminales** — cada terminal/pestaña nueva de Codespaces necesita el `export` de nuevo.
3. **El login por navegador (`wrangler login`) no funciona en Codespaces** — usar siempre un token de API (`export CLOUDFLARE_API_TOKEN=...`).
4. **R2 necesita activarse una vez manualmente** en el dashboard de Cloudflare antes de poder crear buckets por comando (es gratis dentro del límite, solo pide tarjeta de respaldo).
5. **`compatibility_flags` debe ir ARRIBA** en `wrangler.toml`, junto a `name`/`main` — si queda después de una sección `[vars]`, TOML lo trata como si fuera parte de esa sección y no funciona.
6. **`env.DB.exec()` de D1 espera una instrucción SQL por LÍNEA** — si el SQL tiene saltos de línea (por formato/legibilidad), se rompe. Usar `env.DB.prepare(sql).run()` en su lugar para instrucciones normales.
7. **better-auth necesita sus propias tablas** (`user`, `session`, `account`, `verification`) — el comando normal de migración no funciona en Cloudflare Workers (la base de datos de producción solo existe dentro del propio Worker). Se resuelve con un endpoint temporal que llama a `getMigrations()` desde adentro.
8. **Arrastrar archivos al Codespace desde el navegador puede fallar en silencio** — el método confiable es crear archivos directo por terminal con `cat > archivo.js << 'EOF' ... EOF`.
9. **Los workflows de GitHub Actions se pueden perder/dañar sin darse cuenta** — siempre confirmar que `.github/workflows/deploy.yml` sigue existiendo si los despliegues dejan de dispararse solos.

---

## Pendientes activos

1. **Borrar `/api/setup-auth-db`** del código — ya cumplió su función (creó las tablas), no debe quedar en el Worker de forma permanente.
2. **Conectar `suite-pro-library.js`** (la app real) para que hable con esta API en vez de (o además de) `localStorage`. Decisión confirmada: **TODO se sincroniza desde ya, sin migración de nada anterior** (no existe ninguna cuenta previa que traer — se parte de cero).
   - **Fase A:** pantalla de login/registro dentro del 936 Player.
   - **Fase B:** sincronizar datos livianos (composiciones, títulos, listas, álbumes, radios, etiquetas) a D1.
   - **Fase C:** sincronizar archivos pesados (audio real, video, carátulas) a R2 — la parte más grande de construir (subida de archivos real, progreso, manejo de conexión lenta).
3. **El modelo de datos completo de Escenario**: álbumes públicos, listas, estrellas/reacciones, "busco quién complemente", reportar contenido.
4. Certificado de creación / registro de autoría — Fase 2, más adelante.
5. Actualizar Wrangler a la versión 4 (`npm install --save-dev wrangler@4`) — seguimos en 3.114.17, funciona pero da warning de desactualizado en cada comando.

---

## Bitácora de sesiones

### Sesión 1 — 4 de agosto de 2026

**Qué se hizo:**
- Se creó el repositorio nuevo `studio936-escenario-api`, separado de Composer.
- Se desplegó el esqueleto base del Worker (D1 + R2 + endpoints de prueba).
- Se agregó login de usuarios real con better-auth 1.5 (soporte nativo D1, sin necesitar Drizzle).
- Se resolvieron 9 problemas reales de despliegue (ver "Lecciones aprendidas" arriba) — desde `node_modules` subido por error, hasta el formato de `wrangler.toml` y las tablas de better-auth.
- **Se confirmó con una prueba real:** registro de usuario (`rafael.ipuz@ripuz.co`) funcionando de punta a punta, con cookie de sesión real devuelta por el servidor.

**Qué quedó entregado y funcionando:**
- `https://studio936-escenario-api.ripuz.workers.dev/api/health` → D1 y R2 conectados.
- `https://studio936-escenario-api.ripuz.workers.dev/api/auth/sign-up/email` → login real funcionando.

**Qué sigue (próxima sesión):**
- Borrar el endpoint temporal `/api/setup-auth-db`.
- Definir el modelo de datos real de Escenario (más allá de la tabla `songs` de prueba).
- Empezar a conectar el frontend (`suite-pro-library.js`) con esta API.

### Sesión 2 — Fase A: login dentro del 936 Player

**Qué se hizo:**
- Botón "Iniciar sesión" en el header del 936 Player, con popover de Entrar/Crear cuenta.
- Conectado al backend real (`/api/auth/sign-in/email`, `/api/auth/sign-up/email`, `/api/auth/sign-out`, `/api/me`).
- Arreglo crítico en el backend: CORS reflejando el origen real (no `*`) + `trustedOrigins` + cookies con `SameSite=None; Secure` — necesario porque la app (GitHub Pages) y el backend (Workers) son dominios distintos.

**Confirmado con prueba real:** login desde navegador nuevo, refrescar la página, la sesión se mantuvo — la cookie cruza entre dominios correctamente.

**Qué sigue:** Fase B — sincronizar datos livianos (composiciones, listas, álbumes) a D1.

### La base de IA del estudio (29 dic 2026)

- **Una sola puerta** (Owner: «podemos usar la IA y nos alimentamos de una IA… las mismas que usamos en Autopilot»): el servidor atiende `/api/ai` (`src/ai.js` en el repositorio del servidor) y el estudio la usa con `js/ia.js`. Hoy la usan las baterías pedidas con palabras y el auxiliar de Cántalo.
- **Igual que Autopilot:** el modelo económico de Claude por defecto, el fuerte para lo difícil (melodías) y OpenAI de respaldo.
- **Primero solo para las cuentas del dueño:** 500 créditos al mes (1 crédito cubre hasta 1 centavo de dólar), 10 pedidos por minuto y tope de 10 dólares al mes para todo el estudio. Si la IA falla, no cuesta créditos. Se ve en Librería → Mi cuenta.
- Sin sesión o sin plan, todo sigue como antes: la ayuda sin IA y, si la persona la puso, su clave de Gemini. «Subir una canción y sacar letra y secciones» sigue con Gemini, porque necesita oír audio.
- **Secretos en Cloudflare (los carga el Owner):** `STUDIO_ANTHROPIC_API_KEY`, `STUDIO_OPENAI_API_KEY` y `STUDIO_AI_ACCOUNTS`.
- De paso se cerró la entrada de prueba `POST /api/songs`, que aceptaba canciones sin sesión.
- **Sin probar:** respuestas reales de las IA (faltan las claves).
- **Sigue:** separar un MP3 en sus instrumentos y sacar el karaoke de la voz; después, el copiloto y la venta de planes.

### La letra de un MP3 (29 dic 2026)

- `POST /api/ai/letra?lang=es` (`src/oido.js`): recibe un pedazo de canción (WAV de 16 kHz, hasta 40 s) y devuelve cada palabra con su tiempo. Usa Whisper en Cloudflare Workers AI (binding `AI`), sin clave nueva. Lo usa el Karaoke desde MP3.
- Solo con sesión y para las cuentas de `STUDIO_AI_ACCOUNTS`. No gasta créditos: hasta 600 minutos de canción al mes por cuenta y 40 pedidos por minuto; su costo cuenta en el tope del estudio.
- El audio no se guarda ni se registra.
- Prueba: `npm test`. **Sin probar:** la respuesta real de Cloudflare, que solo existe publicado.

### Cuentas y permisos (30 dic 2026, publicada)

- `/api/cuentas` (`src/cuentas.js`): el dueño ve las cuentas y decide quién usa la IA, la letra y separar canales, y cuánto al mes. Guarda en la tabla `ai_access`, que se crea sola.
- `accessOf` es la única función que decide un permiso; la usan `/api/ai` y `/api/ai/letra`.
- **Secreto nuevo (lo carga el Owner):** `STUDIO_OWNERS`. `STUDIO_AI_ACCOUNTS` sigue valiendo para las cuentas sin permisos guardados.
- `GET /api/ai` ahora dice `canales` en `tasks` y `owner` si es el dueño. Se publica antes que el estudio.
- Prueba: `npm test`. **Sin probar:** la base real.

### El motor profesional del Estudio (31 dic 2026, publicado)

- `/api/motor` (`src/motor.js`): recibe la mezcla, le pide a RoEx una muestra de 30 segundos y, si se escoge, la versión completa. La clave nunca llega al navegador, y a RoEx no le llega quién es la persona ni el nombre de la canción.
- La muestra no gasta saldo, pero RoEx pide tener algo. Topes: 6 muestras por persona y 60 en total cada día. La completa cuesta 220 créditos (cerca de 2,20 dólares): solo la pide el dueño mientras no haya cobros, se paga una sola vez aunque falle la descarga, y hay tope de 30 al mes.
- **Secreto nuevo (lo carga el Owner):** `STUDIO_ROEX_API_KEY`. Sin él, el Estudio sigue completo con su propio máster.
- Se crea sola la tabla `motor_jobs`; los másteres quedan en R2, en `motor/`, y se borran a los 30 días cuando esa persona pide otra muestra.
- Prueba: `npm test`. **Sin probar:** RoEx de verdad (falta la cuenta) y cómo suena.

## Calíope, la ayudante del estudio (31 dic 2026, sin publicar)

- Tarea nueva de `/ai`: `caliope`, con Claude Sonnet 5.6. Recibe la canción (acordes, notas, letra y medidas) y devuelve un consejo, los cambios que propone y los botones que señala. No cambia nada: el estudio revisa cada idea y pide el sí.
- `src/caliope.js`: cómo habla, su cuaderno de oficio, la lista cerrada de acciones y botones, y la forma exacta de la respuesta. `src/cuaderno-estudio.js` se genera desde el estudio con `node herramientas/caliope-cuaderno.mjs`; no se edita a mano.
- El cuaderno va guardado en caché para que cueste menos. Usa los mismos permisos, créditos y tope mensual de las demás tareas. Si falla, no cobra, y no pasa a otro modelo.
- Pruebas: `npm test`, 61 bien. **Sin probar:** respuestas de la IA real (aquí no hay clave) y el costo real por respuesta.
- Orden al publicar: primero este servidor, después el estudio.

## Lo de los dueños (1 ene 2027, sin publicar)

- `/api/duenos` (`src/duenos.js`), solo para quien esté en `STUDIO_OWNERS`: lo que espera, las conexiones, el gasto del mes, el tope y los planes. De cada clave solo dice si está puesta; su valor nunca sale de Cloudflare.
- `src/ajustes.js`: qué servicios están prendidos, el tope del mes y qué trae cada plan. Se guarda en la tabla `studio_settings`, que se crea sola. Lo que nadie ha tocado vale lo de siempre: todo prendido y 10 dólares de tope.
- `src/conexiones.js`: la lista de servicios. Agregar uno es agregar un renglón.
- Al apagar un servicio, `/api/ai`, `/api/ai/letra` y `/api/motor` lo dejan de dar de una vez, también a los dueños (`apagada`). Un máster que ya se pagó se puede bajar aunque esté apagado. Separar canales corre en el navegador: apagarlo lo esconde, no lo impide.
- Los dueños ven los reportes del Escenario sin estar en `STUDIO_STAGE_ADMINS`.
- Prueba: `npm test`, 72 bien. **Sin probar:** los servicios reales (aquí no hay claves) y la base real.
- Orden al publicar: primero este servidor, después el estudio.

## Conectores para vender (1 ene 2027, en borrador, sin publicar)

- **Pedido del Owner:** «vamos a tener todos los conectores listos». El código queda hecho; cuentas, contratos y claves vienen después. Sin su clave, cada uno está apagado y el estudio sigue como hoy.
- **Separar canales** (`/api/separar`, `src/separar.js`), con Music AI, la empresa de Moises. Cuesta US$0,07 por minuto y por canal. Cupo de canciones por plan, tope de dinero del mes y la misma canción no se paga dos veces en dos días. Si falla, no le cuesta a la persona. Con la clave puesta, ya se le puede dar a un cliente; sin ella sigue solo para dueños y equipo, en su computador.
- **Cobros** (`/api/pagos/autopilot` y `/api/cuentas/pagos`, `src/planes.js`): retomado de la rama `claude/planes`. El aviso firmado de Autopilot prende el plan, renovar suma, una devolución lo apaga y se vence solo, con tres días de espera por si el cobro se demora. Lo que trae cada plan sale de los ajustes de los dueños.
- **Tiendas** (`/api/tiendas`, `src/tiendas.js` lo común, `src/toolost.js` lo de Too Lost): manda exactamente la versión aprobada en Revisión, con el sí del dueño y mínimo 14 días antes. El máster pasa a FLAC sin perder nada (`src/flac.js`). Si se corta, sigue donde iba. Va al ambiente de pruebas hasta que `STUDIO_TOOLOST_REAL` diga "si".
- **Lo que tiene que mandar Autopilot:** `POST /api/pagos/autopilot` con `X-Autopilot-Signature: sha256=<HMAC-SHA256 del cuerpo, en hexadecimal>`. El cuerpo está escrito al comienzo de `src/planes.js`. Productos con código `S936-MUSICO-MES`, `S936-MUSICO-ANO`, `S936-PRO-MES` y `S936-PRO-ANO`, uno por pago. Cada cobro, también el de cada mes, es un aviso nuevo con otro `ref`; la devolución lleva el mismo `ref`.
- **Secretos nuevos (los carga el Owner, al final):** `STUDIO_MUSICAI_API_KEY`, `STUDIO_PAY_SECRET`, `STUDIO_TOOLOST_CLIENT_ID` y `STUDIO_TOOLOST_CLIENT_SECRET`. Variables, no secretas: `STUDIO_MUSICAI_WORKFLOW` y `STUDIO_TOOLOST_REAL`.
- **Por confirmar:** en Music AI, el nombre del flujo de cinco canales de la cuenta, si cobra un trabajo que falla y si deja revender. En Too Lost, todo contra su ambiente de pruebas: su documentación no se pudo leer y se usó una librería abierta hecha por terceros; también cómo recibe la portada y cómo entrega las ganancias, que no se construyó. En Autopilot, que su aviso siga teniendo esa forma.
- **Ojo:** el tope del mes es de 10 dólares y alcanza para unas 7 canciones separadas. Se sube en la pantalla de los dueños.
- **Pruebas:** `npm test`. Los tres servicios se probaron con respuestas de mentira, no con ellos de verdad. El FLAC se comparó con el WAV usando ffmpeg, en 16 y 24 bits, y es idéntico.
- **Orden al publicar:** primero este servidor, después el estudio.

## La voz de Calíope y la cabina (1 ene 2027, publicada con el sí del Owner)

- `/api/ai/voz` (`src/voz.js`): lo que Calíope escribe, dicho en voz alta. Usa las voces Aura 2 de Deepgram en Workers AI: no hace falta otra clave. Cuesta US$0,03 por cada mil letras: una respuesta normal gasta 1 o 2 créditos. Tres voces por idioma: clara, serena y cálida. Máximo 700 letras por vez y 20 veces por minuto. Si falla, no cobra.
- Se prende y se apaga junto con Calíope en el menú de los dueños, respeta el tope del mes que ellos pongan y su gasto sale aparte, como «La voz de Calíope».
- `/api/ai/letra?uso=charla`: el mismo oído de la letra, pero avisado de que le van a hablar de música. Gasta de los minutos de letra de la persona.
- `src/caliope.js`: ahora sabe de mezcla y puede proponer cambios en la cabina: volumen, silencio, lado, distancia, tono, parejo, limpiezas, afinar, tiempo, espacio, acabado y fuerza. Todo con límites; lo que pida fuera de la lista se descarta en el estudio.
- El cuaderno del estudio ya trae «Empezar una canción».
- El cuaderno trae los veintitrés temas de la guía del 1 ene 2027 (nombre de artista, ella misma, la banda que te sigue, Mi nube y conectar el equipo).
- **Pruebas:** `npm test`, 104 bien. **Sin probar:** cómo suenan las voces de verdad y las respuestas de la IA real.
- **Orden al publicar:** primero este servidor, después el estudio. No hay secretos nuevos.

## Reparto y ganancias (2027-01-01, publicado)
- **`src/ganancias.js`** (`/api/ganancias`): reportes de la distribuidora, lo que le toca a cada artista y los pagos anotados. Dinero en micro-dólares; el redondeo favorece al artista. Tablas `earn_reports`, `earn_rows` y `earn_payouts`. Las filas de un reporte solo cuentan cuando el reporte quedó guardado.
- **El reparto:** ajuste `comision` en `studio_settings` (1500 es 15 %), vacío hasta que los dueños lo decidan. El artista lo acepta con `POST /api/tiendas/acepto` y queda fijo por canción en `store_deals`. Sin eso, un envío de verdad responde `sin_reparto`; en el ambiente de pruebas no hace falta.
- Una canción que está en las tiendas no se borra (`en_tiendas`).
- **Por confirmar:** el formato del reporte de Too Lost, y si entrega el ISRC o el UPC en cada fila: por ahí se une con la canción. El ISRC se conoce después de pedir «Ver en qué va».

## Confirmar el correo y recuperar la contraseña (1 ene 2027, publicada con el sí del Owner, apagada hasta tener la clave)

- **Apagado hasta que el Owner ponga `STUDIO_RESEND_API_KEY` y `STUDIO_MAIL_FROM`** (los dos como Secret, después de confirmar el dominio en Resend). Apagado, las cuentas funcionan igual que antes.
- Todo `/api/auth` pasa por `src/puerta.js`: una lista cerrada de ocho entradas, los topes y después Better Auth. `src/correo.js` arma y manda los correos. `GET /api/correo` dice si ya está prendido.
- **Las cuentas que ya existen no quedan por fuera:** la primera vez que se usa prendido se anota la hora en `studio_mail`; una cuenta anterior entra sin confirmar nada y su sesión abierta sigue. Confirmar es opcional para ellas.
- **Un código de 6 números, no un enlace:** sirve 15 minutos, una sola vez, con 3 errores como máximo, y en la base solo queda su huella. El enlace abriría otra ventana y la sesión no pasa de una a otra (en el iPad, fuera de la aplicación).
- Crear una cuenta y recuperar terminan igual: código + contraseña. Así, si alguien abrió antes una cuenta con un correo ajeno, la pierde cuando llega su dueño. Cambiar la contraseña cierra todas las sesiones y manda un aviso.
- **No se dice si un correo existe:** misma respuesta, mismos topes y un solo error para código malo, vencido, gastado o sin cuenta.
- **Topes, en la base (`auth_brake`, sin guardar correos ni conexiones a la vista):** entrar, 10 por correo y conexión y 60 por conexión cada 15 minutos; códigos, 15 y 60 cada 15 minutos; correos, 5 por hora y 10 al día por dirección, y 20 por hora por conexión; cuentas nuevas, 30 por hora por conexión. Los de entrar y crear cuenta valen también con los correos apagados.
- En los correos no va el nombre ni nada escrito por la persona, para que nadie los use para mandar mensajes ajenos.
- Si Resend falla, se dice («no están saliendo los correos») y no se insiste durante dos minutos. Las cuentas que ya están confirmadas siguen entrando.
- **Precios leídos el 31 dic 2026:** Resend, gratis hasta 3.000 correos al mes y 100 al día; después US$20 por 50.000. Cloudflare, 3.000 incluidos en su plan pago y US$0,35 por cada mil. Postmark, 100 gratis y US$15 por 10.000. Brevo, 300 al día gratis y desde US$9. Amazon, US$0,10 por cada mil, con más trámite. Cambiar de servicio es cambiar una función (`post`).
- **Probado:** `npm test` con Better Auth de verdad, y el Cloudflare local con su base: la cuenta creada apagado entra después de prenderlo. **Sin probar:** un correo real (faltan la cuenta, la clave y el dominio) y la base publicada.
- **En «Conexiones»**, el menú de los dueños, sale «Correos de las cuentas» con sus dos claves y su prueba.
- Orden al publicar: este servidor y el estudio; las claves, al final.

## Mi nube: karaokes, audios y el trabajo del Estudio (1 ene 2027, publicada con el sí del Owner)

- `/api/nube` (`src/nube.js`): guarda por cuenta los karaokes, los audios, los álbumes, las portadas, los enlaces y el trabajo del Estudio. Los archivos van en pedazos de hasta 8 MB con su huella (SHA-256): si se corta el internet sigue donde iba, y lo repetido no se guarda dos veces.
- Nada se pisa: cada cosa tiene un número de versión, y si otro equipo la cambió antes, el servidor responde `cambio` en lugar de guardar. Lo quitado queda 30 días en una papelera.
- Topes, en `SPACE`: Gratis 1 GB, Músico 10 GB, Pro 50 GB, y 100 GB entre todos. Los aceptó el Owner el 1 ene 2027. Las grabaciones de los canales cuentan en el espacio, pero nunca se rechazan.
- Costo en R2 (leído en developers.cloudflare.com/r2/pricing el 31 dic 2026): US$0,0185 por GB al mes, bajar es gratis y los primeros 10 GB también. Lleno: 2, 19 y 93 centavos de dólar al mes por persona. El tope de 100 GB cuesta menos de 2 dólares al mes.
- Se crean solas las tablas `cloud_pieces`, `cloud_things` y `cloud_swept`, y la columna `size` en `tracks`. No pide secretos nuevos.
- Pruebas: `npm test`, 127 bien, y un recorrido completo con el motor local de Cloudflare (D1 y R2). **Sin probar:** la cuenta real de Cloudflare.
- Orden al publicar: primero este servidor, después el estudio.

## Retirar una canción de las tiendas (1 ene 2027, publicada con el sí del Owner)

- Tabla nueva `store_outs` (se crea sola): un retiro por envío, con estado `espera`, `pedida` o `fuera`, quién lo pidió y el motivo.
- `POST /api/tiendas/retiro {envio, motivo}`: el artista, lo suyo; un dueño, cualquiera y con motivo (`falta_motivo`). `DELETE /api/tiendas/retiro/:envio`: solo en `espera`; después responde `retiro_pedido`. `POST /api/tiendas/retirada {envio, paso}`: solo dueños, `pedida` o `fuera`.
- Solo se retira lo que salió de verdad, nunca un envío del ambiente de pruebas.
- **Este servidor no le pide el retiro a Too Lost:** no se encontró documentado cómo hacerlo desde su API. `Too.out` trae los pasos de su ayuda y el dueño lo hace en su página. Por confirmar con ellos.
- Orden al publicar: primero este servidor, después el estudio.

## Nada se pierde (1 ene 2027, publicada con el sí del Owner)

- `PUT /api/compositions/:id?base=<updated>`: si otro equipo la cambió antes, responde 409 `cambio` y no guarda. Sin `base` se porta como antes, para las páginas que sigan abiertas. Devuelve `updated`.
- Papelera de grabaciones: columna nueva `gone_at` en `tracks` (se crea sola). `DELETE /api/tracks/:id` la manda ahí 30 días; `?ya=1` la borra de verdad; `POST /api/tracks/:id/vuelve` la saca. Lo que una canción usa no se borra. Mientras está en la papelera cuenta en el espacio.
- `GET /api/tracks` sin `compositionId` las lista todas: con eso el estudio confirma que lo que dice «en la nube» está de verdad, y si falta lo vuelve a subir.
- `/api/nube` recibe cuatro clases más: `pedal`, `sonido`, `caja` y `looper`.
- Sin secretos nuevos. Pruebas: `npm test`. **Sin probar:** la cuenta real de Cloudflare. Orden: primero este servidor, después el estudio.

## Lo que la persona aceptó, y borrar su cuenta (1 ene 2027)

- **`src/cuenta.js`** (`/api/cuenta`): guarda el sí a los términos y a la privacidad (`legal_yes`: texto, versión, huella y fecha del servidor; no se cambia) y borra una cuenta completa con la contraseña, con 10 intentos cada 15 minutos.
- **Qué borra:** usuario, sesiones, códigos, composiciones, grabaciones, Mi nube, Escenario, revisión, másteres, permisos y los archivos en R2. El gasto de IA queda sin dueño, porque suma en el tope del mes.
- **Qué queda:** `plan_pays`, `earn_rows`, `earn_payouts`, `store_deals`, los envíos de verdad, `legal_yes` y un renglón en `closed_accounts` con la huella del correo. Nombre y correo solo si alguna canción estuvo en las tiendas: pagan con meses de atraso, y los dueños los ven en Ganancias.
- **No deja borrar** (409): `dueno`, `en_tiendas`, `por_cobrar`.
- **Si se corta, no queda a medias:** todos los renglones, la sesión y la cuenta se borran en un solo paso (`db.batch`), y ahí mismo se anota en `closed_files` qué archivos sobran. Antes de ese paso la cuenta queda intacta; después, solo faltan archivos que ya nadie puede abrir. Los borra `tidy`, enseguida o en la limpieza de cada hora (`[triggers]` en `wrangler.toml`), que también recoge lo que otro equipo alcanzó a subir en ese momento.
- **Una tabla nueva con `user_id`** tiene que decidirse ahí: `pruebas/cuenta.prueba.mjs` falla si queda por fuera.
- **Probado en el motor de Cloudflare (workerd, D1 y R2 locales):** `node pruebas/cloudflare-local.mjs`. Varias cuentas, intentos de borrar la de otro, falla de la base en el último renglón y nueve apagones con 1.200 archivos. **Sin probar:** en Cloudflare de verdad.

## Calíope arma la banda en la cabina (1 ene 2027, publicada con el sí del Owner)

- **`src/caliope.js`**: seis acciones nuevas en `DE_CABINA` (`estilo`, `invitar`, `despedir`, `toca`, `instrumento`, `entra`) y el botón `invitar`. El cuaderno explica cuándo usarlas; los músicos y estilos que hay vienen en cada pedido, dentro de `<cabina>`.
- **`src/cuaderno-estudio.js`**: el manual con «Invitar músicos».
- Con el estudio de hoy no cambia nada: si no llega la lista de músicos, no los ofrece. **Orden:** primero este servidor, después el estudio. **Sin probar:** respuestas de la IA de verdad, falta `STUDIO_ANTHROPIC_API_KEY`.
