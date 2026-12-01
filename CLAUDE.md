# NotificacionesBiblioTK — Notificaciones en tiempo real

Parte del sistema BiblioTK (ver `../CLAUDE.md`). Recibe los eventos que publican los demás backends y los reparte en vivo por Socket.IO, con un historial breve en Redis. Lo consumen las tres apps de rol (con la sesión del usuario) y la app del celular `BiblioTK-notificaciones` (perfiles de demostración, sin sesión).

- **Puerto:** 3006 (`PORT` en `.env`). Prefijo `/NotificacionesBiblioTK`; el socket va en `/NotificacionesBiblioTK/socket.io`.
- **Arranque:** `npm run dev` (`node --watch src/app.js`). Necesita la BD (para validar la cookie contra `sesiones`) y **Redis**: `docker compose -f ../InfraBiblioTK/docker-compose.yml up -d redis`. Mientras Redis no responde, el servicio espera reintentando.
- **Docker:** `Dockerfile` (node:24-alpine, solo dependencias de producción, usuario `node`, sin `.env`: la configuración llega por variables de entorno); en Docker/Kubernetes hay que dar `MOVIL_URL` (el contenedor no ve la IP del computador). Se orquesta desde `../InfraBiblioTK` (Compose y Kubernetes).
- **Dependencias clave:** express 5, socket.io 4, ws 8 (canal interno), @socket.io/redis-adapter, redis (node-redis), mysql2, cookie 2 (`parseCookie`), qrcode, cors, dotenv. Versiones fijas, sin `^`.
- **Variables (`.env`, ver `.env.example`):** `PORT=3006`, `DB_*` (las mismas de los demás backends), `REDIS_URL` (por defecto `redis://localhost:6379`), `ALLOWED_ORIGIN_*` (si no hay, 5172–5175), y opcionales `NOTIFICACIONES_CLAVE`, `MOVIL_URL_ARCHIVO`, `MOVIL_URL`, `MOVIL_PUERTO` (5177) y `ZONA_HORARIA` (`America/Bogota`).

## Estructura

- `src/app.js` — express + servidor HTTP compartido con Socket.IO + router en `/NotificacionesBiblioTK` + middleware de errores. Con `SIGTERM` cierra los sockets con orden (Kubernetes).
- `src/config/db.js`, `src/config/redis.js` (un cliente para el historial y los dos del adaptador), `src/config/origenes.js`
- `src/eventos.js` — **el contrato**: catálogo de tipos de evento, audiencias y textos (`armarEntregas`)
- `src/socket.js` — autenticación de la conexión, salas, historial al conectarse, `publicar` y `cerrarSesion`
- `src/interno.js` — WebSocket nativo entre backends, autenticación, validación de mensajes y latido
- `src/utils/sesiones.js` (misma búsqueda que `verificarSesion`), `historial.js` (Redis), `movil.js` (URL y QR del celular)
- `src/middlewares/soloInterno.js` — valida la clave del canal interno (o dirección local sin clave); rechaza conexiones de navegador
- `src/router/routerBiblioTK.js`

## Conexiones y salas

| Conexión | Cómo se valida | Salas |
|---|---|---|
| Apps del computador | Origen en `ALLOWED_ORIGIN_*` **y** cookie `token_acceso` con sesión viva en `sesiones` | `usuario:<id>`, `rol:<rol>` y `sesion:<hash>` (solo para cortarla al cerrar sesión) |
| App del celular | `auth: { demo: "superadmin" \| "admin" \| "usuario" }`, sin cookie | `demo:<perfil>` |

- El rol lo decide el servidor al validar la cookie: nunca llega al front.
- Solo **WebSocket** (sin long-polling, en el servidor y en los clientes): con varias réplicas no hace falta afinidad de sesión en el balanceador, y el adaptador de Redis reparte cada evento entre réplicas.
- Al conectarse, el socket recibe `historial` (las últimas 20 de sus salas, más reciente primero). Después, cada aviso llega como `notificacion`: `{ id, tipo, categoria, titulo, mensaje, fecha }`.

## Eventos (contrato con los demás backends)

