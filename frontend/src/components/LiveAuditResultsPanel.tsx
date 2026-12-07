import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileWarning,
  Info,
  Loader2,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Stethoscope,
} from 'lucide-react';
import {
  ClaimAuditSummaryDto,
  ClaimDocumentDto,
  ClaimOutcomeType,
} from '../lib/api';
import {
  ClaimQaResponse,
  formatPaiseToInr,
  getSanitizedAuditNumbers,
  recordClaimOutcome,
} from '../lib/claimWorkflow';

interface LiveAuditResultsPanelProps {
  claimId: string | null;
  scanPhase: 'ready' | 'scanning' | 'done';
  ocrStatusMessage: string | null;
  rejectionBanner: string | null;
  scanError: string | null;
  docRecord: ClaimDocumentDto | null;
  auditSummary: ClaimAuditSummaryDto | null;
  confirmed: boolean;
  confirmLoading: boolean;
  reportLoading?: boolean;
  packetLoading: boolean;
  qaQuestion: string;
  qaResponse: ClaimQaResponse | null;
  qaLoading: boolean;
  qaError: string | null;
  onChangeQaQuestion: (val: string) => void;
  onSubmitQa: (e: React.FormEvent) => void;
  onConfirmFlagged: () => void;
  onDownloadReport?: () => void;
  onDownloadPacket: () => void;
  onTriggerReupload: () => void;
}

