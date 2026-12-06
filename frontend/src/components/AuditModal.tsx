import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  X,
  Upload,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ScanLine,
  Download,
} from 'lucide-react';
import { SUPPORTED_INSURERS } from '../data/claimData';
import { DocumentScanCanvas, HighlightZone } from './DocumentScanCanvas';
import { StepProgressStepper, TooltipProgressBar } from './ScanProgressTracker';
import { ClaimOutcomeCard } from './ClaimOutcomeCard';
import { LiveAuditResultsPanel } from './LiveAuditResultsPanel';
import { UserProfile } from './AuthModal';
import { UploadTermsModal, hasAcceptedUploadTerms } from './UploadTermsModal';
import { GeneratedPdfAsset, downloadPdfFromTextReport } from '../utils/downloadReport';
import { PdfPreviewModal } from './PdfPreviewModal';
import { getAuthToken, mapInsurerNameToCode } from '../lib/api';
import { useScanSession } from '../context/ScanSessionContext';

const MODAL_SCAN_STEPS = [
  { id: 'upload', title: 'Upload' },
  { id: 'preview', title: 'Preview' },
  { id: 'verify', title: 'Verification' },
  { id: 'done', title: 'Report' },
];

interface AuditModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser?: UserProfile | null;
  onRequireAuth?: () => void;
}

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB

const MODAL_ZONES: HighlightZone[] = [
  {
    id: 'diagnosis',
    label: 'Diagnosis & ICD-10',
    status: 'pass',
    top: '22%',
    left: '34%',
    width: '48%',
    height: '10%',
  },
  {
    id: 'pharmacy',
    label: 'Pharmacy Prescription Link',
    status: 'warning',
    top: '40%',
    left: '34%',
    width: '50%',
    height: '12%',
  },
  {
    id: 'attestation',
    label: 'Doctor Signature',
    status: 'pass',
    top: '68%',
    left: '34%',
    width: '50%',
    height: '9%',
  },
];

