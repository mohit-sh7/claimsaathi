import { Hono } from "hono";
import { z } from "zod";
import { AppBindings } from "../types";
import { queryAll, queryOne, withDb } from "../lib/db";
import { HttpError } from "../lib/errors";
import { mapChecklist } from "../lib/mappers";

export const checklistsRoutes = new Hono<AppBindings>();

checklistsRoutes.get("/", async (c) => {
  const rows = await withDb(c.env, c.executionCtx, (db) =>
    queryAll<Record<string, unknown>>(
      db,
      `SELECT id, insurer_code, insurer_name, claim_type, rule_version, required_docs_json
       FROM insurer_checklists
       ORDER BY insurer_name ASC`
    )
  );

  return c.json({
    checklists: rows.map((r) => ({
      id: String(r.id),
      insurerCode: String(r.insurer_code),
      insurerName: String(r.insurer_name),
      claimType: String(r.claim_type),
      ruleVersion: String(r.rule_version),
      requiredDocsJson: r.required_docs_json ?? [],
    })),
  });
});

checklistsRoutes.get("/:insurerCode/:claimType", async (c) => {
  const insurerCode = c.req.param("insurerCode").toUpperCase();
  const claimType = z.enum(["CASHLESS", "REIMBURSEMENT"]).parse(c.req.param("claimType").toUpperCase());

  const row = await withDb(c.env, c.executionCtx, (db) =>
    queryOne<Record<string, unknown>>(
      db,
      `SELECT * FROM insurer_checklists WHERE insurer_code = $1 AND claim_type = $2`,
      [insurerCode, claimType]
    )
  );
  if (!row) {
    throw new HttpError(404, `Checklist not found for ${insurerCode} (${claimType})`);
  }
  return c.json({ checklist: mapChecklist(row) });
});