Los seis backends mantienen un **WebSocket nativo** en `/NotificacionesBiblioTK/interno/ws`. Primero envían `{ accion: "autenticar", clave }` y esperan `{ accion: "autenticado" }`; después envían `{ accion: "evento", tipo, datos }` **después del commit**, sin bloquear la respuesta de negocio (`src/utils/notificar.js` en cada emisor). InicioSesion envía `{ accion: "cierreSesion", tokenHash }`. El receptor confirma con `{ accion: "recibido", id? }` o rechaza con `{ accion: "error", message }`. `NOTIFICACIONES_URL` sigue siendo la URL HTTP base: el cliente la convierte a `ws:`/`wss:`. Hay reconexión y una cola en memoria de hasta 100 mensajes durante 10 segundos; no hay durabilidad ni reenvío de mensajes ya intentados, ni RabbitMQ. Un mismo evento llega a cada sala con su propio texto y el mismo `id`; el canal demo nunca lleva nombres, correos ni cédulas.

| Tipo | Lo emite | superadmin | admin | dueño | Celular (demo) |
|---|---|---|---|---|---|
| `usuario.registrado` | Registro | ✔ | | | superadmin |
| `usuario.eliminado` | Perfil | ✔ | | | superadmin (además se cortan los sockets de la cuenta y se borra su historial) |
| `usuario.rolCambiado` | Dashboard (superadmin) | ✔ | | ✔ | superadmin (además se cortan los sockets de la cuenta, medio segundo después, para que su app la lleve a la del rol nuevo) |
| `perfil.actualizado` | Perfil | ✔ | | ✔ | superadmin; usuario solo si el dueño es lector |
| `material.creado` / `actualizado` / `eliminado` | Materiales | | ✔ | | admin |
| `prestamo.solicitado` | Préstamos (el lector pide) | | ✔ | ✔ | admin, usuario |
| `prestamo.aprobado` | Préstamos (bibliotecario; al lector le dice dónde recogerlo) | | ✔ | ✔ | admin, usuario |
| `prestamo.rechazado` | Préstamos (bibliotecario, con motivo opcional) | | ✔ | ✔ | admin, usuario |
| `prestamo.cancelado` | Préstamos (lector o bibliotecario) | | ✔ | ✔ | admin, usuario |
| `prestamo.devuelto` | Préstamos | | ✔ | ✔ | admin, usuario |
| `prestamo.vencido` | Préstamos (al marcar vencidos) | | ✔ | ✔ | admin, usuario |

Si una cuenta está en dos salas del mismo evento (un superadmin que edita su propio perfil), en vivo solo recibe la versión del dueño (`except`) y el historial deduplica por `id`.

## Endpoints (`/NotificacionesBiblioTK`)

| Método | Ruta | Quién | Respuesta |
|---|---|---|---|
| GET | `/health` | pública | `{ message }` |
| WS | `/interno/ws` | seis backends autenticados | acciones `evento` y `cierreSesion`; sustituye las dos rutas POST internas |
| GET | `/movil` | landing | `{ url }` de la app del celular |
| GET | `/movil/qr.svg` | landing | QR de esa URL (SVG) |

**`/interno/ws`:** con `NOTIFICACIONES_CLAVE` exige esa clave en el primer mensaje (Docker/Kubernetes); sin ella, solo acepta conexiones desde la misma máquina (desarrollo local). No acepta cabecera `Origin`, tiene 5 segundos para autenticarse y admite mensajes de hasta 64 KiB. El gateway no publica `/interno`.

**URL del celular** (se calcula en cada petición): el contenido de `MOVIL_URL_ARCHIVO` si existe y no está vacío (Compose monta ahí `InfraBiblioTK/movil/url.txt`, que `ip-celular.ps1` reescribe al cambiar la red); si no, `MOVIL_URL`; si no, `http://<IP de la red local>:5177/` (prefiere el Wi-Fi y se salta adaptadores virtuales y la red 192.168.56.x de VirtualBox). Dentro de un contenedor no se ve la IP del computador: ahí hay que fijar `MOVIL_URL`.

## Problemas conocidos

- La sesión se valida al conectar: si vence (30 días) con el socket abierto, sigue conectado hasta que se recargue la página. Cerrar sesión y borrar la cuenta sí cortan el socket.
- El historial vive solo en Redis (7 días, 20 por sala): si Redis se reinicia sin persistencia, se pierde. Es una caché a propósito.
