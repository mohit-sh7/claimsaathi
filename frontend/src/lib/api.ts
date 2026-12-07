export const API_BASE_URL: string =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL?.replace(/\/$/, '') || '';

export const REMEMBERED_USER_STORAGE_KEY = 'claimsaathi_remembered_user_v1';
export const SESSION_AUTH_STORAGE_KEY = 'claimsaathi_session_auth_v1';

export type InsurerCode =
  | 'STAR_HEALTH'
  | 'HDFC_ERGO'
  | 'ICICI_LOMBARD'
  | 'NIVA_BUPA'
  | 'NEW_INDIA';

export type ClaimTypeCode = 'REIMBURSEMENT' | 'CASHLESS';

export type ReadinessTier = 'READY' | 'FIX_FIRST' | 'NOT_READY';
/** @deprecated Use ReadinessTier */
export type AcceptanceBand = ReadinessTier;
export type ClaimOutcomeType = 'APPROVED' | 'QUERIED' | 'REJECTED' | 'PARTIAL';

export interface PayoutEstimateDto {
  totalHospitalBillRupees: number;
  netApprovedPayoutRupees: number;
  roomRentExcessRupees: number;
  roomRentDeductionRupees: number;
  consumablesDeductionRupees: number;
  copayDeductionRupees: number;
  deductibleDeductionRupees: number;
  sumInsuredCapDeductionRupees: number;
  totalOutOfPocketRupees: number;
  coveragePercent: number;
  // Backwards-compatible fields
  expectedNetBankCreditRupees?: number;
  roomRentProportionateDeductionRupees?: number;
  nonPayableConsumablesRupees?: number;
  copayShareRupees?: number;
  deductibleRupees?: number;
  proportionateCutRatio?: number;
}

export interface StoredUserProfile {
  id?: string;
  name: string;
  email: string;
  phone?: string;
  insurer?: string;
  policyNo?: string;
  isVerified?: boolean;
}

export interface StoredAuthSession {
  token: string;
  user: StoredUserProfile;
}

export interface HighlightBoxDto {
  id?: string;
  checkKey?: string;
  label?: string;
  title?: string;
  status?: 'pass' | 'warning' | 'error' | 'info' | string;
  severity?: 'pass' | 'warning' | 'error' | 'info' | string;
  colorHex?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  page?: number;
  reason?: string;
  detail?: string;
  isDetection?: boolean;
}

export interface DocumentCheckItemDto {
  id?: string;
  key?: string;
  checkKey?: string;
  code?: string;
  title?: string;
  label?: string;
  status?: string;
  severity?: string;
  reason?: string;
  detail?: string;
  page?: number;
  expectedRegion?: {
    x: number;
    y: number;
    w: number;
    h: number;
    page?: number;
    isDetection?: boolean;
  };
}

export interface ReadinessFactorDto {
  factor: string;
  severity: 'blocker' | 'warning';
  reason: string;
  howToFix: string;
}

/** @deprecated Use ReadinessFactorDto */
export type AcceptanceFactorDto = ReadinessFactorDto;

export interface PolicyRiskAlertDto {
  alert: string;
  severity: 'warning' | 'info';
  reason: string;
  howToFix: string;
}

export interface ExtractedLineItemDto {
  page?: number;
  rowText?: string;
  description?: string;
  amountPaise?: number | null;
  ratePaise?: number | null;
  qty?: number | null;
}

export interface ClaimDocumentDto {
  id: string;
  fileName?: string;
  originalName?: string;
  originalFilename?: string;
  docType?: string;
  mimeType?: string;
  ocrStatus: 'PENDING' | 'PROCESSING' | 'DONE' | 'COMPLETED' | 'FAILED' | 'REUPLOAD_REQUIRED' | string;
  errorCode?: string | null;
  errorMessage?: string | null;
  extractedJson?: {
    hospitalName?: string;
    diagnosis?: string;
    aiNotes?: string;
    rejectionReason?: string;
    aiMissingItems?: string[];
    printedTotalPaise?: number | null;
    computedItemsSumPaise?: number | null;
    lineItems?: ExtractedLineItemDto[];
    [key: string]: unknown;
  } | null;
}

