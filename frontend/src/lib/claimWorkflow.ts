import {
  ApiError,
  ClaimAuditSummaryDto,
  ClaimChecklistResponseDto,
  ClaimDocumentDto,
  ClaimOutcomeType,
  ClaimTypeCode,
  DocumentCheckItemDto,
  HighlightBoxDto,
  InsurerCode,
  SanitizedScanHistoryEntryDto,
  apiBlob,
  apiFetch,
  apiJson,
  getAuthToken,
} from './api';
import { HighlightZone, mapHighlightBoxesToZones } from '../components/DocumentScanCanvas';
import {
  GeneratedPdfAsset,
  base64ToPdfBlob,
  triggerBlobDownload,
} from '../utils/downloadReport';

export interface UploadClaimDocParams {
  existingClaimId?: string | null;
  existingDocId?: string | null;
  isReupload?: boolean;
  insurerCode: InsurerCode;
  claimType: ClaimTypeCode;
  hospitalName?: string;
  file: File;
  docType?: string;
}

export interface UploadClaimDocResult {
  claimId: string;
  docId: string;
  document: ClaimDocumentDto;
  jobId?: string;
  status?: string;
}

export interface DocumentChecksResponseDto {
  highlightBoxes?: HighlightBoxDto[];
  checks?: DocumentCheckItemDto[];
  items?: DocumentCheckItemDto[];
}

export interface CompletedClaimData {
  zones: HighlightZone[];
  checks: DocumentCheckItemDto[];
  audit: ClaimAuditSummaryDto | null;
}

export interface ClaimQaResponse {
  answer: string;
  maskedPiiCount?: number;
  mode?: string;
}

export const INSURER_OPTIONS: Array<{ code: InsurerCode; label: string }> = [
  { code: 'STAR_HEALTH', label: 'Star Health' },
  { code: 'HDFC_ERGO', label: 'HDFC ERGO' },
  { code: 'ICICI_LOMBARD', label: 'ICICI Lombard' },
  { code: 'NIVA_BUPA', label: 'Niva Bupa' },
  { code: 'NEW_INDIA', label: 'New India Assurance' },
];

export async function createOrUploadClaimDocument(
  params: UploadClaimDocParams
): Promise<UploadClaimDocResult> {
  if (!getAuthToken()) {
    throw new ApiError('Please sign in to upload and audit medical documents.', 401, 'AUTH_REQUIRED');
  }

  let claimId = params.existingClaimId || '';

  if (!claimId) {
    const claimRes = await apiJson<{ id?: string; claim?: { id?: string } }>('/api/claims', {
      method: 'POST',
      body: JSON.stringify({
        insurerCode: params.insurerCode,
        claimType: params.claimType,
        ...(params.hospitalName ? { hospitalName: params.hospitalName } : {}),
      }),
    });
    claimId = claimRes.claim?.id || claimRes.id || '';
    if (!claimId) {
      throw new ApiError('Claim could not be created by the backend.', 500);
    }
  }

  const formData = new FormData();
  formData.append('file', params.file);
  if (params.docType) {
    formData.append('docType', params.docType);
  }

  const uploadEndpoint =
    params.isReupload && params.existingDocId
      ? `/api/claims/${encodeURIComponent(claimId)}/documents/${encodeURIComponent(params.existingDocId)}/reupload`
      : `/api/claims/${encodeURIComponent(claimId)}/documents`;

  const uploadRes = await apiFetch(uploadEndpoint, {
    method: 'POST',
    body: formData,
  });

  const text = await uploadRes.text();
  let parsed: {
    document?: ClaimDocumentDto;
    id?: string;
    jobId?: string;
    status?: string;
    message?: string;
    error?: string;
    errorCode?: string;
  } | null = null;

  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!uploadRes.ok) {
    throw new ApiError(
      parsed?.message || parsed?.error || `Document upload failed (${uploadRes.status})`,
      uploadRes.status,
      parsed?.errorCode,
      parsed
    );
  }

  const document: ClaimDocumentDto = parsed?.document || {
    id: parsed?.id || params.existingDocId || 'doc-1',
    fileName: params.file.name,
    ocrStatus: parsed?.status || 'PENDING',
  };

  return {
    claimId,
    docId: document.id,
    document,
    jobId: parsed?.jobId,
    status: parsed?.status,
  };
}