export const AuditModal: React.FC<AuditModalProps> = ({
  isOpen,
  onClose,
  currentUser = null,
  onRequireAuth,
}) => {
  const {
    live,
    uploadedFile,
    setUploadedFile,
    usingSample,
    setUsingSample,
    activeZoneId,
    setActiveZoneId,
    resetScanSession,
  } = useScanSession();

  const [selectedInsurer, setSelectedInsurer] = useState<string>('Star Health');
  const [claimAmount, setClaimAmount] = useState<string>('185000');
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [uploadedFileSize, setUploadedFileSize] = useState<string>('2.4 MB');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [downloadedDocket, setDownloadedDocket] = useState<boolean>(false);
  const [previewPdf, setPreviewPdf] = useState<GeneratedPdfAsset | null>(null);
  const [termsModalOpen, setTermsModalOpen] = useState<boolean>(false);
  const [pendingAction, setPendingAction] = useState<
    | null
    | { type: 'browse' }
    | { type: 'file'; file: File }
    | { type: 'sample' }
  >(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const reuploadNextRef = useRef<boolean>(false);
  const pendingAuthFileRef = useRef<{ file: File; isReupload: boolean } | null>(null);

  // Sync display metadata if an active/resumed scan exists when modal opens
  useEffect(() => {
    if (!isOpen) return;
    if (uploadedFile) {
      setUploadedFileName(uploadedFile.name);
      const sizeMb = Math.max(0.1, uploadedFile.size / (1024 * 1024)).toFixed(1);
      setUploadedFileSize(`${sizeMb} MB`);
    } else if (usingSample) {
      setUploadedFileName('Discharge_Summary_Fortis.pdf');
      setUploadedFileSize('2.4 MB (Sample)');
    } else if (live.claimId && live.docId && live.scanPhase !== 'ready') {
      setUploadedFileName(
        live.docRecord?.docType
          ? `${live.docRecord.docType.replace(/_/g, '_')}.pdf`
          : 'Hospital_Document_Scan.pdf'
      );
      setUploadedFileSize('Active Scan');
    }
  }, [isOpen, uploadedFile, usingSample, live.claimId, live.docId, live.scanPhase, live.docRecord]);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!currentUser || !getAuthToken() || !pendingAuthFileRef.current) return;
    const queued = pendingAuthFileRef.current;
    pendingAuthFileRef.current = null;
    void live.startLiveUploadAndScan({
      file: queued.file,
      insurerCode: mapInsurerNameToCode(selectedInsurer),
      claimType: 'REIMBURSEMENT',
      isReupload: queued.isReupload,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser]);

  const handleFileSelect = (file: File) => {
    const validExtensions = ['.pdf', '.jpg', '.jpeg', '.png', '.webp'];
    const lowerName = file.name.toLowerCase();
    const isValidType = validExtensions.some((ext) => lowerName.endsWith(ext));

    if (!isValidType) {
      setUploadError('Please upload a PDF, JPG, PNG, or WEBP file.');
      reuploadNextRef.current = false;
      return;
    }

    if (file.size > MAX_FILE_SIZE_BYTES) {
      setUploadError('File exceeds the 25MB size limit.');
      reuploadNextRef.current = false;
      return;
    }

    const isReupload = reuploadNextRef.current;
    reuploadNextRef.current = false;

    setUploadError(null);
    setDownloadedDocket(false);
    setUsingSample(false);
    setUploadedFile(file);
    setUploadedFileName(file.name);
    const sizeMb = Math.max(0.1, file.size / (1024 * 1024)).toFixed(1);
    setUploadedFileSize(`${sizeMb} MB`);
    setActiveZoneId(null);

    if (!getAuthToken()) {
      pendingAuthFileRef.current = { file, isReupload };
      live.resetLiveState(isReupload);
      onRequireAuth?.();
      return;
    }

    void live.startLiveUploadAndScan({
      file,
      insurerCode: mapInsurerNameToCode(selectedInsurer),
      claimType: 'REIMBURSEMENT',
      isReupload,
    });
  };

  const handleLoadSample = () => {
    pendingAuthFileRef.current = null;
    resetScanSession(false);
    setUploadError(null);
    setDownloadedDocket(false);
    setUsingSample(true);
    setUploadedFileName('Discharge_Summary_Fortis.pdf');
    setUploadedFileSize('2.4 MB (Sample)');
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

  const requestDropWithTerms = (file: File) => {
    reuploadNextRef.current = false;
    if (!hasAcceptedUploadTerms()) {
      setPendingAction({ type: 'file', file });
      setTermsModalOpen(true);
      return;
    }
    handleFileSelect(file);
  };

  const requestSampleWithTerms = (e: React.MouseEvent) => {
    e.stopPropagation();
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
    } else if (action.type === 'file') {
      handleFileSelect(action.file);
    } else if (action.type === 'sample') {
      handleLoadSample();
    }
  };

  const handleReset = () => {
    pendingAuthFileRef.current = null;
    resetScanSession(false);
    setUploadedFileName(null);
    setUploadError(null);
    setDownloadedDocket(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const parsedAmount = Math.max(0, Number(claimAmount) || 0);
  const modalReadinessTier = usingSample
    ? uploadedFileName
      ? 'FIX_FIRST'
      : 'NOT_READY'
    : live.auditSummary?.readinessTier ||
      live.checklist?.readinessTier ||
      (!uploadedFileName ? 'NOT_READY' : 'FIX_FIRST');
  const modalReadinessScore = usingSample
    ? parsedAmount > 500000
      ? 84
      : 88
    : live.auditSummary?.readinessScore ??
      live.checklist?.readinessScore ??
      0;

  const handleDownloadDocket = async () => {
    if (live.claimId && !usingSample) {
      const asset = await live.handleDownloadReport();
      if (asset) {
        setPreviewPdf(asset);
        setDownloadedDocket(true);
      }
      return;
    }

    const reportLines = [
      `Generated: ${new Date().toLocaleString('en-IN')}`,
      `Target Insurer: ${selectedInsurer}`,
      `Estimated Claim Amount: Rs. ${parsedAmount.toLocaleString('en-IN')}`,
      `Audited File: ${uploadedFileName ?? 'Discharge_Summary_Fortis.pdf'} (${uploadedFileSize})`,
      `Readiness Tier: ${modalReadinessTier}`,
      '',
      'KEY AUDIT FINDINGS:',
      '1. [PASS] Hospital Discharge Summary Validated',
      '   Features ICD-10 diagnosis code and treating doctor signature.',
      '2. [ACTION NEEDED] Missing Pharmacy Prescription Link',
      '   Attach doctor consultation notes for medicine bills exceeding Rs. 1,500 to avoid Rs. 4,200 deduction.',
      '',
      'DISCLAIMER:',
      'ClaimSaathi provides advisory checks only and is not responsible if a claim is delayed or rejected.',
    ];

    const asset = downloadPdfFromTextReport(
      `ClaimSaathi-TPA-Docket-${selectedInsurer.replace(/\s+/g, '-')}.pdf`,
      'CLAIMSAATHI - IRDAI TPA CLAIM DOCKET SUMMARY',
      reportLines
    );
    live.setLastDownloadedPdf(asset);
    setPreviewPdf(asset);
    setDownloadedDocket(true);
  };

  const handlePrimaryCanvasAction = () => {
    if (live.scanPhase === 'ready') {
      if (usingSample) {
        live.runSampleOfflineScan();
      } else if (uploadedFile) {
        void live.startLiveUploadAndScan({
          file: uploadedFile,
          insurerCode: mapInsurerNameToCode(selectedInsurer),
          claimType: 'REIMBURSEMENT',
          isReupload: Boolean(live.rejectionBanner && live.claimId && live.docId),
        });
      }
    } else if (live.scanPhase === 'done') {
      void handleDownloadDocket();
    }
  };

  const modalActiveStep = !uploadedFileName
    ? 0
    : live.scanPhase === 'ready'
    ? 1
    : live.scanPhase === 'scanning'
    ? 2
    : 3;

  const displayedZones = usingSample ? MODAL_ZONES : live.liveZones;

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/60 backdrop-blur-xs">
          {/* Shared file input for initial browse & REUPLOAD_REQUIRED */}
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.jpg,.jpeg,.png,.webp"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleFileSelect(file);
              e.target.value = '';
            }}
            className="hidden"
          />

          <motion.div
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 24 }}
            transition={{ duration: 0.2 }}
            className={`relative w-full bg-white rounded-t-2xl sm:rounded-2xl shadow-xl overflow-hidden border border-slate-200 max-h-[92vh] overflow-y-auto transition-all ${
              uploadedFileName ? 'max-w-4xl' : 'max-w-xl'
            }`}
          >
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 bg-white sticky top-0 z-30">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700">
                  <ScanLine className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-heading font-bold text-base leading-tight text-slate-900">
                    Quick Bill Scanner
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Encrypted private storage &amp; PII-masked OCR checks
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close modal"
                className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 sm:p-6 space-y-5">
              <StepProgressStepper steps={MODAL_SCAN_STEPS} activeIndex={modalActiveStep} />

              {!uploadedFileName ? (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold text-slate-700">Insurance Company</label>
                      <select
                        value={selectedInsurer}
                        onChange={(e) => setSelectedInsurer(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 text-xs font-semibold rounded-xl p-3 outline-none focus:ring-2 focus:ring-emerald-600"
                      >
                        {SUPPORTED_INSURERS.map((ins) => (
                          <option key={ins.name} value={ins.name}>{ins.name}</option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold text-slate-700">Estimated Claim Amount (₹)</label>
                      <input
                        type="number"
                        min="0"
                        value={claimAmount}
                        onChange={(e) => setClaimAmount(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 text-xs font-mono font-semibold rounded-xl p-3 outline-none focus:ring-2 focus:ring-emerald-600"
                        placeholder="e.g. 185000"
                      />
                    </div>
                  </div>

                  {/* Upload Zone */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-slate-700">
                        Upload Hospital Discharge Summary / Final Bill
                      </label>
                      <button
                        type="button"
                        onClick={requestSampleWithTerms}
                        className="text-[11px] font-semibold text-emerald-700 hover:underline cursor-pointer"
                      >
                        Load Sample File
                      </button>
                    </div>
                    <div
                      onClick={requestBrowseWithTerms}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        const file = e.dataTransfer.files?.[0];
                        if (file) requestDropWithTerms(file);
                      }}
                      className="border-2 border-dashed border-slate-300 hover:border-emerald-600 hover:bg-emerald-50/20 rounded-2xl p-7 text-center transition-all cursor-pointer"
                    >
                      <div className="space-y-2">
                        <Upload className="w-7 h-7 text-emerald-700 mx-auto" />
                        <p className="text-xs font-semibold text-slate-800">
                          Tap to select photo or PDF, or drag &amp; drop
                        </p>
                        <p className="text-[11px] text-slate-500">
                          JPG, PNG, WEBP, PDF (Max 25MB)
                        </p>
                      </div>
                    </div>
                    {uploadError && (
                      <p className="text-xs font-semibold text-rose-600">{uploadError}</p>
                    )}
                  </div>
                </div>
              ) : (
                /* Document Preview Canvas + Live OCR Findings */
                <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
                  <div className="md:col-span-6">
                    <DocumentScanCanvas
                      compact
                      file={uploadedFile}
                      fileName={uploadedFileName}
                      scanPhase={live.scanPhase}
                      zones={displayedZones}
                      activeZoneId={activeZoneId}
                      onSelectZone={(id) => setActiveZoneId(id)}
                      onPrimaryAction={handlePrimaryCanvasAction}
                      onReplaceFile={handleReset}
                    />
                  </div>

                  <div className="md:col-span-6 space-y-4">
                    <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between gap-2">
                      <div className="text-xs">
                        <p className="font-semibold text-slate-900">{selectedInsurer}</p>
                        <p className="text-slate-500">
                          Bill: ₹{parsedAmount.toLocaleString('en-IN')}
                        </p>
                      </div>
                      <span
                        className={`text-[11px] font-semibold px-2.5 py-1 rounded-full ${
                          live.scanPhase === 'done'
                            ? 'bg-emerald-100 text-emerald-900'
                            : 'bg-white border border-slate-200 text-slate-700'
                        }`}
                      >
                        {live.scanPhase === 'ready'
                          ? 'Ready'
                          : live.scanPhase === 'scanning'
                          ? 'Scanning...'
                          : modalReadinessTier.replace(/_/g, ' ')}
                      </span>
                    </div>

                    {live.scanPhase === 'scanning' && (
                      <TooltipProgressBar
                        percent={live.scanProgress}
                        label="Checking IRDAI compliance"
                        sublabel={live.ocrStatusMessage || 'Verifying fields...'}
                      />
                    )}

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
                        onDownloadReport={() => void handleDownloadDocket()}
                        onDownloadPacket={() => {
                          void live.handleDownloadPacket().then((asset) => {
                            if (asset) setPreviewPdf(asset);
                          });
                        }}
                        onTriggerReupload={triggerReuploadBrowse}
                      />
                    )}

                    {live.scanPhase === 'done' && (
                      <div className="space-y-2.5 text-xs">
                        <ClaimOutcomeCard
                          readinessTier={modalReadinessTier}
                          readinessScore={modalReadinessScore}
                          readinessFactors={
                            live.auditSummary?.readinessFactors || live.checklist?.readinessFactors
                          }
                          policyRiskAlerts={
                            live.auditSummary?.policyRiskAlerts || live.checklist?.policyRiskAlerts
                          }
                          docCount={uploadedFileName ? 1 : 0}
                        />

                        {!usingSample && live.liveChecks.length > 0 ? (
                          live.liveChecks.map((check, idx) => {
                            const checkKey = check.key || check.checkKey || '';
                            const id = check.id || checkKey || check.code || `modal-check-${idx}`;
                            const sev = (check.severity || check.status || 'warning').toLowerCase();
                            const isErr = sev === 'error' || sev === 'failed' || sev === 'missing';
                            const isPass = sev === 'pass' || sev === 'passed' || sev === 'verified';
                            const matchedZone = checkKey
                              ? displayedZones.find((z) => z.checkKey === checkKey)
                              : undefined;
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
                            const title =
                              check.title ||
                              check.label ||
                              CHECK_TITLES[checkKey] ||
                              (checkKey
                                ? checkKey.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
                                : `Check #${idx + 1}`);
                            return (
                              <div
                                key={id}
                                onClick={() => setActiveZoneId(matchedZone?.id || id)}
                                className={`p-3 rounded-xl border flex items-start gap-2 cursor-pointer transition-colors ${
                                  isPass
                                    ? 'bg-emerald-50/70 border-emerald-200'
                                    : isErr
                                    ? 'bg-rose-50 border-rose-200'
                                    : 'bg-amber-50 border-amber-200'
                                }`}
                              >
                                {isPass ? (
                                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                                ) : isErr ? (
                                  <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                                ) : (
                                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                                )}
                                <div>
                                  <p className="font-semibold text-slate-900">
                                    {title}
                                  </p>
                                  <p className="text-slate-600">
                                    {check.reason || check.detail}
                                  </p>
                                </div>
                              </div>
                            );
                          })
                        ) : (
                          usingSample && (
                            <>
                              <div
                                onClick={() => setActiveZoneId('diagnosis')}
                                className={`p-3 rounded-xl border flex items-start gap-2 cursor-pointer transition-colors ${
                                  activeZoneId === 'diagnosis'
                                    ? 'bg-emerald-50 border-emerald-400'
                                    : 'bg-slate-50 border-slate-200'
                                }`}
                              >
                                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                                <div>
                                  <p className="font-semibold text-slate-900">Discharge Summary Validated</p>
                                  <p className="text-slate-600">ICD-10 code and doctor signature detected.</p>
                                </div>
                              </div>

                              <div
                                onClick={() => setActiveZoneId('pharmacy')}
                                className={`p-3 rounded-xl border flex items-start gap-2 cursor-pointer transition-colors ${
                                  activeZoneId === 'pharmacy'
                                    ? 'bg-amber-100/70 border-amber-400'
                                    : 'bg-amber-50 border-amber-200'
                                }`}
                              >
                                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                                <div>
                                  <p className="font-semibold text-amber-950">Missing Pharmacy Prescription Link</p>
                                  <p className="text-amber-900/80">
                                    Attach consultation notes for medicine bills over ₹1,500.
                                  </p>
                                </div>
                              </div>
                            </>
                          )
                        )}

                        {usingSample && (
                          <>
                            {(downloadedDocket || live.lastDownloadedPdf) && (
                              <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]">
                                <span className="font-medium text-emerald-800">PDF report ready.</span>
                                {live.lastDownloadedPdf && (
                                  <button
                                    type="button"
                                    onClick={() => setPreviewPdf(live.lastDownloadedPdf)}
                                    className="font-semibold text-emerald-800 underline cursor-pointer"
                                  >
                                    Preview / Save PDF
                                  </button>
                                )}
                              </div>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleDownloadDocket()}
                              className="w-full py-2.5 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Download TPA Docket</span>
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </motion.div>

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
      )}
    </AnimatePresence>
  );
};
