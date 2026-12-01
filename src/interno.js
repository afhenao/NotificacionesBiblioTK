import { WebSocket, WebSocketServer } from "ws";
import { catalogo } from "./eventos.js";
import { esConexionInterna } from "./middlewares/soloInterno.js";
import { cerrarSesion, publicar, RUTA_SOCKET } from "./socket.js";

export const RUTA_INTERNA = "/NotificacionesBiblioTK/interno/ws";

export function crearCanalInterno(servidorHttp, io) {
  const canal = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  function atenderUpgrade(req, socket, head) {
    const ruta = req.url.split("?")[0];
    if (ruta === RUTA_INTERNA) {
      if (req.headers.origin) {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        return;
      }
      canal.handleUpgrade(req, socket, head, (conexion) => {
        canal.emit("connection", conexion, req);
      });
    } else if (ruta !== RUTA_SOCKET && ruta !== `${RUTA_SOCKET}/`) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    }
  }

  servidorHttp.on("upgrade", atenderUpgrade);
  canal.on("connection", (conexion, req) => {
    let autenticado = false;
    let vivo = true;
    let pendientes = 0;
    let secuencia = Promise.resolve();
    const plazo = setTimeout(() => conexion.close(1008, "Autenticación requerida"), 5000);
    plazo.unref();

    function responder(mensaje) {
      if (conexion.readyState !== WebSocket.OPEN) return;
      if (conexion.bufferedAmount > 64 * 1024) {
        conexion.close(1008, "Conexión saturada");
        return;
      }
      conexion.send(JSON.stringify(mensaje));
    }

    async function procesar(datos, binario) {
      if (conexion.readyState !== WebSocket.OPEN) return;
      let mensaje;
      try {
        if (binario) throw new Error();
        mensaje = JSON.parse(datos.toString());
        if (!mensaje || typeof mensaje !== "object" || Array.isArray(mensaje)) throw new Error();
      } catch {
        if (!autenticado) conexion.close(1008, "Autenticación inválida");
        else responder({ accion: "error", message: "Mensaje JSON inválido." });
        return;
      }

      if (!autenticado) {
        if (mensaje.accion !== "autenticar" || !esConexionInterna(req, mensaje.clave)) {
          conexion.close(1008, "Acceso no autorizado");
          return;
        }
        autenticado = true;
        clearTimeout(plazo);
        responder({ accion: "autenticado" });
        return;
      }

      if (mensaje.accion === "evento") {
        const { tipo, datos: contenido } = mensaje;
        if (typeof tipo !== "string" || !Object.hasOwn(catalogo, tipo) ||
          !contenido || typeof contenido !== "object" || Array.isArray(contenido)) {
          responder({ accion: "error", message: "Evento desconocido o sin datos." });
          return;
        }
        const id = await publicar(io, tipo, contenido);
        responder({ accion: "recibido", id });
      } else if (mensaje.accion === "cierreSesion") {
        if (typeof mensaje.tokenHash !== "string" || !/^[0-9a-f]{64}$/.test(mensaje.tokenHash)) {
          responder({ accion: "error", message: "Falta el hash de la sesión." });
          return;
        }
        cerrarSesion(io, mensaje.tokenHash);
        responder({ accion: "recibido" });
      } else {
        responder({ accion: "error", message: "Acción desconocida." });
      }
    }

    conexion.on("message", (datos, binario) => {
      if (++pendientes > 100) {
        conexion.close(1008, "Demasiados mensajes pendientes");
        return;
      }
      secuencia = secuencia.then(() => procesar(datos, binario)).catch((error) => {
        console.error("No se pudo procesar el mensaje interno:", error.message);
        responder({ accion: "error", message: "Error interno del servidor." });
      }).finally(() => { pendientes--; });
    });
    conexion.on("pong", () => { vivo = true; });
    conexion.on("error", () => {
      console.warn("NotificacionesBiblioTK: error en una conexión interna.");
    });
    conexion.on("close", () => clearTimeout(plazo));
    conexion.comprobarConexion = () => {
      if (!vivo) return conexion.terminate();
      vivo = false;
      conexion.ping();
    };
  });

  const latido = setInterval(() => {
    for (const conexion of canal.clients) conexion.comprobarConexion();
  }, 30_000);
  latido.unref();

  return {
    cerrar() {
      clearInterval(latido);
      servidorHttp.off("upgrade", atenderUpgrade);
      for (const conexion of canal.clients) conexion.terminate();
      canal.close();
    },
  };
}
