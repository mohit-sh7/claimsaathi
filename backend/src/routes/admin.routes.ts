import { Router } from "express";
import { CheckStatus, ClaimType, UserRole } from "@prisma/client";
import { z } from "zod";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { requireAuth, requireRole } from "../middleware/auth";
import { serializeJson } from "../utils/serialize";

export const adminRouter = Router();

adminRouter.use(requireAuth, requireRole(UserRole.ADMIN));

adminRouter.get("/checklists", async (_req, res, next) => {
  try {
    const checklists = await prisma.insurerChecklist.findMany({
      orderBy: [{ insurerCode: "asc" }, { claimType: "asc" }],
    });
    res.json({ checklists });
  } catch (err) {
    next(err);
  }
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

/**
 * W4: Data-driven checklist & signature threshold update (takes effect immediately without deploy)
 */
adminRouter.put("/checklists/:insurerCode/:claimType", async (req, res, next) => {
  try {
    const insurerCode = req.params.insurerCode.toUpperCase();
    const claimType = z.nativeEnum(ClaimType).parse(req.params.claimType.toUpperCase());

    const body = z
      .object({
        insurerName: z.string().min(2),
        ruleVersion: z.string().default("v1.0"),
        requiredDocsJson: z.array(checklistDocRuleSchema).min(1),
        packetOrderJson: z.array(z.string()).optional(),
      })
      .parse(req.body);

    const packetOrder =
      body.packetOrderJson ??
      [...body.requiredDocsJson].sort((a, b) => a.order - b.order).map((d) => d.docType);

    const checklist = await prisma.insurerChecklist.upsert({
      where: {
        insurerCode_claimType: { insurerCode, claimType },
      },
      update: {
        insurerName: body.insurerName,
        ruleVersion: body.ruleVersion,
        requiredDocsJson: body.requiredDocsJson as object,
        packetOrderJson: packetOrder as object,
      },
      create: {
        insurerCode,
        insurerName: body.insurerName,
        claimType,
        ruleVersion: body.ruleVersion,
        requiredDocsJson: body.requiredDocsJson as object,
        packetOrderJson: packetOrder as object,
      },
    });

    res.json({ checklist });
  } catch (err) {
    next(err);
  }
});

adminRouter.get("/non-payables", async (_req, res, next) => {
  try {
    const items = await prisma.irdaiNonPayable.findMany({
      orderBy: [{ listNumber: "asc" }, { slNo: "asc" }],
    });
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

adminRouter.post("/non-payables", async (req, res, next) => {
  try {
    const body = z
      .object({
        listNumber: z.number().int().min(1).max(4),
        slNo: z.number().int().positive(),
        itemName: z.string().min(2),
        category: z.string().min(2),
        keywords: z.array(z.string().min(2)).min(1),
        regexPattern: z.string().optional(),
      })
      .parse(req.body);

    const created = await prisma.irdaiNonPayable.upsert({
      where: {
        listNumber_slNo: { listNumber: body.listNumber, slNo: body.slNo },
      },
      update: body,
      create: body,
    });
    res.status(201).json({ item: created });
  } catch (err) {
    next(err);
  }
});

/**
 * W9: Ops & Privacy metrics (Zero PII — counts and rates only)
 */
adminRouter.get("/metrics", async (_req, res, next) => {
  try {
    const [totalDocs, checksByStatus, docsWithSignals] = await Promise.all([
      prisma.claimDocument.count(),
      prisma.documentCheck.groupBy({
        by: ["status"],
        where: { checkKey: "signature" },
        _count: { _all: true },
      }),
      prisma.claimDocument.findMany({
        where: { ocrSignals: { not: undefined } },
        select: { ocrSignals: true },
        take: 1000,
      }),
    ]);

    const statusCounts: Record<string, number> = {
      [CheckStatus.found]: 0,
      [CheckStatus.uncertain]: 0,
      [CheckStatus.missing]: 0,
      [CheckStatus.not_checked]: 0,
      [CheckStatus.not_applicable]: 0,
    };
    let totalChecks = 0;
    for (const row of checksByStatus) {
      statusCounts[row.status] = row._count._all;
      totalChecks += row._count._all;
    }

    let detectorRanDocs = 0;
    let totalSkippedPages = 0;
    const confidences: number[] = [];

    for (const d of docsWithSignals) {
      const sig = d.ocrSignals as {
        signalsRan?: { signatures?: boolean; signaturePagesSkipped?: number[] };
        signatures?: Array<{ confidence?: number }>;
      } | null;
      if (sig?.signalsRan?.signatures) detectorRanDocs++;
      if (Array.isArray(sig?.signalsRan?.signaturePagesSkipped)) {
        totalSkippedPages += sig!.signalsRan!.signaturePagesSkipped!.length;
      }
      if (Array.isArray(sig?.signatures)) {
        for (const box of sig!.signatures!) {
          if (typeof box.confidence === "number") confidences.push(box.confidence);
        }
      }
    }

    const avgConfidence =
      confidences.length > 0
        ? Math.round((confidences.reduce((a, b) => a + b, 0) / confidences.length) * 1000) / 1000
        : null;

    res.json(
      serializeJson({
        signatureCheckEnabled: env.SIGNATURE_CHECK_ENABLED,
        totalDocuments: totalDocs,
        detectorRanRate: totalDocs > 0 ? Math.round((detectorRanDocs / totalDocs) * 1000) / 1000 : 0,
        totalSkippedPages,
        notCheckedRate:
          totalChecks > 0
            ? Math.round((statusCounts[CheckStatus.not_checked] / totalChecks) * 1000) / 1000
            : 0,
        signatureStatusCounts: statusCounts,
        confidenceSummary: {
          sampleCount: confidences.length,
          min: confidences.length ? Math.min(...confidences) : null,
          max: confidences.length ? Math.max(...confidences) : null,
          avg: avgConfidence,
        },
      })
    );
  } catch (err) {
    next(err);
  }
});