export interface NonPayableItemDto {
  name?: string;
  item?: string;
  description?: string;
  category?: string;
  matchedRule?: string;
  listNumber?: number;
  amountPaise?: number;
  amountRupees?: number;
  reason?: string;
}

export interface LegibilityAlertDto {
  message?: string;
  reason?: string;
  reasons?: string[];
  status?: string;
  docType?: string;
  page?: number;
  severity?: string;
}

export interface ClaimAuditSummaryDto {
  totalBilledPaise?: number;
  nonPayableDeductionPaise?: number;
  roomRentDeductionPaise?: number;
  copayDeductionPaise?: number;
  estimatedPayablePaise?: number;
  nonPayableItemsJson?: NonPayableItemDto[];
  legibilityAlertsJson?: Array<LegibilityAlertDto | string>;
  missingChecklistJson?: Array<{ label?: string; reason?: string; docType?: string }>;
  readinessTier?: ReadinessTier;
  /** @deprecated Transitional readiness indicator; not an approval probability. */
  readinessScore?: number;
  readinessFactors?: ReadinessFactorDto[];
  policyRiskAlerts?: PolicyRiskAlertDto[];
}

export interface ClaimChecklistItemDto {
  id?: string;
  code?: string;
  title?: string;
  label?: string;
  required?: boolean;
  subtitle?: string;
  description?: string;
  docType?: string;
  status: 'PASSED' | 'ACTION_REQUIRED' | 'PROCESSING' | 'MISSING' | string;
  missingKeywords?: string[];
  aiMissingItems?: string[];
  aiNotes?: string | null;
  hospitalName?: string | null;
  irdaiTip?: string;
}

export interface ClaimChecklistResponseDto {
  readinessPct?: number;
  readinessTier?: ReadinessTier;
  /** @deprecated Transitional readiness indicator; not an approval probability. */
  readinessScore?: number;
  readinessFactors?: ReadinessFactorDto[];
  policyRiskAlerts?: PolicyRiskAlertDto[];
  hospitalName?: string;
  missingKeywords?: string[];
  aiMissingItems?: string[];
  items?: ClaimChecklistItemDto[];
  checklist?: ClaimChecklistItemDto[];
}

export interface NotificationItemDto {
  id: string;
  claimId?: string;
  claimDocumentId?: string | null;
  alertKey?: string;
  severity?: string;
  title?: string;
  message: string;
  type?: string;
  read?: boolean;
  isRead?: boolean;
  readAt?: string | null;
  createdAt?: string;
}

export interface SanitizedScanHistoryLogDto {
  id: string;
  timestamp: string;
  event: string;
  severity: string;
  detail: string;
  read: boolean;
}

export interface SanitizedScanHistoryEntryDto {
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
  logs: SanitizedScanHistoryLogDto[];
}

let inMemoryToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function registerUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function getAuthToken(): string | null {
  if (inMemoryToken) return inMemoryToken;

  try {
    const sessRaw = window.sessionStorage.getItem(SESSION_AUTH_STORAGE_KEY);
    if (sessRaw) {
      const parsed = JSON.parse(sessRaw) as StoredAuthSession;
      if (parsed?.token) {
        inMemoryToken = parsed.token;
        return parsed.token;
      }
    }
  } catch {
    // Ignore storage read errors
  }

  try {
    const localRaw = window.localStorage.getItem(REMEMBERED_USER_STORAGE_KEY);
    if (localRaw) {
      const parsed = JSON.parse(localRaw) as StoredAuthSession | StoredUserProfile;
      if ('token' in parsed && parsed.token) {
        inMemoryToken = parsed.token;
        return parsed.token;
      }
    }
  } catch {
    // Ignore storage read errors
  }

  return null;
}

