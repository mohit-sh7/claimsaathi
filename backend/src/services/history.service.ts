import path from "path";
import { Alert, Claim, ClaimAudit, ClaimDocument } from "@prisma/client";
import { maskPii } from "./piiMasker.service";

export interface SanitizedScanHistoryLog {
  id: string;
  timestamp: string;
  event: string;
  severity: string;
  detail: string;
  read: boolean;
}

export interface SanitizedScanHistoryEntry {
  claimId: string;
  insurerCode: string;
  claimType: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  documents: Array<{
    docId: string;
    docType: string;
    fileExt: string;
    ocrStatus: string;
    version: number;
    needsReview: boolean;
    errorCode: string | null;
    updatedAt: string;
  }>;
  auditSummary: {
    totalBilledPaise: number;
    estimatedPayablePaise: number;
    nonPayableDeductionPaise: number;
    roomRentDeductionPaise: number;
    copayDeductionPaise: number;
    createdAt: string;
  } | null;
  logs: SanitizedScanHistoryLog[];
}

export type ClaimWithHistoryRelations = Claim & {
  documents: Array<
    Pick<
      ClaimDocument,
      "id" | "docType" | "originalFilename" | "ocrStatus" | "version" | "needsReview" | "errorCode" | "createdAt" | "updatedAt"
    >
  >;
  audits: Array<
    Pick<
      ClaimAudit,
      | "id"
      | "totalBilledPaise"
      | "estimatedPayablePaise"
      | "nonPayableDeductionPaise"
      | "roomRentDeductionPaise"
      | "copayDeductionPaise"
      | "createdAt"
    >
  >;
  alerts: Array<
    Pick<Alert, "id" | "alertKey" | "severity" | "title" | "message" | "readAt" | "createdAt">
  >;
};

export function sanitizeLogText(raw: string): string {
  const preMasked = raw
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[EMAIL_REDACTED]")
    .replace(/(?<![0-9])(?:\+?91[\s_-]?)?[6-9][0-9]{9}(?![0-9])/g, "[PHONE_REDACTED]");
  return maskPii(preMasked).maskedText;
}

/**
 * Builds anonymized scan/audit history derived from operational scan & alert logs
 * without exposing personal user info (no name, email, phone, policy, diagnosis, or patient filename).
 */
export function buildSanitizedClaimHistory(
  claims: ClaimWithHistoryRelations[]
): SanitizedScanHistoryEntry[] {
  return claims.map((claim) => {
    const latestAudit = claim.audits[0] ?? null;

    const docLogs: SanitizedScanHistoryLog[] = claim.documents.map((doc) => ({
      id: `doc-${doc.id}-v${doc.version}`,
      timestamp: doc.updatedAt.toISOString(),
      event: `ocr_${doc.ocrStatus.toLowerCase()}`,
      severity:
        doc.ocrStatus === "FAILED" || doc.ocrStatus === "REUPLOAD_REQUIRED"
          ? "ACTION_REQUIRED"
          : doc.needsReview
          ? "WARNING"
          : "INFO",
      detail: `${doc.docType.replace(/_/g, " ")} (v${doc.version}) -> ${doc.ocrStatus}${doc.errorCode ? ` [${doc.errorCode}]` : ""}`,
      read: true,
    }));

    const alertLogs: SanitizedScanHistoryLog[] = claim.alerts.map((alert) => ({
      id: alert.id,
      timestamp: alert.createdAt.toISOString(),
      event: alert.alertKey,
      severity: alert.severity,
      detail: sanitizeLogText(`${alert.title}: ${alert.message}`).replace(
        /[A-Za-z0-9_[\]-]+\.(pdf|png|jpe?g|webp)\b/gi,
        (_m, ext: string) => `document.${ext.toLowerCase()}`
      ),
      read: Boolean(alert.readAt),
    }));

    const logs = [...alertLogs, ...docLogs].sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );

    return {
      claimId: claim.id,
      insurerCode: claim.insurerCode,
      claimType: claim.claimType,
      status: claim.status,
      createdAt: claim.createdAt.toISOString(),
      updatedAt: claim.updatedAt.toISOString(),
      documents: claim.documents.map((doc) => ({
        docId: doc.id,
        docType: doc.docType,
        fileExt: path.extname(doc.originalFilename || "").replace(".", "").toLowerCase() || "doc",
        ocrStatus: doc.ocrStatus,
        version: doc.version,
        needsReview: doc.needsReview,
        errorCode: doc.errorCode,
        updatedAt: doc.updatedAt.toISOString(),
      })),
      auditSummary: latestAudit
        ? {
            totalBilledPaise: Number(latestAudit.totalBilledPaise),
            estimatedPayablePaise: Number(latestAudit.estimatedPayablePaise),
            nonPayableDeductionPaise: Number(latestAudit.nonPayableDeductionPaise),
            roomRentDeductionPaise: Number(latestAudit.roomRentDeductionPaise),
            copayDeductionPaise: Number(latestAudit.copayDeductionPaise),
            createdAt: latestAudit.createdAt.toISOString(),
          }
        : null,
      logs,
    };
  });
}
