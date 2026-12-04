import { useEffect, useRef, useState } from 'react';
import { HighlightZone } from '../components/DocumentScanCanvas';
import {
  ApiError,
  ClaimAuditSummaryDto,
  ClaimChecklistResponseDto,
  ClaimDocumentDto,
  ClaimTypeCode,
  DocumentCheckItemDto,
  InsurerCode,
  getAuthToken,
} from '../lib/api';
import {
  ClaimQaResponse,
  askClaimSaathiAi,
  confirmDocumentDetails,
  createOrUploadClaimDocument,
  downloadClaimPacketPdf,
  downloadClaimReportPdf,
  fetchCompletedClaimBundle,
  pollClaimAndChecklist,
} from '../lib/claimWorkflow';
import { GeneratedPdfAsset } from '../utils/downloadReport';

export interface StartLiveScanParams {
  file: File;
  insurerCode: InsurerCode;
  claimType: ClaimTypeCode;
  docType?: string;
  isReupload?: boolean;
}

export interface UseLiveClaimScanOptions {
  onRequireAuth?: () => void;
  onScanSettled?: (outcome: 'done' | 'rejected' | 'error', claimId: string, docId: string) => void;
}

export function useLiveClaimScan(options?: (() => void) | UseLiveClaimScanOptions) {
  const onRequireAuth = typeof options === 'function' ? options : options?.onRequireAuth;
  const onScanSettled = typeof options === 'function' ? undefined : options?.onScanSettled;
  const [claimId, setClaimId] = useState<string | null>(null);
  const [docId, setDocId] = useState<string | null>(null);
  const [docRecord, setDocRecord] = useState<ClaimDocumentDto | null>(null);

  const [scanPhase, setScanPhase] = useState<'ready' | 'scanning' | 'done'>('ready');
  const [scanProgress, setScanProgress] = useState<number>(0);
  const [ocrStatusMessage, setOcrStatusMessage] = useState<string | null>(null);
  const [rejectionBanner, setRejectionBanner] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  const [liveZones, setLiveZones] = useState<HighlightZone[]>([]);
  const [liveChecks, setLiveChecks] = useState<DocumentCheckItemDto[]>([]);
  const [auditSummary, setAuditSummary] = useState<ClaimAuditSummaryDto | null>(null);
  const [checklist, setChecklist] = useState<ClaimChecklistResponseDto | null>(null);

  const [confirmed, setConfirmed] = useState<boolean>(false);
  const [confirmLoading, setConfirmLoading] = useState<boolean>(false);
  const [reportLoading, setReportLoading] = useState<boolean>(false);
  const [packetLoading, setPacketLoading] = useState<boolean>(false);
  const [lastDownloadedPdf, setLastDownloadedPdf] = useState<GeneratedPdfAsset | null>(null);

  const [qaQuestion, setQaQuestion] = useState<string>('');
  const [qaResponse, setQaResponse] = useState<ClaimQaResponse | null>(null);
  const [qaLoading, setQaLoading] = useState<boolean>(false);
  const [qaError, setQaError] = useState<string | null>(null);

  const pollIntervalRef = useRef<number | null>(null);
  const sampleTimerRef = useRef<number | null>(null);
  const sampleProgressRef = useRef<number | null>(null);
  const activeRunIdRef = useRef<number>(0);

  const clearAllTimers = () => {
    if (pollIntervalRef.current) {
      window.clearTimeout(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
    if (sampleTimerRef.current) {
      window.clearTimeout(sampleTimerRef.current);
      sampleTimerRef.current = null;
    }
    if (sampleProgressRef.current) {
      window.clearInterval(sampleProgressRef.current);
      sampleProgressRef.current = null;
    }
  };

  useEffect(() => {
    return () => clearAllTimers();
  }, []);

  const resetLiveState = (keepClaimContext = false) => {
    clearAllTimers();
    activeRunIdRef.current += 1;
    if (!keepClaimContext) {
      setClaimId(null);
      setDocId(null);
      setChecklist(null);
    }
    setDocRecord(null);
    setScanPhase('ready');
    setScanProgress(0);
    setOcrStatusMessage(null);
    setRejectionBanner(null);
    setScanError(null);
    setLiveZones([]);
    setLiveChecks([]);
    setAuditSummary(null);
    setConfirmed(false);
    setConfirmLoading(false);
    setReportLoading(false);
    setPacketLoading(false);
    setLastDownloadedPdf(null);
    setQaQuestion('');
    setQaResponse(null);
    setQaError(null);
  };

  const pollOnce = async (
    targetClaimId: string,
    targetDocId: string,
    runId: number
  ): Promise<boolean> => {
    try {
      const { document, checklist: nextChecklist } = await pollClaimAndChecklist(
        targetClaimId,
        targetDocId
      );
      if (activeRunIdRef.current !== runId) return true;

      if (nextChecklist) {
        setChecklist(nextChecklist);
      }

      if (!document) return false;
      setDocRecord(document);

      if (document.errorCode === 'OCR_SERVICE_UNAVAILABLE') {
        setOcrStatusMessage('OCR service restarting — waiting in queue...');
      }

      const statusUpper = (document.ocrStatus || '').toUpperCase();

      if (statusUpper === 'PENDING' || statusUpper === 'PROCESSING') {
        setScanProgress((prev) => (prev < 88 ? Math.min(88, prev + 8) : prev));
        if (document.errorCode !== 'OCR_SERVICE_UNAVAILABLE') {
          setOcrStatusMessage(
            statusUpper === 'PENDING'
              ? 'Queued for encrypted OCR inspection...'
              : 'Extracting medical fields & checking IRDAI compliance...'
          );
        }
        return false;
      }

      clearAllTimers();

      if (
        statusUpper === 'REUPLOAD_REQUIRED' &&
        document.errorCode === 'NON_MEDICAL_OR_IRRELEVANT_DOCUMENT'
      ) {
        const reason =
          document.extractedJson?.rejectionReason ||
          'Not a medical/insurance document. Please re-upload a valid hospital bill, prescription, or discharge summary.';
        setRejectionBanner(reason);
        setOcrStatusMessage(null);
        setScanProgress(0);
        setScanPhase('ready');
        onScanSettled?.('rejected', targetClaimId, targetDocId);
        return true;
      }

      if (statusUpper === 'FAILED' || statusUpper === 'REUPLOAD_REQUIRED') {
        setRejectionBanner(
          document.extractedJson?.rejectionReason ||
            document.errorMessage ||
            'Could not read document clearly. Please re-upload a sharper scan or PDF.'
        );
        setOcrStatusMessage(null);
        setScanProgress(0);
        setScanPhase('ready');
        onScanSettled?.('error', targetClaimId, targetDocId);
        return true;
      }

      // Finished OCR (DONE / COMPLETED)
      setScanProgress(94);
      setOcrStatusMessage('Loading highlights & payout audit...');
      const bundle = await fetchCompletedClaimBundle(targetClaimId, targetDocId);
      if (activeRunIdRef.current !== runId) return true;

      setLiveZones(bundle.zones);
      setLiveChecks(bundle.checks);
      setAuditSummary(bundle.audit);
      setOcrStatusMessage(null);
      setScanProgress(100);
      setScanPhase('done');
      onScanSettled?.('done', targetClaimId, targetDocId);
      return true;
    } catch (err) {
      if (activeRunIdRef.current !== runId) return true;
      if (err instanceof ApiError && err.status === 401) {
        clearAllTimers();
        setScanPhase('ready');
        setOcrStatusMessage(null);
        onRequireAuth?.();
        return true;
      }
      // Keep polling briefly on transient network hiccup unless aborted
      return false;
    }
  };

  const startLiveUploadAndScan = async (params: StartLiveScanParams): Promise<boolean> => {
    if (!getAuthToken()) {
      setScanError('Sign in to upload & scan your document with the ClaimSaathi backend.');
      onRequireAuth?.();
      return false;
    }

    clearAllTimers();
    const runId = ++activeRunIdRef.current;

    setScanError(null);
    setRejectionBanner(null);
    setConfirmed(false);
    setQaResponse(null);
    setQaError(null);
    setScanPhase('scanning');
    setScanProgress(16);
    setOcrStatusMessage(
      params.isReupload
        ? 'Re-uploading document cleanly...'
        : 'Encrypting & uploading document to your claim...'
    );

    try {
      const uploadRes = await createOrUploadClaimDocument({
        existingClaimId: claimId,
        existingDocId: docId,
        isReupload: Boolean(params.isReupload && claimId && docId),
        insurerCode: params.insurerCode,
        claimType: params.claimType,
        docType: params.docType,
        file: params.file,
      });

      if (activeRunIdRef.current !== runId) return false;

      setClaimId(uploadRes.claimId);
      setDocId(uploadRes.docId);
      setDocRecord(uploadRes.document);
      setScanProgress(32);
      setOcrStatusMessage('Queued for OCR extraction & compliance checks...');

      const scheduleAdaptivePoll = (
        targetClaimId: string,
        targetDocId: string,
        targetRunId: number,
        attempt = 0
      ) => {
        if (activeRunIdRef.current !== targetRunId) return;
        const delayMs = attempt < 4 ? 400 : attempt < 8 ? 800 : 1500;
        pollIntervalRef.current = window.setTimeout(async () => {
          const finished = await pollOnce(targetClaimId, targetDocId, targetRunId);
          if (!finished && activeRunIdRef.current === targetRunId) {
            scheduleAdaptivePoll(targetClaimId, targetDocId, targetRunId, attempt + 1);
          }
        }, delayMs);
      };

      const doneImmediately = await pollOnce(uploadRes.claimId, uploadRes.docId, runId);
      if (!doneImmediately && activeRunIdRef.current === runId) {
        scheduleAdaptivePoll(uploadRes.claimId, uploadRes.docId, runId, 0);
      }
      return true;
    } catch (err) {
      if (activeRunIdRef.current !== runId) return false;
      setScanPhase('ready');
      setScanProgress(0);
      setOcrStatusMessage(null);
      if (err instanceof ApiError && err.status === 401) {
        setScanError('Please sign in to upload and audit your document.');
        onRequireAuth?.();
      } else {
        setScanError(
          err instanceof ApiError
            ? err.message
            : 'Upload failed — check that ClaimSaathi backend is running on localhost:4000.'
        );
      }
      return false;
    }
  };

  const resumeExistingScan = async (
    targetClaimId: string,
    targetDocId: string,
    initialStatusMessage = 'Resuming active scan from backend...'
  ): Promise<void> => {
    if (!getAuthToken()) return;
    clearAllTimers();
    const runId = ++activeRunIdRef.current;

    setClaimId(targetClaimId);
    setDocId(targetDocId);
    setRejectionBanner(null);
    setScanError(null);
    setScanPhase('scanning');
    setScanProgress(38);
    setOcrStatusMessage(initialStatusMessage);

    const scheduleAdaptivePoll = (
      idClaim: string,
      idDoc: string,
      targetRunId: number,
      attempt = 0
    ) => {
      if (activeRunIdRef.current !== targetRunId) return;
      const delayMs = attempt < 4 ? 400 : attempt < 8 ? 800 : 1500;
      pollIntervalRef.current = window.setTimeout(async () => {
        const finished = await pollOnce(idClaim, idDoc, targetRunId);
        if (!finished && activeRunIdRef.current === targetRunId) {
          scheduleAdaptivePoll(idClaim, idDoc, targetRunId, attempt + 1);
        }
      }, delayMs);
    };

    const doneImmediately = await pollOnce(targetClaimId, targetDocId, runId);
    if (!doneImmediately && activeRunIdRef.current === runId) {
      scheduleAdaptivePoll(targetClaimId, targetDocId, runId, 0);
    }
  };

  const runSampleOfflineScan = () => {
    clearAllTimers();
    activeRunIdRef.current += 1;
    setRejectionBanner(null);
    setScanError(null);
    setScanPhase('scanning');
    setScanProgress(14);
    setOcrStatusMessage('Inspecting sample document...');

    sampleProgressRef.current = window.setInterval(() => {
      setScanProgress((prev) => (prev < 92 ? Math.min(92, prev + 16) : prev));
    }, 240);

    sampleTimerRef.current = window.setTimeout(() => {
      clearAllTimers();
      setOcrStatusMessage(null);
      setScanProgress(100);
      setScanPhase('done');
    }, 1500);
  };

  const handleConfirmFlagged = async () => {
    if (!claimId || !docId || confirmLoading) return;
    setConfirmLoading(true);
    setScanError(null);
    try {
      await confirmDocumentDetails(claimId, docId);
      setConfirmed(true);
      const bundle = await fetchCompletedClaimBundle(claimId, docId);
      setLiveZones(bundle.zones);
      setLiveChecks(bundle.checks);
      setAuditSummary(bundle.audit);
    } catch (err) {
      setScanError(err instanceof ApiError ? err.message : 'Could not confirm flagged details.');
    } finally {
      setConfirmLoading(false);
    }
  };

  const handleDownloadReport = async (): Promise<GeneratedPdfAsset | null> => {
    if (!claimId || reportLoading) return null;
    setReportLoading(true);
    setScanError(null);
    try {
      const asset = await downloadClaimReportPdf(claimId);
      setLastDownloadedPdf(asset);
      return asset;
    } catch (err) {
      setScanError(err instanceof ApiError ? err.message : 'Could not generate claim audit report PDF.');
      return null;
    } finally {
      setReportLoading(false);
    }
  };

  const handleDownloadPacket = async (): Promise<GeneratedPdfAsset | null> => {
    if (!claimId || packetLoading) return null;
    setPacketLoading(true);
    setScanError(null);
    try {
      const asset = await downloadClaimPacketPdf(claimId);
      setLastDownloadedPdf(asset);
      return asset;
    } catch (err) {
      setScanError(err instanceof ApiError ? err.message : 'Could not generate claim packet PDF.');
      return null;
    } finally {
      setPacketLoading(false);
    }
  };

  const handleAskQuestion = async (questionOverride?: string) => {
    const q = (questionOverride ?? qaQuestion).trim();
    if (!claimId || !q || qaLoading) return;
    setQaLoading(true);
    setQaError(null);
    try {
      const res = await askClaimSaathiAi(claimId, q);
      setQaResponse(res);
    } catch (err) {
      setQaError(err instanceof ApiError ? err.message : 'Could not reach ClaimSaathi AI.');
    } finally {
      setQaLoading(false);
    }
  };

  return {
    claimId,
    docId,
    docRecord,
    scanPhase,
    scanProgress,
    ocrStatusMessage,
    rejectionBanner,
    scanError,
    liveZones,
    liveChecks,
    auditSummary,
    checklist,
    confirmed,
    confirmLoading,
    reportLoading,
    packetLoading,
    lastDownloadedPdf,
    setLastDownloadedPdf,
    qaQuestion,
    setQaQuestion,
    qaResponse,
    qaLoading,
    qaError,
    startLiveUploadAndScan,
    resumeExistingScan,
    runSampleOfflineScan,
    handleConfirmFlagged,
    handleDownloadReport,
    handleDownloadPacket,
    handleAskQuestion,
    resetLiveState,
  };
}
