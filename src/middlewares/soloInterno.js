import { timingSafeEqual } from "node:crypto";

const claveInterna = process.env.NOTIFICACIONES_CLAVE?.trim();
const direccionesLocales = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export function esConexionInterna(req, recibida) {
  if (req.headers.origin || typeof recibida !== "string") return false;
  if (!claveInterna) return direccionesLocales.has(req.socket.remoteAddress);

  const a = Buffer.from(recibida);
  const b = Buffer.from(claveInterna);
  return a.length === b.length && timingSafeEqual(a, b);
}