export async function pollClaimAndChecklist(
  claimId: string,
  docId: string
): Promise<{
  document: ClaimDocumentDto | null;
  checklist: ClaimChecklistResponseDto | null;
}> {
  const [claimRes, checklistRes] = await Promise.all([
    apiJson<{
      claim?: { documents?: ClaimDocumentDto[] };
      documents?: ClaimDocumentDto[];
    }>(`/api/claims/${encodeURIComponent(claimId)}`),
    apiJson<ClaimChecklistResponseDto>(
      `/api/claims/${encodeURIComponent(claimId)}/checklist`
    ).catch(() => null),
  ]);

  const docs = claimRes.claim?.documents || claimRes.documents || [];
  const targetDoc = docs.find((d) => d.id === docId) || docs[docs.length - 1] || null;

  return {
    document: targetDoc,
    checklist: checklistRes,
  };
}

export async function fetchCompletedClaimBundle(
  claimId: string,
  docId: string
): Promise<CompletedClaimData> {
  const [checksRes, auditRes] = await Promise.all([
    apiJson<DocumentChecksResponseDto>(
      `/api/claims/${encodeURIComponent(claimId)}/documents/${encodeURIComponent(docId)}/checks`
    ).catch((): DocumentChecksResponseDto => ({ highlightBoxes: [], checks: [], items: [] })),
    apiJson<ClaimAuditSummaryDto & { audit?: ClaimAuditSummaryDto }>(
      `/api/claims/${encodeURIComponent(claimId)}/audit`
    ).catch(() => null),
  ]);

  const boxes = checksRes.highlightBoxes || [];
  const checks = checksRes.checks || checksRes.items || [];
  const normalizedAudit = auditRes ? auditRes.audit || auditRes : null;

  return {
    zones: mapHighlightBoxesToZones(boxes),
    checks,
    audit: normalizedAudit,
  };
}

export async function confirmDocumentDetails(claimId: string, docId: string): Promise<void> {
  await apiJson(
    `/api/claims/${encodeURIComponent(claimId)}/documents/${encodeURIComponent(docId)}/confirm`,
    { method: 'POST', body: JSON.stringify({}) }
  );
}

async function fetchAndSavePdf(
  apiPath: string,
  defaultFilename: string
): Promise<GeneratedPdfAsset> {
  const separator = apiPath.includes('?') ? '&' : '?';
  let blob: Blob;
  let filename = defaultFilename;

  try {
    const res = await apiJson<{
      filename?: string;
      base64?: string;
    }>(`${apiPath}${separator}encoding=base64`);
    if (res?.base64) {
      blob = base64ToPdfBlob(res.base64);
      filename = res.filename || defaultFilename;
    } else {
      blob = await apiBlob(apiPath);
    }
  } catch (err) {
    if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
      throw err;
    }
    blob = await apiBlob(apiPath);
  }

  triggerBlobDownload(blob, filename);
  return { blob, filename };
}

export async function downloadClaimReportPdf(claimId: string): Promise<GeneratedPdfAsset> {
  return fetchAndSavePdf(
    `/api/claims/${encodeURIComponent(claimId)}/report`,
    `ClaimSaathi-Audit-Report-${claimId}.pdf`
  );
}

export async function downloadClaimPacketPdf(claimId: string): Promise<GeneratedPdfAsset> {
  return fetchAndSavePdf(
    `/api/claims/${encodeURIComponent(claimId)}/packet`,
    `ClaimSaathi-Claim-Packet-${claimId}.pdf`
  );
}

export async function askClaimSaathiAi(
  claimId: string,
  question: string
): Promise<ClaimQaResponse> {
  return apiJson<ClaimQaResponse>(`/api/claims/${encodeURIComponent(claimId)}/qa`, {
    method: 'POST',
    body: JSON.stringify({ question }),
  });
}

