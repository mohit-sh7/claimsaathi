import { Hono } from "hono";
import { z } from "zod";
import { AppBindings } from "../types";
import { requireAuth } from "../middleware/auth";
import { queryAll, queryOne, withDb } from "../lib/db";
import { HttpError } from "../lib/errors";
import { mapAlert } from "../lib/mappers";

export const notificationsRoutes = new Hono<AppBindings>();
notificationsRoutes.use("*", requireAuth);

notificationsRoutes.get("/", async (c) => {
  const user = c.get("user");
  const unreadOnly = c.req.query("unreadOnly") === "true";

  const alerts = await withDb(c.env, c.executionCtx, (db) =>
    queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM alerts
       WHERE user_id = $1 ${unreadOnly ? "AND read_at IS NULL" : ""}
       ORDER BY created_at DESC
       LIMIT 50`,
      [user.userId]
    )
  );

  return c.json({ alerts: alerts.map(mapAlert) });
});

notificationsRoutes.patch("/read-all", async (c) => {
  const user = c.get("user");
  await withDb(c.env, c.executionCtx, (db) =>
    db.query(`UPDATE alerts SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL`, [user.userId])
  );
  return c.json({ ok: true });
});

notificationsRoutes.patch("/:id/read", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  if (!z.string().uuid().safeParse(id).success) {
    throw new HttpError(404, "Alert not found");
  }

  const updated = await withDb(c.env, c.executionCtx, async (db) => {
    const alert = await queryOne<Record<string, unknown>>(db, `SELECT * FROM alerts WHERE id = $1`, [id]);
    if (!alert) throw new HttpError(404, "Alert not found");
    if (String(alert.user_id) !== user.userId) throw new HttpError(403, "Forbidden");
    return queryOne<Record<string, unknown>>(
      db,
      `UPDATE alerts SET read_at = NOW() WHERE id = $1 RETURNING *`,
      [id]
    );
  });

  return c.json({ alert: mapAlert(updated!) });
});
