import { Router } from "express";
import { Alert } from "@prisma/client";
import { prisma } from "../db/prisma";
import { requireAuth } from "../middleware/auth";
import { HttpError } from "../middleware/errorHandler";
import { sanitizeLogText } from "../services/history.service";

export const notificationsRouter = Router();

notificationsRouter.use(requireAuth);

function serializeNotification(alert: Alert) {
  const isRead = Boolean(alert.readAt);
  return {
    id: alert.id,
    claimId: alert.claimId,
    claimDocumentId: alert.claimDocumentId,
    documentVersion: alert.documentVersion,
    alertKey: alert.alertKey,
    channel: alert.channel,
    severity: alert.severity,
    title: sanitizeLogText(alert.title),
    message: sanitizeLogText(alert.message),
    read: isRead,
    isRead,
    readAt: alert.readAt,
    createdAt: alert.createdAt,
  };
}

notificationsRouter.get("/", async (req, res, next) => {
  try {
    const unreadOnly = String(req.query.unreadOnly ?? "").toLowerCase() === "true";
    const [alerts, unreadCount] = await Promise.all([
      prisma.alert.findMany({
        where: {
          userId: req.user!.userId,
          ...(unreadOnly ? { readAt: null } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
      prisma.alert.count({
        where: { userId: req.user!.userId, readAt: null },
      }),
    ]);

    res.json({
      notifications: alerts.map(serializeNotification),
      unreadCount,
    });
  } catch (err) {
    next(err);
  }
});

notificationsRouter.patch("/read-all", async (req, res, next) => {
  try {
    const now = new Date();
    const result = await prisma.alert.updateMany({
      where: { userId: req.user!.userId, readAt: null },
      data: { readAt: now },
    });
    res.json({
      updatedCount: result.count,
      unreadCount: 0,
      readAt: now.toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

notificationsRouter.patch("/:id/read", async (req, res, next) => {
  try {
    const existing = await prisma.alert.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.userId !== req.user!.userId) {
      throw new HttpError(404, "Notification not found");
    }
    const updated =
      existing.readAt !== null
        ? existing
        : await prisma.alert.update({
            where: { id: existing.id },
            data: { readAt: new Date() },
          });
    res.json({ notification: serializeNotification(updated) });
  } catch (err) {
    next(err);
  }
});
