import { Router } from "express";
import { qrMovil, urlMovil } from "../utils/movil.js";

export function crearRouter() {
  const router = Router();

  router.get("/health", (_req, res) => {
    res.status(200).json({ message: "Servicio de notificaciones activo" });
  });

  // Para el QR de la landing: a dónde debe ir el celular
  router.get("/movil", (_req, res) => {
    res.set("Cache-Control", "no-cache");
    res.json({ url: urlMovil() });
  });

  router.get("/movil/qr.svg", async (_req, res, next) => {
    try {
      res.set("Cache-Control", "no-cache");
      res.type("image/svg+xml").send(await qrMovil());
    } catch (error) {
      next(error);
    }
  });

  return router;
}
