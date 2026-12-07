import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  FileUp,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  FileText,
  ArrowRight,
  ScanLine,
  ListChecks,
  FileCheck2,
  Camera,
  Crop,
  RotateCcw,
  History,
  ShieldCheck,
  RefreshCw,
} from 'lucide-react';
import { InteractiveAuditWidget } from '../components/InteractiveAuditWidget';
import { Breadcrumb } from '../components/Breadcrumb';
import { DocumentScanCanvas, HighlightZone } from '../components/DocumentScanCanvas';
import { StepProgressStepper, TooltipProgressBar } from '../components/ScanProgressTracker';
import { ClaimOutcomeCard } from '../components/ClaimOutcomeCard';
import { CameraScannerView } from '../components/CameraScannerView';
import { LiveAuditResultsPanel } from '../components/LiveAuditResultsPanel';
import { UserProfile } from '../components/AuthModal';
import { AutoCutResult, autoCutDocumentFile } from '../utils/documentCrop';
import {
  UploadTermsModal,
  hasAcceptedUploadTerms,
} from '../components/UploadTermsModal';
import { GeneratedPdfAsset, downloadPdfFromTextReport } from '../utils/downloadReport';
import { PdfPreviewModal } from '../components/PdfPreviewModal';
import {
  ClaimTypeCode,
  InsurerCode,
  getAuthToken,
} from '../lib/api';
import { INSURER_OPTIONS, formatPaiseToInr } from '../lib/claimWorkflow';
import { useScanSession } from '../context/ScanSessionContext';

const SCAN_STEPS = [
  { id: 'upload', title: 'Upload Bill' },
  { id: 'preview', title: 'Inspect Fields' },
  { id: 'verify', title: 'Verification' },
  { id: 'done', title: 'Report Ready' },
];

interface AuditPageProps {
  currentUser?: UserProfile | null;
  onRequireAuth?: () => void;
  onBackToHome: () => void;
  onNavigateToCalculator: () => void;
  autoOpenCamera?: boolean;
  onAutoOpenCameraHandled?: () => void;
}

interface AuditFindingItem {
  id: string;
  title: string;
  detail: string;
  status: 'pass' | 'warning' | 'error';
  zone: HighlightZone;
}

const AUDIT_ITEMS: AuditFindingItem[] = [
  {
    id: 'diagnosis',
    title: 'Diagnosis & ICD-10 Code',
    detail: 'Patient admission dates and ICD-10 diagnosis code detected.',
    status: 'pass',
    zone: {
      id: 'diagnosis',
      label: 'Diagnosis & ICD-10',
      status: 'pass',
      top: '21%',
      left: '34%',
      width: '48%',
      height: '9%',
    },
  },
  {
    id: 'pharmacy',
    title: 'Pharmacy Drug License (DL) No.',
    detail: 'Verify pharmacy invoice includes DL number and matching doctor note.',
    status: 'warning',
    zone: {
      id: 'pharmacy',
      label: 'Pharmacy DL No.',
      status: 'warning',
      top: '39%',
      left: '34%',
      width: '50%',
      height: '12%',
    },
  },
  {
    id: 'consumables',
    title: 'Consumables & Implants (₹12,400)',
    detail: 'Check if Consumables Rider applies or attach implant barcode sticker.',
    status: 'warning',
    zone: {
      id: 'consumables',
      label: 'Consumables ₹12,400',
      status: 'warning',
      top: '57%',
      left: '34%',
      width: '48%',
      height: '10%',
    },
  },
  {
    id: 'attestation',
    title: 'Doctor Signature & Hospital Seal',
    detail: 'Confirm treating doctor signature and hospital seal on final page.',
    status: 'warning',
    zone: {
      id: 'attestation',
      label: 'Doctor Seal & Sign',
      status: 'warning',
      top: '70%',
      left: '34%',
      width: '52%',
      height: '9%',
    },
  },
];

