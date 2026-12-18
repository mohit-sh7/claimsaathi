import { Hono } from "hono";
import { Client } from "pg";
import { z } from "zod";
import { AppBindings, UserRole } from "../types";
import { requireAuth } from "../middleware/auth";
import { queryAll, queryOne, withDb } from "../lib/db";
import { HttpError, logStructured } from "../lib/errors";
import { verifyPreviewJwt } from "../lib/crypto";
import { buildSignedPreviewUrl, loadDecryptedDocument, storeEncryptedDocument } from "../lib/storage";
import {
  buildSanitizedClaimHistory,
  mapClaim,
  mapClaimAudit,
  mapClaimDocument,
  mapClaimOutcome,
} from "../lib/mappers";
import { computePayoutEstimate } from "../../../backend/src/services/payoutEstimate.service";
import { ChecklistDocRule, computeLiveClaimChecklist, formatDocumentChecksResponse } from "../services/checksAndReadiness";
import {
  DbClaim,
  DbDocument,
  compileClaimPacketPdf,
  generateClaimAuditReportPdf,
  getClaimReadinessEvaluation,
  recomputeClaimAudit,
} from "../services/auditAndPdf";
import { callGeminiWithMaskedText } from "../services/piiAndLlm";

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/tiff",
  "image/webp",
]);
const ALLOWED_EXTENSIONS = new Set([".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".webp"]);

export const claimsRoutes = new Hono<AppBindings>();

async function assertClaimAccess(db: Client, claimId: string, userId: string, role: UserRole) {
  if (!z.string().uuid().safeParse(claimId).success) {
    throw new HttpError(404, "Claim not found");
  }
  const claim = await queryOne<DbClaim>(db, `SELECT * FROM claims WHERE id = $1`, [claimId]);
  if (!claim) throw new HttpError(404, "Claim not found");
  if (role !== "ADMIN" && claim.user_id !== userId) {
    throw new HttpError(403, "Forbidden: you do not own this claim");
  }
  return claim;
}

function getFileExtension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return "";
  return filename.slice(dot).toLowerCase();
}

async function parseValidatedUpload(rawReq: Request): Promise<{
  bytes: Uint8Array;
  filename: string;
  mimeType: string;
  size: number;
  explicitDocType: string;
}> {
  const form = await rawReq.formData();
  const fileEntry = form.get("file");
  if (!fileEntry || typeof fileEntry === "string") {
    throw new HttpError(400, "Missing file upload field 'file'");
  }
  const file = fileEntry as File;
  const filename = file.name || "document.bin";
  const mimeType = file.type || "application/octet-stream";
  const ext = getFileExtension(filename);

  if (!ALLOWED_MIME_TYPES.has(mimeType) || !ALLOWED_EXTENSIONS.has(ext)) {
    throw new HttpError(400, "Unsupported file format. Allowed: PDF, PNG, JPG, JPEG, TIF, TIFF, WEBP.");
  }

  const buf = await file.arrayBuffer();
  if (buf.byteLength > MAX_UPLOAD_BYTES) {
    throw new HttpError(413, "File exceeds 25 MB limit.");
  }

  const docTypeRaw = form.get("docType");
  const explicitDocType =
    typeof docTypeRaw === "string" && docTypeRaw.trim() ? docTypeRaw.trim() : "unknown";

  return {
    bytes: new Uint8Array(buf),
    filename,
    mimeType,
    size: buf.byteLength,
    explicitDocType,
  };
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function buildPdfHttpResponse(encoding: string | undefined, pdfBytes: Uint8Array, filename: string) {
  if (encoding === "base64") {
    return new Response(
      JSON.stringify({
        filename,
        mimeType: "application/pdf",
        base64: uint8ToBase64(pdfBytes),
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        },
      }
    );
  }
  const copy = new Uint8Array(pdfBytes.length);
  copy.set(pdfBytes);
  return new Response(copy.buffer as ArrayBuffer, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

function formatRupeesFromPaise(paise: number | null | undefined): string {
  const rupees = Math.round(Number(paise ?? 0) / 100);
  return `₹${rupees.toLocaleString("en-IN")}`;
}

export function buildDeterministicClaimQaAnswer(input: {
  question: string;
  insurerCode: string;
  claimType: string;
  readinessTier: string;
  readinessPct: number;
  missingRequiredLabels: string[];
  actionRequiredLabels: string[];
  aiMissingItems: string[];
  nonPayableCutPaise: number;
  roomAndCopayCutPaise: number;
  estimatedPayablePaise: number;
  hasPlaceholderWarning: boolean;
  grievanceSummary?: string | null;
}): string {
  const steps: string[] = [];
  if (input.missingRequiredLabels.length > 0) {
    steps.push(`Upload the ${input.missingRequiredLabels.length} missing required document(s): ${input.missingRequiredLabels.join(", ")}.`);
  }
  if (input.actionRequiredLabels.length > 0) {
    steps.push(`Resolve flagged review items on: ${input.actionRequiredLabels.join(", ")}.`);
  }
  if (input.hasPlaceholderWarning) {
    steps.push("Replace any placeholder/sample signature text with a signed & stamped hospital copy.");
  }
  if (input.aiMissingItems.length > 0) {
    steps.push(`Verify missing details highlighted by audit: ${input.aiMissingItems.slice(0, 4).join("; ")}.`);
  }
  if (input.nonPayableCutPaise > 0) {
    steps.push(`Review IRDAI Annexure I non-payable deductions (${formatRupeesFromPaise(input.nonPayableCutPaise)}) and remove or clarify any misclassified consumables.`);
  }
  if (input.roomAndCopayCutPaise > 0) {
    steps.push(`Check room-rent / co-pay deductions (${formatRupeesFromPaise(input.roomAndCopayCutPaise)}) against your policy sub-limit.`);
  }
  if (steps.length === 0) {
    steps.push("All required documents look consistent — click Confirm Flagged Details and download the Claim Packet PDF for submission.");
  }

  const readinessLine = `${input.insurerCode.replace(/_/g, " ")} (${input.claimType}): readiness tier ${input.readinessTier}, ${input.readinessPct}% checklist completeness, estimated payable ${formatRupeesFromPaise(input.estimatedPayablePaise)}.`;
  const numbered = steps.map((s, i) => `${i + 1}. ${s}`).join("\n");
  const extra = input.grievanceSummary ? `\n\nAudit Note: ${input.grievanceSummary}` : "";
  return `${readinessLine}\n\nRecommended next steps:\n${numbered}${extra}`;
}

// Public token-verified preview endpoint
claimsRoutes.get("/documents/preview", async (c) => {
  const token = String(c.req.query("token") ?? "");
  if (!token) throw new HttpError(400, "Missing preview token");

  const decoded = await verifyPreviewJwt(token, c.env);
  const bytes = await withDb(c.env, c.executionCtx, (db) =>
    loadDecryptedDocument(db, c.env, decoded.objectKey)
  );
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return new Response(copy.buffer as ArrayBuffer, {
    status: 200,
    headers: {
      "Content-Type": decoded.mimeType,
      "Cache-Control": "no-store",
    },
  });
});

// Stateless payout estimate
claimsRoutes.post("/payout-estimate", async (c) => {
  const body = z
    .object({
      totalHospitalBillRupees: z.number().nonnegative(),
      sumInsuredRupees: z.number().positive(),
      policyRoomCapPerDayRupees: z.number().nonnegative(),
      actualRoomRentPerDayRupees: z.number().nonnegative(),
      hospitalStayDays: z.number().int().nonnegative().default(1),
      copayPct: z.number().min(0).max(100).default(0),
      consumablesRupees: z.number().nonnegative().default(0),
      deductibleRupees: z.number().nonnegative().default(0),
    })
    .parse(await c.req.json());

  return c.json(computePayoutEstimate(body));
});

// Authenticated claim routes
claimsRoutes.use("/claims", requireAuth);
claimsRoutes.use("/claims/*", requireAuth);

claimsRoutes.get("/claims", async (c) => {
  const user = c.get("user");
  const payload = await withDb(c.env, c.executionCtx, async (db) => {
    const claims = await queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM claims WHERE user_id = $1 ORDER BY created_at DESC`,
      [user.userId]
    );
    const claimIds = claims.map((x) => String(x.id));
    if (claimIds.length === 0) return [];

    const [docs, audits] = await Promise.all([
      queryAll<Record<string, unknown>>(
        db,
        `SELECT id, claim_id, doc_type, original_filename, ocr_status, needs_review, page_count, version, created_at
         FROM claim_documents WHERE claim_id = ANY($1::uuid[])`,
        [claimIds]
      ),
      queryAll<Record<string, unknown>>(
        db,
        `SELECT DISTINCT ON (claim_id) * FROM claim_audits WHERE claim_id = ANY($1::uuid[]) ORDER BY claim_id, created_at DESC`,
        [claimIds]
      ),
    ]);

    return claims.map((cl) => ({
      ...mapClaim(cl),
      documents: docs
        .filter((d) => String(d.claim_id) === String(cl.id))
        .map((d) => ({
          id: String(d.id),
          docType: String(d.doc_type),
          originalFilename: String(d.original_filename),
          ocrStatus: String(d.ocr_status),
          needsReview: Boolean(d.needs_review),
          pageCount: Number(d.page_count ?? 1),
          version: Number(d.version ?? 1),
          createdAt: new Date(d.created_at as Date | string).toISOString(),
        })),
      audits: audits.filter((a) => String(a.claim_id) === String(cl.id)).map(mapClaimAudit),
    }));
  });

  return c.json({ claims: payload });
});

claimsRoutes.get("/claims/history", async (c) => {
  const user = c.get("user");
  const history = await withDb(c.env, c.executionCtx, async (db) => {
    const claims = await queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM claims WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 25`,
      [user.userId]
    );
    const claimIds = claims.map((cl) => String(cl.id));
    if (claimIds.length === 0) return [];

    const [docs, audits, alerts] = await Promise.all([
      queryAll<Record<string, unknown>>(
        db,
        `SELECT id, claim_id, doc_type, original_filename, ocr_status, version, needs_review, error_code, created_at, updated_at
         FROM claim_documents WHERE claim_id = ANY($1::uuid[]) ORDER BY created_at ASC`,
        [claimIds]
      ),
      queryAll<Record<string, unknown>>(
        db,
        `SELECT DISTINCT ON (claim_id) * FROM claim_audits WHERE claim_id = ANY($1::uuid[]) ORDER BY claim_id, created_at DESC`,
        [claimIds]
      ),
      queryAll<Record<string, unknown>>(
        db,
        `SELECT * FROM alerts WHERE claim_id = ANY($1::uuid[]) ORDER BY created_at DESC LIMIT 250`,
        [claimIds]
      ),
    ]);

    return buildSanitizedClaimHistory(
      claims.map((cl) => {
        const cid = String(cl.id);
        return {
          claim: cl,
          documents: docs.filter((d) => String(d.claim_id) === cid),
          latestAudit: audits.find((a) => String(a.claim_id) === cid) ?? null,
          alerts: alerts.filter((a) => String(a.claim_id) === cid).slice(0, 20),
        };
      })
    );
  });

  return c.json({ history });
});

claimsRoutes.post("/claims", async (c) => {
  const user = c.get("user");
  const body = z
    .object({
      insurerCode: z.string().min(2).max(50),
      claimType: z.enum(["CASHLESS", "REIMBURSEMENT"]).default("REIMBURSEMENT"),
      policyId: z.string().uuid().optional(),
      hospitalName: z.string().max(150).optional(),
    })
    .parse(await c.req.json());

  const claimRow = await withDb(c.env, c.executionCtx, async (db) => {
    if (body.policyId) {
      const policy = await queryOne<{ user_id: string }>(db, `SELECT user_id FROM policies WHERE id = $1`, [
        body.policyId,
      ]);
      if (!policy || policy.user_id !== user.userId) {
        throw new HttpError(403, "Forbidden: policy does not belong to you");
      }
    }

    return queryOne<Record<string, unknown>>(
      db,
      `INSERT INTO claims (id, user_id, insurer_code, claim_type, policy_id, hospital_name, status, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,'DRAFT',NOW(),NOW())
       RETURNING *`,
      [
        crypto.randomUUID(),
        user.userId,
        body.insurerCode.toUpperCase(),
        body.claimType,
        body.policyId ?? null,
        body.hospitalName ?? null,
      ]
    );
  });

  return c.json({ claim: mapClaim(claimRow!) }, 201);
});

claimsRoutes.get("/claims/:claimId", async (c) => {
  const user = c.get("user");
  const claimId = c.req.param("claimId");

  const claimPayload = await withDb(c.env, c.executionCtx, async (db) => {
    const claim = await assertClaimAccess(db, claimId, user.userId, user.role);
    const [policy, docs, latestAudit] = await Promise.all([
      claim.policy_id
        ? queryOne<Record<string, unknown>>(db, `SELECT * FROM policies WHERE id = $1`, [claim.policy_id])
        : Promise.resolve(null),
      queryAll<Record<string, unknown>>(
        db,
        `SELECT * FROM claim_documents WHERE claim_id = $1 ORDER BY created_at ASC`,
        [claim.id]
      ),
      queryOne<Record<string, unknown>>(
        db,
        `SELECT * FROM claim_audits WHERE claim_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [claim.id]
      ),
    ]);

    const docIds = docs.map((d) => String(d.id));
    const checks =
      docIds.length > 0
        ? await queryAll<Record<string, unknown>>(
            db,
            `SELECT * FROM document_checks WHERE claim_document_id = ANY($1::uuid[])`,
            [docIds]
          )
        : [];

    return mapClaim(claim as unknown as Record<string, unknown>, {
      policy,
      documents: docs.map((doc) => ({
        doc,
        checks: checks.filter((ck) => String(ck.claim_document_id) === String(doc.id)),
      })),
      audits: latestAudit ? [latestAudit] : [],
    });
  });

  return c.json({ claim: claimPayload });
});

claimsRoutes.post("/claims/:claimId/documents", async (c) => {
  const user = c.get("user");
  const claimId = c.req.param("claimId");
  const upload = await parseValidatedUpload(c.req.raw);

  const ext = getFileExtension(upload.filename) || ".bin";
  const objectKey = `claims/${claimId}/${crypto.randomUUID()}${ext}`;
  const docId = crypto.randomUUID();
  const jobId = crypto.randomUUID();

  const docRow = await withDb(c.env, c.executionCtx, async (db) => {
    const claim = await assertClaimAccess(db, claimId, user.userId, user.role);
    await storeEncryptedDocument(db, c.env, objectKey, upload.bytes, upload.mimeType);

    const created = await queryOne<Record<string, unknown>>(
      db,
      `INSERT INTO claim_documents (
         id, claim_id, s3_object_key, original_filename, mime_type, file_size_bytes,
         doc_type, version, ocr_status, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,1,'PENDING',NOW(),NOW())
       RETURNING *`,
      [docId, claim.id, objectKey, upload.filename, upload.mimeType, upload.size, upload.explicitDocType]
    );

    await db.query(`UPDATE claims SET status = 'OCR_PROCESSING', updated_at = NOW() WHERE id = $1`, [claim.id]);

    await c.env.OCR_QUEUE.send({
      claimId: claim.id,
      claimDocumentId: docId,
      userId: claim.user_id,
      documentVersion: 1,
      explicitDocType: upload.explicitDocType,
    });

    return created;
  });

  return c.json(
    {
      document: mapClaimDocument(docRow!),
      jobId,
      status: "OCR_PROCESSING",
    },
    202
  );
});

claimsRoutes.post("/claims/:claimId/documents/:docId/reupload", async (c) => {
  const user = c.get("user");
  const claimId = c.req.param("claimId");
  const docId = c.req.param("docId");
  const upload = await parseValidatedUpload(c.req.raw);

  const ext = getFileExtension(upload.filename) || ".bin";
  const objectKey = `claims/${claimId}/${crypto.randomUUID()}${ext}`;
  const jobId = crypto.randomUUID();

  const updatedRow = await withDb(c.env, c.executionCtx, async (db) => {
    const claim = await assertClaimAccess(db, claimId, user.userId, user.role);
    if (!z.string().uuid().safeParse(docId).success) {
      throw new HttpError(404, "Document not found");
    }
    const existingDoc = await queryOne<DbDocument>(db, `SELECT * FROM claim_documents WHERE id = $1`, [docId]);
    if (!existingDoc || existingDoc.claim_id !== claim.id) {
      throw new HttpError(404, "Document not found");
    }

    await storeEncryptedDocument(db, c.env, objectKey, upload.bytes, upload.mimeType);
    const nextVersion = existingDoc.version + 1;

    const updated = await queryOne<Record<string, unknown>>(
      db,
      `UPDATE claim_documents SET
         s3_object_key = $2,
         original_filename = $3,
         mime_type = $4,
         file_size_bytes = $5,
         version = $6,
         ocr_status = 'PENDING',
         needs_review = false,
         review_reasons = '[]'::jsonb,
         user_confirmed = false,
         error_code = NULL,
         updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [existingDoc.id, objectKey, upload.filename, upload.mimeType, upload.size, nextVersion]
    );

    await db.query(`UPDATE claims SET status = 'OCR_PROCESSING', updated_at = NOW() WHERE id = $1`, [claim.id]);

    await c.env.OCR_QUEUE.send({
      claimId: claim.id,
      claimDocumentId: existingDoc.id,
      userId: claim.user_id,
      documentVersion: nextVersion,
      explicitDocType: existingDoc.doc_type,
    });

    return updated;
  });

  return c.json(
    {
      document: mapClaimDocument(updatedRow!),
      version: Number(updatedRow!.version),
      jobId,
    },
    202
  );
});

claimsRoutes.get("/claims/:claimId/documents/:docId/checks", async (c) => {
  const user = c.get("user");
  const claimId = c.req.param("claimId");
  const docId = c.req.param("docId");

  const payload = await withDb(c.env, c.executionCtx, async (db) => {
    await assertClaimAccess(db, claimId, user.userId, user.role);
    if (!z.string().uuid().safeParse(docId).success) throw new HttpError(404, "Document not found");

    const doc = await queryOne<DbDocument>(db, `SELECT * FROM claim_documents WHERE id = $1`, [docId]);
    if (!doc || doc.claim_id !== claimId) throw new HttpError(404, "Document not found");

    const checks = await queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM document_checks WHERE claim_document_id = $1 ORDER BY created_at DESC`,
      [doc.id]
    );
    return formatDocumentChecksResponse(
      doc.id,
      doc.doc_type,
      checks.map((ck) => ({
        checkKey: String(ck.check_key),
        status: ck.status as "found" | "uncertain" | "missing" | "not_checked" | "not_applicable",
        confidence: ck.confidence === null || ck.confidence === undefined ? null : Number(ck.confidence),
        boxes: ck.boxes,
        expectedRegion: ck.expected_region,
        reason: (ck.reason as string | null) ?? null,
      }))
    );
  });

  return c.json(payload);
});

claimsRoutes.post("/claims/:claimId/documents/:docId/confirm", async (c) => {
  const user = c.get("user");
  const claimId = c.req.param("claimId");
  const docId = c.req.param("docId");

  const result = await withDb(c.env, c.executionCtx, async (db) => {
    await assertClaimAccess(db, claimId, user.userId, user.role);
    if (!z.string().uuid().safeParse(docId).success) throw new HttpError(404, "Document not found");

    const existing = await queryOne<DbDocument>(db, `SELECT * FROM claim_documents WHERE id = $1`, [docId]);
    if (!existing || existing.claim_id !== claimId) throw new HttpError(404, "Document not found");

    const updated = await queryOne<Record<string, unknown>>(
      db,
      `UPDATE claim_documents SET user_confirmed = true, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [docId]
    );
    const audit = await recomputeClaimAudit(db, c.env, claimId);
    return {
      document: mapClaimDocument(updated!),
      claimStatus: audit?.claimStatus,
      audit: audit?.audit ? mapClaimAudit(audit.audit as unknown as Record<string, unknown>) : null,
    };
  });

  return c.json(result);
});

claimsRoutes.get("/claims/:claimId/checklist", async (c) => {
  const user = c.get("user");
  const claimId = c.req.param("claimId");

  const payload = await withDb(c.env, c.executionCtx, async (db) => {
    const claim = await assertClaimAccess(db, claimId, user.userId, user.role);
    const [checklist, docs] = await Promise.all([
      queryOne<{ rule_version: string; required_docs_json: unknown }>(
        db,
        `SELECT rule_version, required_docs_json FROM insurer_checklists WHERE insurer_code = $1 AND claim_type = $2`,
        [claim.insurer_code, claim.claim_type]
      ),
      queryAll<DbDocument>(
        db,
        `SELECT * FROM claim_documents WHERE claim_id = $1 ORDER BY created_at ASC`,
        [claim.id]
      ),
    ]);

    const docIds = docs.map((d) => d.id);
    const checks =
      docIds.length > 0
        ? await queryAll<Record<string, unknown>>(
            db,
            `SELECT claim_document_id, check_key, status FROM document_checks WHERE claim_document_id = ANY($1::uuid[])`,
            [docIds]
          )
        : [];

    const requiredDocs = (checklist?.required_docs_json as ChecklistDocRule[] | undefined) ?? [];
    const live = computeLiveClaimChecklist(
      requiredDocs,
      docs.map((d) => ({
        id: d.id,
        docType: d.doc_type,
        ocrStatus: d.ocr_status,
        needsReview: d.needs_review,
        userConfirmed: d.user_confirmed,
        extractedJson: d.extracted_json,
        checks: checks
          .filter((ck) => String(ck.claim_document_id) === d.id)
          .map((ck) => ({
            checkKey: String(ck.check_key),
            status: ck.status as "found" | "uncertain" | "missing" | "not_checked" | "not_applicable",
          })),
      }))
    );

    return {
      claimId: claim.id,
      insurerCode: claim.insurer_code,
      claimType: claim.claim_type,
      claimStatus: claim.status,
      ruleVersion: checklist?.rule_version ?? "v1.0",
      ...live,
    };
  });

  return c.json(payload);
});

claimsRoutes.get("/claims/:claimId/documents/:docId/preview-url", async (c) => {
  const user = c.get("user");
  const claimId = c.req.param("claimId");
  const docId = c.req.param("docId");

  const signed = await withDb(c.env, c.executionCtx, async (db) => {
    await assertClaimAccess(db, claimId, user.userId, user.role);
    if (!z.string().uuid().safeParse(docId).success) throw new HttpError(404, "Document not found");

    const doc = await queryOne<DbDocument>(db, `SELECT * FROM claim_documents WHERE id = $1`, [docId]);
    if (!doc || doc.claim_id !== claimId) throw new HttpError(404, "Document not found");

    const reqOrigin = new URL(c.req.url).origin;
    return buildSignedPreviewUrl(c.env, reqOrigin, doc.s3_object_key, doc.id, doc.mime_type);
  });

  c.header("Cache-Control", "no-store");
  return c.json(signed);
});

claimsRoutes.get("/claims/:claimId/audit", async (c) => {
  const user = c.get("user");
  const claimId = c.req.param("claimId");

  const payload = await withDb(c.env, c.executionCtx, async (db) => {
    await assertClaimAccess(db, claimId, user.userId, user.role);
    const audit = await queryOne<Record<string, unknown>>(
      db,
      `SELECT * FROM claim_audits WHERE claim_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [claimId]
    );
    if (!audit) {
      const fresh = await recomputeClaimAudit(db, c.env, claimId);
      return {
        audit: fresh?.audit
          ? {
              ...mapClaimAudit(fresh.audit as unknown as Record<string, unknown>),
              readinessTier: fresh.readiness.tier,
              readinessScore: fresh.readiness.readinessScore,
              readinessFactors: fresh.readiness.factors,
              policyRiskAlerts: fresh.readiness.policyRiskAlerts,
            }
          : null,
        claimStatus: fresh?.claimStatus,
      };
    }

    const waitingAlerts = Array.isArray(audit.waiting_period_alerts_json)
      ? (audit.waiting_period_alerts_json as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    const readiness = await getClaimReadinessEvaluation(db, claimId, waitingAlerts);

    return {
      audit: {
        ...mapClaimAudit(audit),
        ...(readiness
          ? {
              readinessTier: readiness.tier,
              readinessScore: readiness.readinessScore,
              readinessFactors: readiness.factors,
              policyRiskAlerts: readiness.policyRiskAlerts,
            }
          : {}),
      },
    };
  });

  return c.json(payload);
});

claimsRoutes.post("/claims/:claimId/audit/run", async (c) => {
  const user = c.get("user");
  const claimId = c.req.param("claimId");

  const payload = await withDb(c.env, c.executionCtx, async (db) => {
    await assertClaimAccess(db, claimId, user.userId, user.role);
    const fresh = await recomputeClaimAudit(db, c.env, claimId);
    return {
      audit: fresh?.audit
        ? {
            ...mapClaimAudit(fresh.audit as unknown as Record<string, unknown>),
            readinessTier: fresh.readiness.tier,
            readinessScore: fresh.readiness.readinessScore,
            readinessFactors: fresh.readiness.factors,
            policyRiskAlerts: fresh.readiness.policyRiskAlerts,
          }
        : null,
      claimStatus: fresh?.claimStatus,
    };
  });

  return c.json(payload);
});

claimsRoutes.get("/claims/:claimId/report", async (c) => {
  const user = c.get("user");
  const claimId = c.req.param("claimId");
  const encoding = c.req.query("encoding");

  const pdfBytes = await withDb(c.env, c.executionCtx, async (db) => {
    const claim = await assertClaimAccess(db, claimId, user.userId, user.role);
    return generateClaimAuditReportPdf(db, claim.id);
  });

  return buildPdfHttpResponse(encoding, pdfBytes, `ClaimSaathi-Audit-Report-${claimId}.pdf`);
});

claimsRoutes.get("/claims/:claimId/packet", async (c) => {
  const user = c.get("user");
  const claimId = c.req.param("claimId");
  const encoding = c.req.query("encoding");

  const pdfBytes = await withDb(c.env, c.executionCtx, async (db) => {
    const claim = await assertClaimAccess(db, claimId, user.userId, user.role);
    const docs = await queryAll<DbDocument>(
      db,
      `SELECT * FROM claim_documents WHERE claim_id = $1 AND ocr_status = 'COMPLETED'`,
      [claim.id]
    );
    if (docs.length === 0) {
      throw new HttpError(400, "No verified documents available to assemble claim packet.");
    }

    const docIds = docs.map((d) => d.id);
    const [checks, latestAudit, checklist] = await Promise.all([
      queryAll<Record<string, unknown>>(
        db,
        `SELECT claim_document_id, status FROM document_checks WHERE claim_document_id = ANY($1::uuid[])`,
        [docIds]
      ),
      queryOne<Record<string, unknown>>(
        db,
        `SELECT * FROM claim_audits WHERE claim_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [claim.id]
      ),
      queryOne<{ packet_order_json: unknown }>(
        db,
        `SELECT packet_order_json FROM insurer_checklists WHERE insurer_code = $1 AND claim_type = $2`,
        [claim.insurer_code, claim.claim_type]
      ),
    ]);

    const waitingAlerts = Array.isArray(latestAudit?.waiting_period_alerts_json)
      ? (latestAudit.waiting_period_alerts_json as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    const readiness = await getClaimReadinessEvaluation(db, claim.id, waitingAlerts);
    const issueCount = checks.filter((ck) => ck.status === "missing" || ck.status === "uncertain").length;

    const packetOrder = (checklist?.packet_order_json as string[] | undefined) ?? [
      "discharge_summary",
      "itemized_bill",
      "payment_receipts",
      "claim_form_part_a_b",
      "pharmacy_receipt",
      "lab_reports",
      "id_card",
    ];

    return compileClaimPacketPdf(db, c.env, {
      claim,
      packetOrder,
      documents: docs,
      readinessTier: readiness?.tier,
      totalBilledPaise: latestAudit ? Number(latestAudit.total_billed_paise) : undefined,
      estimatedPayablePaise: latestAudit ? Number(latestAudit.estimated_payable_paise) : undefined,
      issueCount,
    });
  });

  return buildPdfHttpResponse(encoding, pdfBytes, `claimsaathi-packet-${claimId}.pdf`);
});

claimsRoutes.post("/claims/:claimId/qa", async (c) => {
  const user = c.get("user");
  const claimId = c.req.param("claimId");
  const { question } = z.object({ question: z.string().min(3).max(500) }).parse(await c.req.json());

  const payload = await withDb(c.env, c.executionCtx, async (db) => {
    const claim = await assertClaimAccess(db, claimId, user.userId, user.role);
    const [audit, docs, checklist] = await Promise.all([
      queryOne<Record<string, unknown>>(
        db,
        `SELECT * FROM claim_audits WHERE claim_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [claim.id]
      ),
      queryAll<DbDocument>(
        db,
        `SELECT * FROM claim_documents WHERE claim_id = $1 ORDER BY created_at ASC`,
        [claim.id]
      ),
      queryOne<{ required_docs_json: unknown }>(
        db,
        `SELECT required_docs_json FROM insurer_checklists WHERE insurer_code = $1 AND claim_type = $2`,
        [claim.insurer_code, claim.claim_type]
      ),
    ]);

    const docIds = docs.map((d) => d.id);
    const checks =
      docIds.length > 0
        ? await queryAll<Record<string, unknown>>(
            db,
            `SELECT claim_document_id, check_key, status FROM document_checks WHERE claim_document_id = ANY($1::uuid[])`,
            [docIds]
          )
        : [];

    const checksForDoc = (id: string) =>
      checks
        .filter((ck) => String(ck.claim_document_id) === id)
        .map((ck) => ({
          checkKey: String(ck.check_key),
          status: ck.status as "found" | "uncertain" | "missing" | "not_checked" | "not_applicable",
        }));

    const docSummaries = docs
      .map((d) => {
        const ext = (d.extracted_json ?? {}) as {
          hospitalName?: string | null;
          aiMissingItems?: string[];
          rejectionReason?: string;
        };
        const sigCheck = checksForDoc(d.id).find((ck) => ck.checkKey === "signature");
        const missingList =
          Array.isArray(ext.aiMissingItems) && ext.aiMissingItems.length > 0
            ? `, missing=[${ext.aiMissingItems.join("; ")}]`
            : "";
        const hospPart = ext.hospitalName ? `, hospital="${ext.hospitalName}"` : "";
        const rejectPart = ext.rejectionReason ? `, reason="${ext.rejectionReason}"` : "";
        return `${d.doc_type}(ocr=${d.ocr_status}, sig=${sigCheck?.status ?? "unknown"}${hospPart}${missingList}${
          d.error_code ? `, err=${d.error_code}` : ""
        }${rejectPart})`;
      })
      .join("; ");

    const waitingAlerts = Array.isArray(audit?.waiting_period_alerts_json)
      ? (audit.waiting_period_alerts_json as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    const readiness = await getClaimReadinessEvaluation(db, claim.id, waitingAlerts).catch(() => null);
    const requiredDocs = (checklist?.required_docs_json as ChecklistDocRule[] | undefined) ?? [];
    const live = computeLiveClaimChecklist(
      requiredDocs,
      docs.map((d) => ({
        id: d.id,
        docType: d.doc_type,
        ocrStatus: d.ocr_status,
        needsReview: d.needs_review,
        userConfirmed: d.user_confirmed,
        extractedJson: d.extracted_json,
        checks: checksForDoc(d.id),
      }))
    );

    const summaryContext = `Claim ${claim.id} (${claim.insurer_code} ${claim.claim_type}), status=${claim.status}, readinessTier=${
      readiness?.tier ?? live.readinessTier
    }, checklistCompletenessPct=${live.readinessPct}%, hospital=${claim.hospital_name ?? "unknown"}, diagnosis=${
      claim.diagnosis ?? "unknown"
    }, documents=[${docSummaries || "none"}], summary=${String(audit?.grievance_summary ?? "none")}`;

    let geminiReply: { output: string; maskedCount: number } | null = null;
    try {
      geminiReply = await callGeminiWithMaskedText(c.env, summaryContext, question);
    } catch (err) {
      logStructured("warn", "qa_gemini_fallback", {
        claimId: claim.id,
        err: err instanceof Error ? err.message : String(err),
      });
    }

    if (!geminiReply || !geminiReply.output.trim()) {
      const missingRequiredLabels = live.items.filter((i) => i.required && i.status === "MISSING").map((i) => i.label);
      const actionRequiredLabels = live.items.filter((i) => i.status === "ACTION_REQUIRED").map((i) => i.label);
      const aiMissingItems = Array.from(
        new Set(
          docs.flatMap((d) => {
            const ext = (d.extracted_json ?? {}) as { aiMissingItems?: string[] };
            return Array.isArray(ext.aiMissingItems) ? ext.aiMissingItems : [];
          })
        )
      );
      const hasPlaceholderWarning = docs.some((d) => checksForDoc(d.id).some((ck) => ck.checkKey === "placeholders"));

      return {
        answer: buildDeterministicClaimQaAnswer({
          question,
          insurerCode: claim.insurer_code,
          claimType: claim.claim_type,
          readinessTier: readiness?.tier ?? live.readinessTier,
          readinessPct: live.readinessPct,
          missingRequiredLabels,
          actionRequiredLabels,
          aiMissingItems,
          nonPayableCutPaise: Number(audit?.non_payable_deduction_paise ?? 0),
          roomAndCopayCutPaise: Number(audit?.room_rent_deduction_paise ?? 0) + Number(audit?.copay_deduction_paise ?? 0),
          estimatedPayablePaise: Number(audit?.estimated_payable_paise ?? 0),
          hasPlaceholderWarning,
          grievanceSummary: (audit?.grievance_summary as string | null) ?? null,
        }),
        maskedPiiCount: 0,
        mode: "deterministic-fallback",
      };
    }

    return {
      answer: geminiReply.output,
      maskedPiiCount: geminiReply.maskedCount,
      mode: "gemini-pii-masked",
    };
  });

  return c.json(payload);
});

claimsRoutes.post("/claims/:claimId/outcome", async (c) => {
  const user = c.get("user");
  const claimId = c.req.param("claimId");
  const body = z
    .object({
      outcome: z.enum(["APPROVED", "QUERIED", "REJECTED", "PARTIAL"]),
      reasonCode: z.string().trim().min(1).max(120).optional().nullable(),
      submittedAt: z.coerce.date().optional(),
    })
    .parse(await c.req.json());

  const outcome = await withDb(c.env, c.executionCtx, async (db) => {
    if (!z.string().uuid().safeParse(claimId).success) throw new HttpError(404, "Claim not found");
    const claim = await queryOne<DbClaim>(db, `SELECT * FROM claims WHERE id = $1`, [claimId]);
    if (!claim) throw new HttpError(404, "Claim not found");
    if (claim.user_id !== user.userId) {
      throw new HttpError(403, "Forbidden: only the claim owner can record an outcome");
    }

    const latestAudit = await queryOne<Record<string, unknown>>(
      db,
      `SELECT waiting_period_alerts_json FROM claim_audits WHERE claim_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [claim.id]
    );
    const waitingAlerts = Array.isArray(latestAudit?.waiting_period_alerts_json)
      ? (latestAudit.waiting_period_alerts_json as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    const readiness = await getClaimReadinessEvaluation(db, claim.id, waitingAlerts);

    const row = await queryOne<Record<string, unknown>>(
      db,
      `INSERT INTO claim_outcomes (
         id, claim_id, outcome, reason_code, readiness_tier, factor_keys_json, readiness_snapshot, submitted_at, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,NOW())
       RETURNING *`,
      [
        crypto.randomUUID(),
        claim.id,
        body.outcome,
        body.reasonCode ?? null,
        readiness?.tier ?? "NOT_READY",
        JSON.stringify(readiness?.factors.map((f) => f.factor) ?? []),
        JSON.stringify({
          tier: readiness?.tier ?? "NOT_READY",
          readinessScore: readiness?.readinessScore ?? 0,
          factors: readiness?.factors ?? [],
          policyRiskAlerts: readiness?.policyRiskAlerts ?? [],
        }),
        (body.submittedAt ?? new Date()).toISOString(),
      ]
    );

    return mapClaimOutcome(row!);
  });

  return c.json({ outcome }, 201);
});