export async function recordClaimOutcome(
  claimId: string,
  payload: {
    outcome: ClaimOutcomeType;
    reasonCode?: string | null;
    submittedAt?: string;
  }
): Promise<{ outcome: Record<string, unknown> }> {
  return apiJson<{ outcome: Record<string, unknown> }>(
    `/api/claims/${encodeURIComponent(claimId)}/outcome`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function fetchClaimScanHistory(): Promise<SanitizedScanHistoryEntryDto[]> {
  if (!getAuthToken()) return [];
  const res = await apiJson<{ history?: SanitizedScanHistoryEntryDto[] }>(
    '/api/claims/history',
    {},
    { skipUnauthorizedCallback: true }
  );
  return Array.isArray(res.history) ? res.history : [];
}

export async function fetchDocumentPreviewAsFile(
  claimId: string,
  docId: string,
  fallbackName: string
): Promise<File | null> {
  if (!getAuthToken()) return null;
  try {
    const signed = await apiJson<{ url?: string; previewUrl?: string; mimeType?: string }>(
      `/api/claims/${encodeURIComponent(claimId)}/documents/${encodeURIComponent(docId)}/preview-url`,
      {},
      { skipUnauthorizedCallback: true }
    );
    const targetUrl = signed.url || signed.previewUrl;
    if (!targetUrl) return null;
    const blob = await apiBlob(targetUrl);
    const mime = signed.mimeType || blob.type || 'application/pdf';
    return new File([blob], fallbackName, { type: mime });
  } catch {
    return null;
  }
}

export function formatPaiseToInr(paise?: number): string {
  const rupees = Math.round((paise || 0) / 100);
  return `₹${rupees.toLocaleString('en-IN')}`;
}

const METADATA_ROW_PATTERN =
  /\b(phone|mobile|tel|contact|policy\s*no|sl\.?\s*no|certificate|company\s*\/\s*tpa|tpa\s*id|registration|ifsc|account\s*no|pin\b|city\s*\/\s*state|sum\s*insured|to\s*be\s*filled|form\s*\d+\s*of\s*\d+|section\s*[a-z]|date\b|dob\b|age\b)\b/i;

const TOTAL_SUMMARY_ROW_PATTERN = /^\s*(total|grand\s*total|total\s*claimed|bill\s*total|net\s*total)\b/i;

/**
 * Guards against backend OCR summing phone numbers, PIN codes, or Sum Insured
 * fields into totalBilledPaise when processing complex or multi-patient forms.
 */
export function getSanitizedAuditNumbers(
  audit: ClaimAuditSummaryDto | null,
  doc: ClaimDocumentDto | null
): {
  totalBilledPaise: number;
  estimatedPayablePaise: number;
  nonPayableDeductionPaise: number;
  roomRentDeductionPaise: number;
  copayDeductionPaise: number;
  wasFilteredFromOcrNoise: boolean;
} {
  const rawTotal = audit?.totalBilledPaise || 0;
  const nonPayable = audit?.nonPayableDeductionPaise || 0;
  const roomCut = audit?.roomRentDeductionPaise || 0;
  const copayCut = audit?.copayDeductionPaise || 0;
  const rawPayable = audit?.estimatedPayablePaise || 0;

  const lineItems = doc?.extractedJson?.lineItems;
  const printedTotal = doc?.extractedJson?.printedTotalPaise;

  // Check if backend OCR accidentally included >=1Cr single line items (like 10-digit phone numbers)
  const hasAbsurdLineItem = Array.isArray(lineItems)
    ? lineItems.some((li) => (li.amountPaise || 0) >= 1_00_00_000_00)
    : false;

  const looksPolluted = rawTotal >= 5_00_00_000_00 || hasAbsurdLineItem;

  if (looksPolluted) {
    if (typeof printedTotal === 'number' && printedTotal > 0 && printedTotal < 5_00_00_000_00) {
      const payable = Math.max(0, printedTotal - nonPayable - roomCut - copayCut);
      return {
        totalBilledPaise: printedTotal,
        estimatedPayablePaise: payable,
        nonPayableDeductionPaise: nonPayable,
        roomRentDeductionPaise: roomCut,
        copayDeductionPaise: copayCut,
        wasFilteredFromOcrNoise: true,
      };
    }

    if (Array.isArray(lineItems) && lineItems.length > 0) {
      // Filter out Phone, PIN, Policy IDs, Sum Insured, and >= ₹50L outliers
      const cleanItems = lineItems.filter((li) => {
        const amt = li.amountPaise || 0;
        if (amt <= 0 || amt >= 50_00_000_00) return false;
        const text = `${li.rowText || ''} ${li.description || ''}`;
        if (METADATA_ROW_PATTERN.test(text)) return false;
        return true;
      });

      // Avoid double counting if TOTAL summary rows exist alongside itemized rows on the same page
      const itemizedOnly = cleanItems.filter(
        (li) => !TOTAL_SUMMARY_ROW_PATTERN.test(li.description || li.rowText || '')
      );
      const chosenRows = itemizedOnly.length > 0 ? itemizedOnly : cleanItems;
      const cleanSum = chosenRows.reduce((acc, li) => acc + (li.amountPaise || 0), 0);

      if (cleanSum > 0) {
        const payable = Math.max(0, cleanSum - nonPayable - roomCut - copayCut);
        return {
          totalBilledPaise: cleanSum,
          estimatedPayablePaise: payable,
          nonPayableDeductionPaise: nonPayable,
          roomRentDeductionPaise: roomCut,
          copayDeductionPaise: copayCut,
          wasFilteredFromOcrNoise: true,
        };
      }
    }
  }

  return {
    totalBilledPaise: rawTotal,
    estimatedPayablePaise: rawPayable,
    nonPayableDeductionPaise: nonPayable,
    roomRentDeductionPaise: roomCut,
    copayDeductionPaise: copayCut,
    wasFilteredFromOcrNoise: false,
  };
}