export const AuditPage: React.FC<AuditPageProps> = ({
  currentUser = null,
  onRequireAuth,
  onBackToHome,
  onNavigateToCalculator,
  autoOpenCamera = false,
  onAutoOpenCameraHandled,
}) => {
  const {
    live,
    scannerTab,
    setScannerTab,
    insurerCode,
    setInsurerCode,
    claimType,
    setClaimType,
    docType,
    setDocType,
    uploadedFile,
    setUploadedFile,
    originalUploadedFile,
    setOriginalUploadedFile,
    autoCutFileRef,
    setAutoCutFileRef,
    showingOriginalCrop,
    setShowingOriginalCrop,
    autoCutMeta,
    setAutoCutMeta,
    usingSample,
    setUsingSample,
    activeZoneId,
    setActiveZoneId,
    scanHistory,
    historyLoading,
    refreshHistory,
    loadClaimFromHistory,
    resetScanSession,
  } = useScanSession();

  const [autoCutUploadEnabled, setAutoCutUploadEnabled] = useState(true);
  const [isAutoCutting, setIsAutoCutting] = useState(false);

  const [isDragging, setIsDragging] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [reportDownloaded, setReportDownloaded] = useState(false);
  const [previewPdf, setPreviewPdf] = useState<GeneratedPdfAsset | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [termsModalOpen, setTermsModalOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<
    | null
    | { type: 'browse' }
    | { type: 'camera' }
    | { type: 'file'; file: File }
    | { type: 'sample' }
  >(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const reuploadNextRef = useRef<boolean>(false);
  const processTokenRef = useRef<number>(0);
  const pendingAuthUploadRef = useRef<{
    file: File;
    isReupload: boolean;
  } | null>(null);

  useEffect(() => {
    if (autoOpenCamera) {
      onAutoOpenCameraHandled?.();
      if (typeof window !== 'undefined' && window.innerWidth < 768) {
        setScannerTab('upload');
        requestCameraWithTerms();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenCamera]);

  // Auto-resume queued upload once user finishes signing in inside AuthModal
  useEffect(() => {
    if (!currentUser || !getAuthToken() || !pendingAuthUploadRef.current) return;
    const pending = pendingAuthUploadRef.current;
    pendingAuthUploadRef.current = null;
    void live.startLiveUploadAndScan({
      file: pending.file,
      insurerCode,
      claimType,
      docType: docType || undefined,
      isReupload: pending.isReupload,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser]);

  const hasDocument = Boolean(
    uploadedFile || usingSample || (live.claimId && live.docId && live.scanPhase !== 'ready')
  );
  const displayFileName =
    uploadedFile?.name ??
    (usingSample
      ? 'Discharge_Summary_Sample.pdf'
      : live.docRecord?.docType
      ? `${live.docRecord.docType.replace(/_/g, '_')}.${live.docRecord.mimeType === 'application/pdf' ? 'pdf' : 'png'}`
      : 'Hospital_Document_Scan.pdf');

  const applyAutoCutResult = (result: AutoCutResult, isReupload = false) => {
    setFileError(null);
    setReportDownloaded(false);
    setUsingSample(false);
    setOriginalUploadedFile(result.originalFile);
    setAutoCutFileRef(result.wasAutoCut ? result.file : null);
    setShowingOriginalCrop(false);
    setAutoCutMeta({
      wasAutoCut: result.wasAutoCut,
      wasResized: result.wasResized,
      documentDetected: result.documentDetected,
      confidence: result.confidence,
      resizedWidth: result.resizedWidth,
      resizedHeight: result.resizedHeight,
    });
    setUploadedFile(result.file);
    setActiveZoneId(null);

    if (!getAuthToken()) {
      pendingAuthUploadRef.current = { file: result.file, isReupload };
      live.resetLiveState(isReupload);
      onRequireAuth?.();
      return;
    }

    void live.startLiveUploadAndScan({
      file: result.file,
      insurerCode,
      claimType,
      docType: docType || undefined,
      isReupload,
    });
  };

  const handleSelectedFile = async (file: File) => {
    const validExtensions = ['.pdf', '.jpg', '.jpeg', '.png', '.webp'];
    const lowerName = file.name.toLowerCase();
    if (!validExtensions.some((ext) => lowerName.endsWith(ext))) {
      setFileError('Unsupported file type. Please upload a PDF, PNG, JPG, or JPEG file.');
      reuploadNextRef.current = false;
      return;
    }

    if (file.size > 15 * 1024 * 1024) {
      setFileError('File exceeds 15MB limit. Please upload a smaller file.');
      reuploadNextRef.current = false;
      return;
    }

    const isReupload = reuploadNextRef.current;
    reuploadNextRef.current = false;

    const token = ++processTokenRef.current;
    const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(lowerName);

    if (isImage) {
      setFileError(null);
      setIsAutoCutting(true);
      try {
        const result = await autoCutDocumentFile(file, {
          autoCrop: autoCutUploadEnabled,
          autoResize: true,
        });
        if (processTokenRef.current !== token) return;

        if (!result.documentDetected) {
          setFileError(
            'Please insert the document — no hospital bill, receipt, or printed document was detected in this image.'
          );
          if (fileInputRef.current) {
            fileInputRef.current.value = '';
          }
          return;
        }

        applyAutoCutResult(result, isReupload);
      } finally {
        if (processTokenRef.current === token) {
          setIsAutoCutting(false);
        }
      }
      return;
    }

    applyAutoCutResult(
      {
        file,
        originalFile: file,
        wasAutoCut: false,
        wasResized: false,
        documentDetected: true,
        confidence: 100,
        cropRect: null,
      },
      isReupload
    );
  };

  const handleToggleCropVersion = () => {
    if (!originalUploadedFile || !autoCutFileRef) return;
    const nextShowOriginal = !showingOriginalCrop;
    setShowingOriginalCrop(nextShowOriginal);
    setUploadedFile(nextShowOriginal ? originalUploadedFile : autoCutFileRef);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void handleSelectedFile(file);
    e.target.value = '';
  };

  const handleLoadSample = () => {
    pendingAuthUploadRef.current = null;
    resetScanSession(false);
    setFileError(null);
    setReportDownloaded(false);
    setUsingSample(true);
    setActiveZoneId('pharmacy');
  };

  const requestBrowseWithTerms = () => {
    reuploadNextRef.current = false;
    if (!hasAcceptedUploadTerms()) {
      setPendingAction({ type: 'browse' });
      setTermsModalOpen(true);
      return;
    }
    fileInputRef.current?.click();
  };

  const triggerReuploadBrowse = () => {
    reuploadNextRef.current = true;
    fileInputRef.current?.click();
  };

  const requestDropFileWithTerms = (file: File) => {
    reuploadNextRef.current = false;
    if (!hasAcceptedUploadTerms()) {
      setPendingAction({ type: 'file', file });
      setTermsModalOpen(true);
      return;
    }
    void handleSelectedFile(file);
  };

  const requestCameraWithTerms = () => {
    reuploadNextRef.current = false;
    if (!hasAcceptedUploadTerms()) {
      setPendingAction({ type: 'camera' });
      setTermsModalOpen(true);
      return;
    }
    setCameraOpen(true);
  };

  const requestSampleWithTerms = () => {
    reuploadNextRef.current = false;
    if (!hasAcceptedUploadTerms()) {
      setPendingAction({ type: 'sample' });
      setTermsModalOpen(true);
      return;
    }
    handleLoadSample();
  };

  const handleAcceptUploadTerms = () => {
    setTermsModalOpen(false);
    const action = pendingAction;
    setPendingAction(null);
    if (!action) return;
    if (action.type === 'browse') {
      fileInputRef.current?.click();
    } else if (action.type === 'camera') {
      setCameraOpen(true);
    } else if (action.type === 'file') {
      void handleSelectedFile(action.file);
    } else if (action.type === 'sample') {
      handleLoadSample();
    }
  };

  const handleReplaceFile = () => {
    pendingAuthUploadRef.current = null;
    resetScanSession(false);
    setReportDownloaded(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const displayedZones: HighlightZone[] = usingSample
    ? AUDIT_ITEMS.map((item) => item.zone)
    : live.liveZones;

  const liveFindings: AuditFindingItem[] = usingSample
    ? AUDIT_ITEMS
    : live.liveChecks.length > 0
    ? live.liveChecks.map((check, idx) => {
        const sev = (check.severity || check.status || 'warning').toLowerCase();
        const status: 'pass' | 'warning' | 'error' =
          sev === 'error' || sev === 'failed' || sev === 'missing'
            ? 'error'
            : sev === 'pass' || sev === 'passed' || sev === 'verified'
            ? 'pass'
            : 'warning';

        const checkKey = check.key || check.checkKey || '';
        const CHECK_TITLES: Record<string, string> = {
          signature: 'Handwritten Signature & Stamp',
          missing_signature: 'Missing Signature Area',
          placeholders: 'Placeholder Signature / Stamp',
          empty_fields: 'Empty / Unfilled Fields',
          non_payable_items: 'IRDAI Non-Payable Items',
          bill_total_mismatch: 'Bill Total Mismatch',
          missing_claim_details: 'Missing Claim Details',
          low_confidence_lines: 'Low-Clarity OCR Lines',
        };
        const rawTitle =
          check.title ||
          check.label ||
          CHECK_TITLES[checkKey] ||
          (checkKey
            ? `${checkKey.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}`
            : `Check #${idx + 1}`);

        const matchingZone =
          (checkKey ? displayedZones.find((z) => z.checkKey === checkKey) : undefined) ||
          displayedZones.find((z) => z.label.toLowerCase() === rawTitle.toLowerCase()) || {
            id: check.id || checkKey || check.code || `check-${idx}`,
            checkKey: checkKey || undefined,
            label: rawTitle,
            status,
            page: check.expectedRegion?.page,
            top: '0%',
            left: '0%',
            width: '0%',
            height: '0%',
          };

        return {
          id: check.id || checkKey || check.code || matchingZone.id,
          title: rawTitle,
          detail: check.reason || check.detail || 'Checked by ClaimSaathi OCR & compliance engine.',
          status,
          zone: matchingZone,
        };
      })
    : displayedZones.map((zone) => ({
        id: zone.id,
        title: zone.label,
        detail: zone.reason || 'Highlighted bill verification region.',
        status: zone.status === 'error' ? 'error' : zone.status === 'pass' ? 'pass' : 'warning',
        zone,
      }));

  const effectiveReadinessTier = usingSample
    ? hasDocument
      ? 'FIX_FIRST'
      : 'NOT_READY'
    : live.auditSummary?.readinessTier ||
      live.checklist?.readinessTier ||
      (!hasDocument ? 'NOT_READY' : 'FIX_FIRST');
  const effectiveReadinessScore = usingSample
    ? 78
    : live.auditSummary?.readinessScore ??
      live.checklist?.readinessScore ??
      0;

  const handleDownloadReport = async () => {
    if (live.claimId && !usingSample) {
      const asset = await live.handleDownloadReport();
      if (asset) {
        setPreviewPdf(asset);
        setReportDownloaded(true);
      }
      return;
    }

    const fileSizeKb = uploadedFile ? Math.max(1, Math.round(uploadedFile.size / 1024)) : 2400;
    const reportLines = [
      `Generated: ${new Date().toLocaleString('en-IN')}`,
      `Audited File: ${displayFileName} (${fileSizeKb} KB)`,
      `Readiness Tier: ${effectiveReadinessTier}`,
      `Checks Reviewed: ${liveFindings.length}`,
      '',
      'INSPECTION FINDINGS:',
      ...liveFindings.map(
        (item, idx) => `${idx + 1}. [${item.status.toUpperCase()}] ${item.title}\n   ${item.detail}`
      ),
      '',
      'DISCLAIMER:',
      'ClaimSaathi provides advisory checks only and is not responsible if a claim is delayed or rejected.',
    ];

    const asset = downloadPdfFromTextReport(
      'ClaimSaathi-Bill-Scan-Report.pdf',
      'CLAIMSAATHI - HOSPITAL BILL SCAN REPORT',
      reportLines
    );
    live.setLastDownloadedPdf(asset);
    setPreviewPdf(asset);
    setReportDownloaded(true);
  };

  const handleCanvasPrimaryAction = () => {
    if (live.scanPhase === 'ready') {
      if (usingSample) {
        live.runSampleOfflineScan();
      } else if (uploadedFile) {
        void live.startLiveUploadAndScan({
          file: uploadedFile,
          insurerCode,
          claimType,
          docType: docType || undefined,
          isReupload: Boolean(live.rejectionBanner && live.claimId && live.docId),
        });
      }
    } else if (live.scanPhase === 'done') {
      void handleDownloadReport();
    }
  };

  const activeStepIndex = !hasDocument
    ? 0
    : live.scanPhase === 'ready'
    ? 1
    : live.scanPhase === 'scanning'
    ? 2
    : 3;

  return (
    <div className="pt-18 md:pt-8 pb-24 md:pb-16 bg-[#F4FBF7] min-h-screen">
      {/* Shared hidden file input so browse and re-upload work across all states */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.jpg,.jpeg,.png,.webp"
        onChange={handleFileChange}
        className="hidden"
      />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        <Breadcrumb
          onBackToHome={onBackToHome}
          items={[{ label: 'Bill Scanner', active: true }]}
        />

        {/* Clean Page Header + Scanner Mode Switcher */}
        <div className="bg-white rounded-2xl border border-slate-200/90 p-5 sm:p-6 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1 max-w-xl">
            <h1 className="text-2xl sm:text-3xl font-bold font-heading text-slate-900 tracking-tight">
              Hospital Bill &amp; Document Scanner
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              Upload an image or PDF to inspect highlighted claim fields, or run the interactive checklist.
            </p>
          </div>

          <div className="inline-flex p-1 bg-slate-100 rounded-xl border border-slate-200/70 self-start md:self-auto shrink-0">
            <button
              type="button"
              onClick={() => setScannerTab('upload')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                scannerTab === 'upload'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ScanLine className="w-3.5 h-3.5 text-emerald-700" />
              <span>Upload Bill</span>
            </button>
            <button
              type="button"
              onClick={() => setScannerTab('checklist')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                scannerTab === 'checklist'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ListChecks className="w-3.5 h-3.5 text-emerald-700" />
              <span>Checklist</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setScannerTab('history');
                void refreshHistory();
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                scannerTab === 'history'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <History className="w-3.5 h-3.5 text-emerald-700" />
              <span>History Logs</span>
              {scanHistory.length > 0 && (
                <span className="ml-0.5 px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                  {scanHistory.length}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Tab 1: Upload / Document Viewer Flow */}
        {scannerTab === 'upload' && (
          <>
            <StepProgressStepper steps={SCAN_STEPS} activeIndex={activeStepIndex} />

            {!hasDocument ? (
              <div
                style={{
                  background:
                    'radial-gradient(circle at 22% 24%, rgba(16, 185, 129, 0.92) 0%, rgba(5, 150, 105, 0.94) 42%, rgba(6, 95, 70, 0.96) 100%)',
                }}
                className="relative rounded-3xl px-4 py-8 sm:px-8 sm:py-12 text-center text-white overflow-hidden shadow-sm"
              >
                <div
                  aria-hidden="true"
                  className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[420px] h-[420px] sm:w-[580px] sm:h-[580px] rounded-full border border-white/12 pointer-events-none"
                />
                <div
                  aria-hidden="true"
                  className="absolute -bottom-10 inset-x-0 h-24 bg-gradient-to-t from-white/15 to-transparent pointer-events-none"
                />

                <div className="relative z-10 max-w-md mx-auto space-y-5">
                  <div className="space-y-1.5">
                    <h2 className="text-xl sm:text-2xl font-bold font-heading tracking-tight">
                      Upload <span className="md:hidden">or scan </span>your hospital bill
                    </h2>
                    <p className="text-xs sm:text-sm text-emerald-50/90">
                      Encrypted upload with PII-masked OCR checks for diagnosis codes, pharmacy links, and doctor seal.
                    </p>
                  </div>

                  {/* Insurer, Claim Type & Optional Doc Type Controls */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-left bg-emerald-950/35 border border-white/20 backdrop-blur-md rounded-2xl p-3">
                    <div>
                      <label htmlFor="scan-insurer" className="block text-[10px] font-semibold uppercase tracking-wider text-emerald-200 mb-1">
                        Insurer
                      </label>
                      <select
                        id="scan-insurer"
                        value={insurerCode}
                        onChange={(e) => setInsurerCode(e.target.value as InsurerCode)}
                        className="w-full rounded-lg bg-white text-slate-900 text-xs font-semibold px-2.5 py-2 outline-none"
                      >
                        {INSURER_OPTIONS.map((opt) => (
                          <option key={opt.code} value={opt.code}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="scan-claim-type" className="block text-[10px] font-semibold uppercase tracking-wider text-emerald-200 mb-1">
                        Claim Type
                      </label>
                      <select
                        id="scan-claim-type"
                        value={claimType}
                        onChange={(e) => setClaimType(e.target.value as ClaimTypeCode)}
                        className="w-full rounded-lg bg-white text-slate-900 text-xs font-semibold px-2.5 py-2 outline-none"
                      >
                        <option value="REIMBURSEMENT">Reimbursement</option>
                        <option value="CASHLESS">Cashless</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="scan-doc-type" className="block text-[10px] font-semibold uppercase tracking-wider text-emerald-200 mb-1">
                        Doc Type
                      </label>
                      <select
                        id="scan-doc-type"
                        value={docType}
                        onChange={(e) => setDocType(e.target.value)}
                        className="w-full rounded-lg bg-white text-slate-900 text-xs font-semibold px-2.5 py-2 outline-none"
                      >
                        <option value="">Auto-detect</option>
                        <option value="FINAL_BILL">Final Bill</option>
                        <option value="DISCHARGE_SUMMARY">Discharge Summary</option>
                        <option value="PHARMACY_BILL">Pharmacy Bill</option>
                        <option value="LAB_REPORT">Diagnostic Report</option>
                        <option value="PRESCRIPTION">Prescription</option>
                      </select>
                    </div>
                  </div>

                  {/* Android-style Live Camera Prompt (Mobile only) */}
                  <div className="md:hidden bg-emerald-950/35 border border-white/20 backdrop-blur-md rounded-2xl p-3.5 text-left flex flex-col gap-3">
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-xl bg-white/15 border border-white/20 flex items-center justify-center shrink-0 text-emerald-200">
                        <Camera className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-emerald-400/20 text-emerald-100 border border-emerald-300/25">
                            Live Scanner
                          </span>
                          <span className="text-xs font-bold text-white truncate">
                            Scan with camera right now
                          </span>
                        </div>
                        <p className="text-[11px] text-emerald-100/85 mt-0.5 leading-snug">
                          Tap Scan Right Now — or tap the green Scan button below anytime to open your camera.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={requestCameraWithTerms}
                      className="w-full shrink-0 inline-flex items-center justify-center gap-2 bg-white hover:bg-emerald-50 active:scale-[0.98] text-emerald-900 font-bold text-xs px-4 py-2.5 rounded-xl shadow-md transition-all cursor-pointer"
                    >
                      <Camera className="w-4 h-4 text-emerald-700" />
                      <span>Scan Right Now</span>
                    </button>
                  </div>

                  {/* Centered White Dropzone Card */}
                  <div className="bg-white rounded-[26px] p-2.5 sm:p-3 shadow-[0_24px_60px_-15px_rgba(6,78,59,0.38)]">
                    <div
                      onClick={requestBrowseWithTerms}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setIsDragging(true);
                      }}
                      onDragLeave={() => setIsDragging(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setIsDragging(false);
                        const file = e.dataTransfer.files?.[0];
                        if (file) requestDropFileWithTerms(file);
                      }}
                      className={`border-2 border-dashed rounded-[18px] px-4 py-7 sm:py-9 text-center transition-colors cursor-pointer ${
                        isDragging
                          ? 'border-emerald-600 bg-emerald-50/70'
                          : 'border-emerald-200 hover:border-emerald-500 bg-white hover:bg-emerald-50/25'
                      }`}
                    >
                      <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-emerald-500 to-emerald-700 text-white shadow-md shadow-emerald-600/25 flex items-center justify-center mx-auto mb-3">
                        <FileUp className="w-5 h-5" />
                      </div>

                      <p className="text-sm sm:text-base font-medium text-slate-800 leading-snug">
                        Drop your bill or PDF here
                        <br />
                        or{' '}
                        <span className="text-emerald-700 font-semibold underline underline-offset-2">
                          browse files
                        </span>
                      </p>

                      <p className="text-[11px] text-slate-400 font-medium mt-2 tracking-wide">
                        PDF, PNG, JPG, JPEG (Max 15 MB)
                      </p>
                    </div>
                  </div>

                  {fileError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2.5 text-left rounded-xl bg-amber-950/60 border border-amber-300/45 text-amber-100 px-3.5 py-2.5 text-xs font-semibold shadow-sm"
                    >
                      <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                      <span>{fileError}</span>
                    </div>
                  )}

                  {isAutoCutting && (
                    <p className="text-xs font-semibold text-emerald-100 animate-pulse">
                      Checking document, auto-cutting margins &amp; resizing for scan...
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => setAutoCutUploadEnabled((prev) => !prev)}
                      aria-pressed={autoCutUploadEnabled}
                      className={`inline-flex items-center gap-1.5 border backdrop-blur-sm text-xs font-semibold px-3.5 py-2 rounded-full transition-colors cursor-pointer ${
                        autoCutUploadEnabled
                          ? 'bg-emerald-950/40 text-emerald-100 border-emerald-300/40 hover:bg-emerald-950/60'
                          : 'bg-white/10 text-white/80 border-white/20 hover:bg-white/20'
                      }`}
                    >
                      <Crop className="w-3.5 h-3.5" />
                      <span>Auto-Cut: {autoCutUploadEnabled ? 'On' : 'Off'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={requestSampleWithTerms}
                      className="inline-flex items-center gap-1.5 bg-white/15 hover:bg-white/25 text-white border border-white/25 backdrop-blur-sm text-xs font-semibold px-4 py-2 rounded-full transition-colors cursor-pointer"
                    >
                      <FileCheck2 className="w-3.5 h-3.5" />
                      <span>Try Sample Document</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              /* Post-Upload UI: Sticky Left Canvas + Spacious Windows Desktop Bento Findings */
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 xl:gap-8 items-start">
                <div className="lg:col-span-5 lg:sticky lg:top-6 max-w-md w-full mx-auto lg:max-w-none space-y-2.5">
                  <DocumentScanCanvas
                    file={uploadedFile}
                    fileName={displayFileName}
                    scanPhase={live.scanPhase}
                    zones={displayedZones}
                    activeZoneId={activeZoneId}
                    onSelectZone={(id) => setActiveZoneId(id)}
                    onPrimaryAction={handleCanvasPrimaryAction}
                    onReplaceFile={handleReplaceFile}
                  />
                  <div className="hidden lg:flex items-center justify-between px-3 text-[11px] text-slate-500 font-medium">
                    <span>Click any highlight region to inspect details</span>
                    <span>Scroll right panel for full breakdown</span>
                  </div>
                </div>

                {/* Inspection Details Panel (Animated Windows Workspace) */}
                <motion.div
                  initial={{ opacity: 0, y: 14 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.32, ease: 'easeOut' }}
                  className="lg:col-span-7 bg-white rounded-2xl border border-slate-200/90 p-5 sm:p-6 shadow-xs space-y-4"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
                    <div>
                      <h2 className="text-sm sm:text-base font-bold text-slate-900">
                        {live.scanPhase === 'ready'
                          ? 'Document Ready to Scan'
                          : live.scanPhase === 'scanning'
                          ? 'Running OCR & IRDAI Audit...'
                          : 'Live Scan Findings'}
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {live.scanPhase === 'ready'
                          ? 'Tap "Start Now" on the preview to inspect compliance & payout.'
                          : live.scanPhase === 'scanning'
                          ? 'Polling live verification status every 2 seconds.'
                          : 'Tap any highlight or finding below to inspect region details.'}
                      </p>
                    </div>
                    <span
                      className={`text-[11px] font-semibold px-2.5 py-1 rounded-full shrink-0 ${
                        live.scanPhase === 'done'
                          ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {live.scanPhase === 'ready'
                        ? 'Ready'
                        : live.scanPhase === 'scanning'
                        ? 'Scanning'
                        : `${liveFindings.length} Checks`}
                    </span>
                  </div>

                  {autoCutMeta && (autoCutMeta.wasAutoCut || autoCutMeta.wasResized) && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-emerald-50/90 border border-emerald-200 px-3 py-2 text-xs">
                      <div className="flex items-center gap-2 text-emerald-900 font-medium">
                        <Crop className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                        <span>
                          {showingOriginalCrop
                            ? 'Showing original uncropped photo'
                            : autoCutMeta.wasAutoCut && autoCutMeta.wasResized && autoCutMeta.resizedWidth
                            ? `Document auto-cut & resized (${autoCutMeta.resizedWidth}×${autoCutMeta.resizedHeight} px)`
                            : autoCutMeta.wasAutoCut
                            ? 'Document detected & auto-cut cleanly'
                            : `Document resized (${autoCutMeta.resizedWidth}×${autoCutMeta.resizedHeight} px) for scan`}
                        </span>
                      </div>
                      {autoCutMeta.wasAutoCut && (
                        <button
                          type="button"
                          onClick={handleToggleCropVersion}
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:text-emerald-950 bg-white border border-emerald-200 px-2.5 py-1 rounded-lg cursor-pointer transition-colors"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>{showingOriginalCrop ? 'Apply Auto-Cut' : 'Undo Crop'}</span>
                        </button>
                      )}
                    </div>
                  )}

                  {(live.scanPhase === 'scanning' || live.scanPhase === 'done') && (
                    <TooltipProgressBar
                      percent={live.scanProgress}
                      label={
                        live.scanPhase === 'scanning'
                          ? 'Verification Progress'
                          : 'Verification Complete'
                      }
                      sublabel={
                        live.scanPhase === 'scanning'
                          ? live.ocrStatusMessage || 'Checking rules...'
                          : `${liveFindings.length} checks`
                      }
                    />
                  )}

                  {live.scanPhase === 'done' && (
                    <ClaimOutcomeCard
                      readinessTier={effectiveReadinessTier}
                      readinessScore={effectiveReadinessScore}
                      readinessFactors={
                        live.auditSummary?.readinessFactors || live.checklist?.readinessFactors
                      }
                      policyRiskAlerts={
                        live.auditSummary?.policyRiskAlerts || live.checklist?.policyRiskAlerts
                      }
                      docCount={hasDocument ? 1 : 0}
                    />
                  )}

                  {liveFindings.length > 0 && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {liveFindings.map((item, idx) => {
                        const isSelected = activeZoneId === item.zone.id || activeZoneId === item.id;
                        const showResultBadge = live.scanPhase === 'done';
                        return (
                          <motion.button
                            key={item.id}
                            type="button"
                            initial={{ opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.22, delay: idx * 0.05 }}
                            whileHover={{ y: -1 }}
                            whileTap={{ scale: 0.99 }}
                            onClick={() => setActiveZoneId(item.zone.id)}
                            className={`w-full text-left p-3.5 rounded-xl border transition-colors cursor-pointer flex items-start gap-3 ${
                              isSelected
                                ? 'border-emerald-500 bg-emerald-50/75 shadow-xs'
                                : 'border-slate-200/80 bg-slate-50/50 hover:bg-emerald-50/35 hover:border-emerald-300'
                            }`}
                          >
                            {showResultBadge ? (
                              item.status === 'pass' ? (
                                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                              ) : item.status === 'error' ? (
                                <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                              ) : (
                                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                              )
                            ) : (
                              <FileText className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                            )}

                            <div className="min-w-0 flex-1 space-y-0.5">
                              <p className="text-xs sm:text-sm font-semibold text-slate-900">
                                {item.title}
                              </p>
                              <p className="text-[11px] text-slate-600 leading-relaxed">
                                {item.detail}
                              </p>
                            </div>
                          </motion.button>
                        );
                      })}
                    </div>
                  )}

                  {/* Shared Live Rejection, Status, Paise Breakdown, Confirm, Packet & Q&A */}
                  {!usingSample && (
                    <LiveAuditResultsPanel
                      claimId={live.claimId}
                      scanPhase={live.scanPhase}
                      ocrStatusMessage={live.ocrStatusMessage}
                      rejectionBanner={live.rejectionBanner}
                      scanError={live.scanError}
                      docRecord={live.docRecord}
                      auditSummary={live.auditSummary}
                      confirmed={live.confirmed}
                      confirmLoading={live.confirmLoading}
                      reportLoading={live.reportLoading}
                      packetLoading={live.packetLoading}
                      qaQuestion={live.qaQuestion}
                      qaResponse={live.qaResponse}
                      qaLoading={live.qaLoading}
                      qaError={live.qaError}
                      onChangeQaQuestion={live.setQaQuestion}
                      onSubmitQa={(e) => {
                        e.preventDefault();
                        void live.handleAskQuestion();
                      }}
                      onConfirmFlagged={() => void live.handleConfirmFlagged()}
                      onDownloadReport={() => void handleDownloadReport()}
                      onDownloadPacket={() => {
                        void live.handleDownloadPacket().then((asset) => {
                          if (asset) setPreviewPdf(asset);
                        });
                      }}
                      onTriggerReupload={triggerReuploadBrowse}
                    />
                  )}

                  {(reportDownloaded || live.lastDownloadedPdf) && (
                    <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-medium text-emerald-800">
                        PDF generated ({live.lastDownloadedPdf?.filename ?? 'report.pdf'}).
                      </p>
                      {live.lastDownloadedPdf && (
                        <button
                          type="button"
                          onClick={() => setPreviewPdf(live.lastDownloadedPdf)}
                          className="text-xs font-semibold text-emerald-800 underline hover:text-emerald-950 cursor-pointer"
                        >
                          Preview / Direct Save PDF
                        </button>
                      )}
                    </div>
                  )}

                  <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setScannerTab('checklist')}
                      className="text-xs font-semibold text-emerald-700 hover:underline cursor-pointer"
                    >
                      Open full document checklist →
                    </button>
                    <button
                      type="button"
                      onClick={onNavigateToCalculator}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 hover:text-slate-900 cursor-pointer"
                    >
                      <span>Estimate Payout</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </motion.div>
              </div>
            )}
          </>
        )}

        {/* Tab 2: Interactive Document Checklist */}
        {scannerTab === 'checklist' && (
          <InteractiveAuditWidget
            embedded
            claimId={live.claimId}
            insurerCode={insurerCode}
            checklistOverride={live.checklist}
            auditSummaryOverride={live.auditSummary}
            onSelectUploadDocType={(nextDocType) => {
              setDocType(nextDocType);
              setScannerTab('upload');
            }}
          />
        )}

        {/* Tab 3: Zero-PII Operational Scan History Logs */}
        {scannerTab === 'history' && (
          <div className="bg-white rounded-2xl border border-slate-200/90 p-5 sm:p-6 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div className="space-y-1">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Zero-PII Log History — No personal user info stored</span>
                </div>
                <p className="text-xs text-slate-600">
                  Operational scan statuses and audit event logs only. Names, emails, phone numbers, and patient identifiers are stripped.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void refreshHistory()}
                disabled={historyLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer self-start sm:self-auto disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
                <span>Refresh Logs</span>
              </button>
            </div>

            {!getAuthToken() ? (
              <div className="py-8 text-center space-y-3">
                <p className="text-sm text-slate-600">
                  Sign in to view anonymized scan and audit logs from your session.
                </p>
                <button
                  type="button"
                  onClick={() => onRequireAuth?.()}
                  className="px-4 py-2 rounded-full bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
                >
                  Sign in to Load Logs
                </button>
              </div>
            ) : scanHistory.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <History className="w-8 h-8 text-slate-300 mx-auto" />
                <p className="text-sm font-medium text-slate-700">No scan logs recorded yet.</p>
                <p className="text-xs text-slate-500">
                  Upload a bill or claim document to see sanitized processing logs here.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {scanHistory.map((entry) => {
                  const latestDoc = entry.documents[entry.documents.length - 1];
                  const isRunning = entry.documents.some((d) => {
                    const st = d.ocrStatus.toUpperCase();
                    return st === 'PENDING' || st === 'PROCESSING';
                  });
                  return (
                    <div
                      key={entry.claimId}
                      className="rounded-xl border border-slate-200 p-4 space-y-3 bg-slate-50/40"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-bold text-slate-900">
                              {entry.insurerCode.replace(/_/g, ' ')} • {entry.claimType}
                            </span>
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                isRunning
                                  ? 'bg-amber-100 text-amber-800'
                                  : entry.status === 'READY_TO_SUBMIT'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-slate-200 text-slate-800'
                              }`}
                            >
                              {isRunning ? 'OCR IN PROGRESS' : entry.status}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500">
                            Updated {new Date(entry.updatedAt).toLocaleString('en-IN')} •{' '}
                            {entry.documents.length} doc(s)
                            {latestDoc ? ` • ${latestDoc.docType.replace(/_/g, ' ')} (.${latestDoc.fileExt})` : ''}
                          </p>
                        </div>

                        <div className="flex items-center gap-3">
                          {entry.auditSummary && (
                            <div className="text-right text-[11px]">
                              <p className="font-semibold text-slate-900">
                                Est. Payable {formatPaiseToInr(entry.auditSummary.estimatedPayablePaise)}
                              </p>
                              <p className="text-slate-500">
                                Billed {formatPaiseToInr(entry.auditSummary.totalBilledPaise)}
                              </p>
                            </div>
                          )}
                          {latestDoc && (
                            <button
                              type="button"
                              onClick={() => void loadClaimFromHistory(entry, latestDoc.docId)}
                              className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
                            >
                              {isRunning ? 'Resume Live Scan' : 'Open Result'}
                            </button>
                          )}
                        </div>
                      </div>

                      {entry.logs.length > 0 && (
                        <div className="rounded-lg bg-white border border-slate-200/80 divide-y divide-slate-100 max-h-36 overflow-y-auto">
                          {entry.logs.slice(0, 6).map((log) => (
                            <div
                              key={log.id}
                              className="px-3 py-1.5 text-[11px] flex items-start justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <span className="font-mono text-[10px] text-slate-500 mr-2">
                                  [{log.event}]
                                </span>
                                <span className="text-slate-700">{log.detail}</span>
                              </div>
                              <span className="text-[10px] text-slate-400 shrink-0">
                                {new Date(log.timestamp).toLocaleTimeString('en-IN')}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Android-style Camera Scanner Overlay */}
      {cameraOpen && (
        <CameraScannerView
          onCaptureResult={(result) => {
            setCameraOpen(false);
            applyAutoCutResult(result, false);
          }}
          onFallbackUpload={() => {
            setCameraOpen(false);
            fileInputRef.current?.click();
          }}
          onClose={() => setCameraOpen(false)}
        />
      )}

      {/* First-Time Upload Terms & Disclaimer Modal */}
      <UploadTermsModal
        isOpen={termsModalOpen}
        onAccept={handleAcceptUploadTerms}
        onCancel={() => {
          setTermsModalOpen(false);
          setPendingAction(null);
        }}
      />

      <PdfPreviewModal asset={previewPdf} onClose={() => setPreviewPdf(null)} />
    </div>
  );
};
