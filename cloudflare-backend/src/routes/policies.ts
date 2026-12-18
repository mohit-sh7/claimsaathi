import { Hono } from "hono";
import { z } from "zod";
import { AppBindings } from "../types";
import { requireAuth } from "../middleware/auth";
import { queryAll, queryOne, withDb } from "../lib/db";
import { HttpError } from "../lib/errors";
import { mapPolicy } from "../lib/mappers";

export const policiesRoutes = new Hono<AppBindings>();
policiesRoutes.use("*", requireAuth);

policiesRoutes.get("/", async (c) => {
  const user = c.get("user");
  const rows = await withDb(c.env, c.executionCtx, (db) =>
    queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM policies WHERE user_id = $1 ORDER BY created_at DESC`,
      [user.userId]
    )
  );
  return c.json({ policies: rows.map(mapPolicy) });
});

policiesRoutes.post("/", async (c) => {
  const user = c.get("user");
  const raw = await c.req.json();
  const body = z
    .object({
      insurerCode: z.string().min(2).max(50),
      policyNumberMasked: z.string().max(40).optional(),
      sumInsuredRupees: z.number().positive(),
      inceptionDate: z.string().min(4),
      roomRentLimitType: z.enum(["PERCENT_SI", "FIXED_AMOUNT", "NO_CAP"]).default("FIXED_AMOUNT"),
      roomRentCapRupees: z.number().nonnegative().default(5000),
      copayPct: z.number().min(0).max(100).default(0),
      deductibleRupees: z.number().nonnegative().default(0),
      subLimitsJson: z.record(z.unknown()).optional(),
      waitingPeriodsJson: z.record(z.unknown()).optional(),
    })
    .parse(raw);

  const inception = new Date(body.inceptionDate);
  if (Number.isNaN(inception.getTime())) {
    throw new HttpError(400, "Invalid inceptionDate");
  }

  const row = await withDb(c.env, c.executionCtx, (db) =>
    queryOne<Record<string, unknown>>(
      db,
      `INSERT INTO policies (
         id, user_id, insurer_code, policy_number_masked, sum_insured, inception_date,
         room_rent_limit_type, room_rent_cap, copay_pct, deductible,
         sub_limits_json, waiting_periods_json, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,NOW(),NOW())
       RETURNING *`,
      [
        crypto.randomUUID(),
        user.userId,
        body.insurerCode.toUpperCase(),
        body.policyNumberMasked ?? null,
        Math.round(body.sumInsuredRupees * 100),
        inception.toISOString(),
        body.roomRentLimitType,
        Math.round(body.roomRentCapRupees * 100),
        body.copayPct,
        Math.round(body.deductibleRupees * 100),
        JSON.stringify(body.subLimitsJson ?? {}),
        JSON.stringify(body.waitingPeriodsJson ?? {}),
      ]
    )
  );

  return c.json({ policy: mapPolicy(row!) }, 201);
});

policiesRoutes.delete("/:policyId", async (c) => {
  const user = c.get("user");
  const policyId = c.req.param("policyId");
  if (!z.string().uuid().safeParse(policyId).success) {
    throw new HttpError(404, "Policy not found");
  }

  await withDb(c.env, c.executionCtx, async (db) => {
    const existing = await queryOne<{ id: string; user_id: string }>(
      db,
      `SELECT id, user_id FROM policies WHERE id = $1`,
      [policyId]
    );
    if (!existing) throw new HttpError(404, "Policy not found");
    if (existing.user_id !== user.userId && user.role !== "ADMIN") {
      throw new HttpError(403, "Forbidden");
    }
    await db.query(`DELETE FROM policies WHERE id = $1`, [policyId]);
  });

  return c.json({ ok: true });
});