export function getStoredSession(): StoredAuthSession | null {
  try {
    const sessRaw = window.sessionStorage.getItem(SESSION_AUTH_STORAGE_KEY);
    if (sessRaw) {
      const parsed = JSON.parse(sessRaw) as StoredAuthSession;
      if (parsed?.token && parsed?.user) {
        inMemoryToken = parsed.token;
        return parsed;
      }
    }
  } catch {
    // Ignore storage errors
  }

  try {
    const localRaw = window.localStorage.getItem(REMEMBERED_USER_STORAGE_KEY);
    if (localRaw) {
      const parsed = JSON.parse(localRaw) as StoredAuthSession | StoredUserProfile;
      if ('token' in parsed && parsed.token && parsed.user) {
        inMemoryToken = parsed.token;
        return parsed;
      }
    }
  } catch {
    // Ignore storage errors
  }

  return null;
}

export function saveAuthSession(token: string, user: StoredUserProfile, rememberMe = false): void {
  inMemoryToken = token;
  const session: StoredAuthSession = { token, user };

  try {
    window.sessionStorage.setItem(SESSION_AUTH_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage errors
  }

  try {
    if (rememberMe) {
      window.localStorage.setItem(REMEMBERED_USER_STORAGE_KEY, JSON.stringify(session));
    } else {
      window.localStorage.removeItem(REMEMBERED_USER_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearAuthSession(): void {
  inMemoryToken = null;
  try {
    window.sessionStorage.removeItem(SESSION_AUTH_STORAGE_KEY);
    window.localStorage.removeItem(REMEMBERED_USER_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export class ApiError extends Error {
  status: number;
  code?: string;
  payload?: unknown;

  constructor(message: string, status: number, code?: string, payload?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

function buildUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

export async function apiFetch(
  path: string,
  init: RequestInit = {},
  options: { skipUnauthorizedCallback?: boolean } = {}
): Promise<Response> {
  const token = getAuthToken();
  const headers = new Headers(init.headers);

  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(buildUrl(path), {
    ...init,
    headers,
  });

  if (response.status === 401 && !options.skipUnauthorizedCallback) {
    clearAuthSession();
    unauthorizedHandler?.();
  }

  return response;
}

export async function apiJson<T>(
  path: string,
  init: RequestInit = {},
  options: { skipUnauthorizedCallback?: boolean } = {}
): Promise<T> {
  const res = await apiFetch(path, init, options);
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const message =
      (parsed && typeof parsed.message === 'string' && parsed.message) ||
      (parsed && typeof parsed.error === 'string' && parsed.error) ||
      `Request failed (${res.status})`;
    const code = parsed && typeof parsed.errorCode === 'string' ? parsed.errorCode : undefined;
    throw new ApiError(message, res.status, code, parsed);
  }

  return (parsed ?? ({} as unknown)) as T;
}

export async function apiBlob(path: string, init: RequestInit = {}): Promise<Blob> {
  const res = await apiFetch(path, init);
  if (!res.ok) {
    let message = `Download failed (${res.status})`;
    try {
      const data = (await res.json()) as { message?: string; error?: string };
      message = data.message || data.error || message;
    } catch {
      // ignore non-json error
    }
    throw new ApiError(message, res.status);
  }
  return res.blob();
}

export function mapInsurerNameToCode(name?: string): InsurerCode {
  const normalized = (name || '').toLowerCase();
  if (normalized.includes('hdfc')) return 'HDFC_ERGO';
  if (normalized.includes('icici')) return 'ICICI_LOMBARD';
  if (normalized.includes('niva') || normalized.includes('max bupa')) return 'NIVA_BUPA';
  if (normalized.includes('new india')) return 'NEW_INDIA';
  return 'STAR_HEALTH';
}
