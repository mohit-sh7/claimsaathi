import { Hono } from "hono";
import { z } from "zod";
import { AppBindings } from "../types";
import { requireAuth, requireRole } from "../middleware/auth";
import { queryAll, queryOne, withDb } from "../lib/db";
import { mapChecklist, mapNonPayable } from "../lib/mappers";

export const adminRoutes = new Hono<AppBindings>();
adminRoutes.use("*", requireAuth, requireRole("ADMIN"));

adminRoutes.get("/checklists", async (c) => {
  const rows = await withDb(c.env, c.executionCtx, (db) =>
    queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM insurer_checklists ORDER BY insurer_code ASC, claim_type ASC`
    )
  );
  return c.json({ checklists: rows.map(mapChecklist) });
});

const checklistDocRuleSchema = z.object({
  docType: z.string().min(2),
  label: z.string().min(2),
  required: z.boolean(),
  order: z.number().int().positive(),
  requiredKeywords: z.array(z.string()).default([]),
  requireSignature: z.boolean().default(false),
  pagesToCheck: z.enum(["any", "first", "last"]).default("any"),
  foundMinConfidence: z.number().min(0).max(1).default(0.6),
  expectedRegion: z
    .object({
      page: z.number().int().positive().optional(),
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
      w: z.number().min(0).max(1),
      h: z.number().min(0).max(1),
    })
    .optional(),
});

adminRoutes.put("/checklists/:insurerCode/:claimType", async (c) => {
  const insurerCode = c.req.param("insurerCode").toUpperCase();
  const claimType = z.enum(["CASHLESS", "REIMBURSEMENT"]).parse(c.req.param("claimType").toUpperCase());

  const body = z
    .object({
      insurerName: z.string().min(2),
      ruleVersion: z.string().default("v1.0"),
      requiredDocsJson: z.array(checklistDocRuleSchema).min(1),
      packetOrderJson: z.array(z.string()).optional(),
    })
    .parse(await c.req.json());

  const packetOrder =
    body.packetOrderJson ??
    [...body.requiredDocsJson].sort((a, b) => a.order - b.order).map((d) => d.docType);

  const row = await withDb(c.env, c.executionCtx, (db) =>
    queryOne<Record<string, unknown>>(
      db,
      `INSERT INTO insurer_checklists (id, insurer_code, insurer_name, claim_type, rule_version, required_docs_json, packet_order_json, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,NOW(),NOW())
       ON CONFLICT (insurer_code, claim_type) DO UPDATE SET
         insurer_name = EXCLUDED.insurer_name,
         rule_version = EXCLUDED.rule_version,
         required_docs_json = EXCLUDED.required_docs_json,
         packet_order_json = EXCLUDED.packet_order_json,
         updated_at = NOW()
       RETURNING *`,
      [
        crypto.randomUUID(),
        insurerCode,
        body.insurerName,
        claimType,
        body.ruleVersion,
        JSON.stringify(body.requiredDocsJson),
        JSON.stringify(packetOrder),
      ]
    )
  );

  return c.json({ checklist: mapChecklist(row!) });
});

adminRoutes.get("/non-payables", async (c) => {
  const rows = await withDb(c.env, c.executionCtx, (db) =>
    queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM irdai_non_payables ORDER BY list_number ASC, sl_no ASC`
    )
  );
  return c.json({ items: rows.map(mapNonPayable) });
});

adminRoutes.post("/non-payables", async (c) => {
  const body = z
    .object({
      listNumber: z.number().int().min(1).max(4),
      slNo: z.number().int().positive(),
      itemName: z.string().min(2),
      category: z.string().min(2),
      keywords: z.array(z.string().min(2)).min(1),
      regexPattern: z.string().optional(),
    })
    .parse(await c.req.json());

  const row = await withDb(c.env, c.executionCtx, (db) =>
    queryOne<Record<string, unknown>>(
      db,
      `INSERT INTO irdai_non_payables (id, list_number, sl_no, item_name, category, keywords, regex_pattern, created_at)
       VALUES ($1,$2,$3,$4,$5,$6::text[],$7,NOW())
       ON CONFLICT (list_number, sl_no) DO UPDATE SET
         item_name = EXCLUDED.item_name,
         category = EXCLUDED.category,
         keywords = EXCLUDED.keywords,
         regex_pattern = EXCLUDED.regex_pattern
       RETURNING *`,
      [
        crypto.randomUUID(),
        body.listNumber,
        body.slNo,
        body.itemName,
        body.category,
        body.keywords,
        body.regexPattern ?? null,
      ]
    )
  );

  return c.json({ item: mapNonPayable(row!) }, 201);
});

adminRoutes.get("/metrics", async (c) => {
  const data = await withDb(c.env, c.executionCtx, async (db) => {
    const [countRow, groupedChecks, docsWithSignals] = await Promise.all([
      queryOne<{ total: string }>(db, `SELECT COUNT(*)::text AS total FROM claim_documents`),
      queryAll<{ status: string; cnt: string }>(
        db,
        `SELECT status, COUNT(*)::text AS cnt FROM document_checks WHERE check_key = 'signature' GROUP BY status`
      ),
      queryAll<{ ocr_signals: unknown }>(
        db,
        `SELECT ocr_signals FROM claim_documents WHERE ocr_signals IS NOT NULL LIMIT 1000`
      ),
    ]);
    return {
      totalDocs: Number(countRow?.total ?? 0),
      groupedChecks,
      docsWithSignals,
    };
  });

  const statusCounts: Record<string, number> = {
    found: 0,
    uncertain: 0,
    missing: 0,
    not_checked: 0,
    not_applicable: 0,
  };
  let totalChecks = 0;
  for (const row of data.groupedChecks) {
    const cnt = Number(row.cnt ?? 0);
    statusCounts[row.status] = cnt;
    totalChecks += cnt;
  }

  let detectorRanDocs = 0;
  let totalSkippedPages = 0;
  const confidences: number[] = [];

  for (const d of data.docsWithSignals) {
    const sig = d.ocr_signals as {
      signalsRan?: { signatures?: boolean; signaturePagesSkipped?: number[] };
      signatures?: Array<{ confidence?: number }>;
    } | null;
    if (sig?.signalsRan?.signatures) detectorRanDocs++;
    if (Array.isArray(sig?.signalsRan?.signaturePagesSkipped)) {
      totalSkippedPages += sig.signalsRan.signaturePagesSkipped.length;
    }
    if (Array.isArray(sig?.signatures)) {
      for (const box of sig.signatures) {
        if (typeof box.confidence === "number") confidences.push(box.confidence);
      }
    }
  }

  const avgConfidence =
    confidences.length > 0
      ? Math.round((confidences.reduce((a, b) => a + b, 0) / confidences.length) * 1000) / 1000
      : null;

  return c.json({
    signatureCheckEnabled: (c.env.SIGNATURE_CHECK_ENABLED ?? "true").toLowerCase() !== "false",
    totalDocuments: data.totalDocs,
    detectorRanRate:
      data.totalDocs > 0 ? Math.round((detectorRanDocs / data.totalDocs) * 1000) / 1000 : 0,
    totalSkippedPages,
    notCheckedRate:
      totalChecks > 0 ? Math.round((statusCounts.not_checked / totalChecks) * 1000) / 1000 : 0,
    signatureStatusCounts: statusCounts,
    confidenceSummary: {
      sampleCount: confidences.length,
      min: confidences.length ? Math.min(...confidences) : null,
      max: confidences.length ? Math.max(...confidences) : null,
      avg: avgConfidence,
    },
  });
});