const humanizeToken = (raw: string): string => {
  if (!raw.includes('_')) return raw;
  const spaced = raw.replace(/_/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

export const LiveAuditResultsPanel: React.FC<LiveAuditResultsPanelProps> = ({
  claimId,
  scanPhase,
  ocrStatusMessage,
  rejectionBanner,
  scanError,
  docRecord,
  auditSummary,
  confirmed,
  confirmLoading,
  reportLoading = false,
  packetLoading,
  qaQuestion,
  qaResponse,
  qaLoading,
  qaError,
  onChangeQaQuestion,
  onSubmitQa,
  onConfirmFlagged,
  onDownloadReport,
  onDownloadPacket,
  onTriggerReupload,
}) => {
  const [selectedOutcome, setSelectedOutcome] = useState<ClaimOutcomeType | ''>('');
  const [reasonCode, setReasonCode] = useState('');
  const [outcomeSaving, setOutcomeSaving] = useState(false);
  const [outcomeSaved, setOutcomeSaved] = useState<ClaimOutcomeType | null>(null);
  const [outcomeError, setOutcomeError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedOutcome('');
    setReasonCode('');
    setOutcomeSaved(null);
    setOutcomeError(null);
  }, [claimId]);

  const handleSaveOutcome = async () => {
    if (!claimId || !selectedOutcome || outcomeSaving) return;
    setOutcomeSaving(true);
    setOutcomeError(null);
    try {
      await recordClaimOutcome(claimId, {
        outcome: selectedOutcome,
        reasonCode: reasonCode.trim() || null,
      });
      setOutcomeSaved(selectedOutcome);
    } catch (err) {
      setOutcomeError(err instanceof Error ? err.message : 'Could not save outcome.');
    } finally {
      setOutcomeSaving(false);
    }
  };

  const extracted = docRecord?.extractedJson;
  const hasExtractedMeta = Boolean(
    extracted?.hospitalName ||
      extracted?.diagnosis ||
      extracted?.aiNotes ||
      (extracted?.aiMissingItems && extracted.aiMissingItems.length > 0)
  );

  const money = auditSummary ? getSanitizedAuditNumbers(auditSummary, docRecord) : null;

  // Flatten and deduplicate backend legibilityAlertsJson (supports alert.reasons[] array)
  const flattenedAlerts: string[] = [];
  if (auditSummary?.legibilityAlertsJson) {
    for (const rawAlert of auditSummary.legibilityAlertsJson) {
      if (typeof rawAlert === 'string') {
        flattenedAlerts.push(rawAlert);
      } else if (Array.isArray(rawAlert.reasons) && rawAlert.reasons.length > 0) {
        for (const r of rawAlert.reasons) {
          const formatted = humanizeToken(r);
          if (formatted && !flattenedAlerts.includes(formatted)) {
            flattenedAlerts.push(formatted);
          }
        }
      } else {
        const single =
          rawAlert.message ||
          rawAlert.reason ||
          (rawAlert.status ? humanizeToken(rawAlert.status) : '');
        if (single && !flattenedAlerts.includes(single)) {
          flattenedAlerts.push(single);
        }
      }
    }
  }

  const hasNonPayables = Boolean(
    auditSummary?.nonPayableItemsJson && auditSummary.nonPayableItemsJson.length > 0
  );
  const hasAlerts = flattenedAlerts.length > 0;

  return (
    <div className="space-y-4">
      {/* Non-Medical / REUPLOAD_REQUIRED Red Rejection Banner */}
      <AnimatePresence>
        {rejectionBanner && (
          <motion.div
            role="alert"
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6 }}
            className="rounded-xl border border-rose-300 bg-rose-50 p-3.5 text-rose-900 space-y-2.5"
          >
            <div className="flex items-start gap-2.5">
              <FileWarning className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div className="min-w-0 space-y-1">
                <p className="text-xs font-bold text-rose-900 uppercase tracking-wide">
                  Re-upload Required
                </p>
                <p className="text-xs text-rose-800 leading-relaxed font-medium">
                  {rejectionBanner}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onTriggerReupload}
              className="inline-flex items-center gap-1.5 bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold px-3.5 py-2 rounded-lg transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Re-upload Document</span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Upload / API Error Banner */}
      {scanError && !rejectionBanner && (
        <motion.div
          role="alert"
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-900 flex items-start gap-2"
        >
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <span>{scanError}</span>
        </motion.div>
      )}

      {/* Non-blocking Live OCR Polling Status */}
      <AnimatePresence>
        {scanPhase === 'scanning' && ocrStatusMessage && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs font-medium text-emerald-900 flex items-center gap-2"
          >
            <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-700 shrink-0" />
            <span>{ocrStatusMessage}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Extracted Hospital / Diagnosis Summary */}
      {scanPhase === 'done' && hasExtractedMeta && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, delay: 0.06 }}
          className="rounded-xl border border-emerald-200/80 bg-emerald-50/50 p-3.5 space-y-2 text-xs"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {extracted?.hospitalName && (
              <div className="flex items-center gap-2 text-slate-800 font-semibold">
                <Building2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                <span className="truncate">Hospital: {extracted.hospitalName}</span>
              </div>
            )}
            {extracted?.diagnosis && (
              <div className="flex items-center gap-2 text-slate-700 font-medium">
                <Stethoscope className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                <span className="truncate">Diagnosis: {extracted.diagnosis}</span>
              </div>
            )}
          </div>

          {extracted?.aiNotes && (
            <p className="text-[11px] text-slate-600 leading-relaxed flex items-start gap-1.5">
              <Info className="w-3.5 h-3.5 text-emerald-700 shrink-0 mt-0.5" />
              <span>{extracted.aiNotes}</span>
            </p>
          )}

          {extracted?.aiMissingItems && extracted.aiMissingItems.length > 0 && (
            <div className="pt-1.5 border-t border-emerald-200/70">
              <p className="text-[11px] font-bold text-amber-900 mb-1">
                Missing / Flagged Items:
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-1 text-[11px] text-amber-900">
                {extracted.aiMissingItems.map((item, idx) => (
                  <p key={`${item}-${idx}`} className="flex items-start gap-1.5">
                    <span className="text-amber-600 mt-0.5">•</span>
                    <span>{item}</span>
                  </p>
                ))}
              </div>
            </div>
          )}
        </motion.div>
      )}

      {/* Backend Financial Audit Summary (4-Column KPI Row on Windows Desktop!) */}
      {scanPhase === 'done' && auditSummary && money && (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, delay: 0.1 }}
          className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 text-xs tabular-nums shadow-2xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
            <span className="font-bold text-slate-900">Claim Audit Payout Breakdown</span>
            <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
              Est. Payable: {formatPaiseToInr(money.estimatedPayablePaise)}
            </span>
          </div>

          {money.wasFilteredFromOcrNoise && (
            <p className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200/80 rounded-lg px-2.5 py-1.5 leading-snug">
              Note: Non-medical numeric fields (phone numbers, PIN codes, Sum Insured) were excluded from the billed sum above.
            </p>
          )}

          {/* Responsive KPI Strip: 2x2 on mobile, 4 columns across on desktop */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px]">
            <motion.div
              whileHover={{ y: -2 }}
              transition={{ type: 'spring', stiffness: 400, damping: 24 }}
              className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 hover:border-slate-300 transition-colors"
            >
              <p className="text-slate-500">Total Billed</p>
              <p className="font-bold text-slate-900 text-sm mt-0.5">
                {formatPaiseToInr(money.totalBilledPaise)}
              </p>
            </motion.div>
            <motion.div
              whileHover={{ y: -2 }}
              transition={{ type: 'spring', stiffness: 400, damping: 24 }}
              className="p-2.5 rounded-xl bg-emerald-50/75 border border-emerald-200/80 hover:border-emerald-300 transition-colors"
            >
              <p className="text-emerald-800">Estimated Payable</p>
              <p className="font-bold text-emerald-800 text-sm mt-0.5">
                {formatPaiseToInr(money.estimatedPayablePaise)}
              </p>
            </motion.div>
            <motion.div
              whileHover={{ y: -2 }}
              transition={{ type: 'spring', stiffness: 400, damping: 24 }}
              className="p-2.5 rounded-xl bg-amber-50/75 border border-amber-200/80 hover:border-amber-300 transition-colors"
            >
              <p className="text-amber-800">Non-Payables Cut</p>
              <p className="font-bold text-amber-900 text-sm mt-0.5">
                - {formatPaiseToInr(money.nonPayableDeductionPaise)}
              </p>
            </motion.div>
            <motion.div
              whileHover={{ y: -2 }}
              transition={{ type: 'spring', stiffness: 400, damping: 24 }}
              className="p-2.5 rounded-xl bg-rose-50/75 border border-rose-200/80 hover:border-rose-300 transition-colors"
            >
              <p className="text-rose-800">Room + Co-pay</p>
              <p className="font-bold text-rose-900 text-sm mt-0.5">
                - {formatPaiseToInr(money.roomRentDeductionPaise + money.copayDeductionPaise)}
              </p>
            </motion.div>
          </div>

          {/* Side-by-side Bento Split on Desktop for Deductions & Alerts */}
          {(hasNonPayables || hasAlerts) && (
            <div
              className={`pt-2 border-t border-slate-100 grid grid-cols-1 ${
                hasNonPayables && hasAlerts ? 'md:grid-cols-2' : ''
              } gap-3 items-start`}
            >
              {hasNonPayables && auditSummary.nonPayableItemsJson && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-bold text-slate-700">Non-Payable Line Items:</p>
                  <div className="space-y-1.5 max-h-44 overflow-y-auto pr-0.5">
                    {auditSummary.nonPayableItemsJson.map((item, idx) => {
                      const titleText =
                        item.description ||
                        item.name ||
                        item.item ||
                        item.category ||
                        'Flagged expense item';
                      const isAiSuggested = item.listNumber === 0;
                      const ruleText = item.matchedRule || item.reason || item.category;

                      return (
                        <div
                          key={`${titleText}-${idx}`}
                          className="text-[11px] text-slate-700 bg-slate-50 border border-slate-200/60 px-2.5 py-2 rounded-lg space-y-0.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900 truncate">
                              {titleText}
                              {item.category && item.description ? ` (${item.category})` : ''}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {isAiSuggested ? (
                                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[9px] font-semibold">
                                  AI-suggested, verify
                                </span>
                              ) : item.listNumber && item.listNumber > 0 ? (
                                <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[9px] font-semibold">
                                  List {item.listNumber}
                                </span>
                              ) : null}
                              <span className="font-mono font-bold text-rose-700">
                                {item.amountPaise !== undefined
                                  ? formatPaiseToInr(item.amountPaise)
                                  : item.amountRupees !== undefined
                                  ? `₹${Math.round(item.amountRupees).toLocaleString('en-IN')}`
                                  : 'Deducted'}
                              </span>
                            </div>
                          </div>
                          {ruleText && (
                            <p className="text-[10px] text-slate-500 leading-snug">{ruleText}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {hasAlerts && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-bold text-amber-900">
                    Document &amp; Legibility Alerts:
                  </p>
                  <div className="rounded-lg bg-amber-50/70 border border-amber-200/70 p-2.5 space-y-1">
                    {flattenedAlerts.map((msg, idx) => (
                      <p key={`${msg}-${idx}`} className="text-[11px] text-amber-900 leading-snug">
                        • {msg}
                      </p>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </motion.div>
      )}

      {/* Action Buttons: Confirm Flagged Details + Download Claim Packet PDF */}
      {scanPhase === 'done' && claimId && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, delay: 0.14 }}
          className="flex flex-wrap gap-2.5"
        >
          <motion.button
            type="button"
            disabled={confirmed || confirmLoading}
            onClick={onConfirmFlagged}
            whileHover={{ y: confirmed ? 0 : -1 }}
            whileTap={{ scale: confirmed ? 1 : 0.985 }}
            className={`flex-1 min-w-[175px] py-2.5 px-3.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              confirmed
                ? 'bg-emerald-100 text-emerald-900 border border-emerald-300 cursor-default'
                : 'bg-white border border-emerald-600 text-emerald-800 hover:bg-emerald-50 shadow-2xs'
            }`}
          >
            {confirmLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
            <span>{confirmed ? 'Flagged Details Confirmed' : 'Confirm Flagged Details'}</span>
          </motion.button>

          {onDownloadReport && (
            <motion.button
              type="button"
              disabled={reportLoading}
              onClick={onDownloadReport}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.985 }}
              className="flex-1 min-w-[175px] py-2.5 px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-sm"
            >
              {reportLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span>Download Audit Report PDF</span>
            </motion.button>
          )}

          <motion.button
            type="button"
            disabled={packetLoading}
            onClick={onDownloadPacket}
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.985 }}
            className="flex-1 min-w-[175px] py-2.5 px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-sm"
          >
            {packetLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>Download Claim Packet PDF</span>
          </motion.button>
        </motion.div>
      )}

      {/* Compact Ask ClaimSaathi AI Q&A Box */}
      {scanPhase === 'done' && claimId && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, delay: 0.18 }}
          className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900">
              <MessageSquare className="w-3.5 h-3.5 text-emerald-700" />
              <span>Ask ClaimSaathi AI</span>
            </span>
            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
              <ShieldCheck className="w-3 h-3" />
              <span>PII-Masked</span>
            </span>
          </div>

          <form onSubmit={onSubmitQa} className="flex gap-2">
            <input
              type="text"
              value={qaQuestion}
              onChange={(e) => onChangeQaQuestion(e.target.value)}
              placeholder="Ask about deductions, co-pay, or missing seals..."
              className="flex-1 bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:ring-2 focus:ring-emerald-600"
            />
            <button
              type="submit"
              disabled={qaLoading || !qaQuestion.trim()}
              aria-label="Send question to ClaimSaathi AI"
              className="px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors shrink-0"
            >
              {qaLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            </button>
          </form>

          {qaError && (
            <p className="text-[11px] font-medium text-rose-700">{qaError}</p>
          )}

          <AnimatePresence>
            {qaResponse && (
              <motion.div
                initial={{ opacity: 0, y: 6, scale: 0.99 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 4 }}
                transition={{ duration: 0.22 }}
                className="rounded-lg bg-white border border-emerald-200/80 p-2.5 space-y-1.5 text-xs text-slate-800"
              >
                <p className="leading-relaxed whitespace-pre-line">
                  {qaResponse.answer
                    .replace(/^#{1,6}\s*/gm, '')
                    .replace(/\*\*(.*?)\*\*/g, '$1')
                    .replace(/^\*\s+/gm, '• ')}
                </p>
                <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500 pt-1 border-t border-slate-100">
                  {typeof qaResponse.maskedPiiCount === 'number' && (
                    <span>{qaResponse.maskedPiiCount} PII fields masked</span>
                  )}
                  {qaResponse.mode && (
                    <span className="bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded font-semibold uppercase">
                      {qaResponse.mode}
                    </span>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      )}

      {/* Optional post-submission insurer outcome tracking (non-PII readiness calibration) */}
      {scanPhase === 'done' && claimId && (
        <div className="rounded-xl border border-slate-200/90 bg-white p-3.5 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
              <ClipboardCheck className="w-3.5 h-3.5 text-emerald-700" />
              <span>Optional: Record Final Insurer Outcome</span>
            </span>
            <span className="text-[10px] text-slate-500">Helps calibrate readiness checks</span>
          </div>

          {outcomeSaved ? (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-2 text-[11px] text-emerald-900">
              <span>
                Recorded outcome: <strong>{outcomeSaved}</strong>
                {reasonCode.trim() ? ` (${reasonCode.trim()})` : ''}. Thank you.
              </span>
              <button
                type="button"
                onClick={() => setOutcomeSaved(null)}
                className="text-emerald-800 underline font-semibold cursor-pointer"
              >
                Update
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="grid grid-cols-4 gap-1.5">
                {(['APPROVED', 'QUERIED', 'PARTIAL', 'REJECTED'] as ClaimOutcomeType[]).map(
                  (choice) => (
                    <button
                      key={choice}
                      type="button"
                      onClick={() => setSelectedOutcome(choice)}
                      className={`py-1.5 px-2 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                        selectedOutcome === choice
                          ? 'bg-emerald-700 text-white border-emerald-700'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {choice}
                    </button>
                  )
                )}
              </div>
              {selectedOutcome && (
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={reasonCode}
                    onChange={(e) => setReasonCode(e.target.value)}
                    placeholder="Optional insurer reason code (e.g., DOC_SIGN_MISSING)"
                    maxLength={120}
                    className="flex-1 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-900 placeholder:text-slate-400 outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                  <button
                    type="button"
                    disabled={outcomeSaving}
                    onClick={() => void handleSaveOutcome()}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer shrink-0"
                  >
                    {outcomeSaving ? 'Saving...' : 'Save'}
                  </button>
                </div>
              )}
              {outcomeError && <p className="text-[11px] text-rose-700">{outcomeError}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
