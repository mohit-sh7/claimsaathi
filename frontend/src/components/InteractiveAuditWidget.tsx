import React, { useEffect, useState } from 'react';
import {
  FileCheck2,
  AlertTriangle,
  ShieldAlert,
  Download,
  Info,
  Building2,
  Upload,
  CheckCircle2,
} from 'lucide-react';
import { INITIAL_CHECKLIST } from '../data/claimData';
import { TooltipProgressBar } from './ScanProgressTracker';
import { ClaimOutcomeCard } from './ClaimOutcomeCard';
import { downloadTextReport } from '../utils/downloadReport';
import {
  AcceptanceBand,
  AcceptanceFactorDto,
  ClaimAuditSummaryDto,
  ClaimChecklistResponseDto,
  InsurerCode,
  apiJson,
  getAuthToken,
} from '../lib/api';
import { formatPaiseToInr, getSanitizedAuditNumbers } from '../lib/claimWorkflow';

interface BackendChecklistRuleDto {
  docType?: string;
  label?: string;
  required?: boolean;
  order?: number;
  requiredKeywords?: string[];
  requireSignature?: boolean;
}

interface BackendChecklistTemplateDto {
  insurerCode?: string;
  insurerName?: string;
  claimType?: string;
  requiredDocsJson?: BackendChecklistRuleDto[];
  items?: Array<{
    id?: string;
    code?: string;
    docType?: string;
    title?: string;
    label?: string;
    subtitle?: string;
    description?: string;
    irdaiTip?: string;
    requiredFor?: string;
  }>;
}

interface PayoutEstimateResultDto {
  totalHospitalBillRupees?: number;
  roomRentProportionateDeductionRupees?: number;
  nonPayableConsumablesRupees?: number;
  copayShareRupees?: number;
  deductibleRupees?: number;
  expectedNetBankCreditRupees?: number;
  proportionateCutRatio?: number;
}

interface InteractiveAuditWidgetProps {
  embedded?: boolean;
  claimId?: string | null;
  insurerCode?: InsurerCode;
  checklistOverride?: ClaimChecklistResponseDto | null;
  auditSummaryOverride?: ClaimAuditSummaryDto | null;
  onSelectUploadDocType?: (docType: string) => void;
}

const ROOM_ESTIMATE_PARAMS: Record<
  'shared_twin' | 'single_private' | 'deluxe_suite',
  { label: string; dailyRentRupees: number; dailyCapRupees: number; copayPct: number }
> = {
  shared_twin: {
    label: 'Shared / Twin Sharing Room',
    dailyRentRupees: 3500,
    dailyCapRupees: 5000,
    copayPct: 0,
  },
  single_private: {
    label: 'Single Private AC Room',
    dailyRentRupees: 5000,
    dailyCapRupees: 5000,
    copayPct: 0,
  },
  deluxe_suite: {
    label: 'Deluxe Suite / Executive Room',
    dailyRentRupees: 10000,
    dailyCapRupees: 5000,
    copayPct: 0,
  },
};

export const InteractiveAuditWidget: React.FC<InteractiveAuditWidgetProps> = ({
  embedded = false,
  claimId = null,
  insurerCode = 'STAR_HEALTH',
  checklistOverride = null,
  auditSummaryOverride = null,
  onSelectUploadDocType,
}) => {
  const [claimType, setClaimType] = useState<'cashless' | 'reimbursement'>('reimbursement');
  const [estimatedBill, setEstimatedBill] = useState<number>(150000);
  const [roomCategory, setRoomCategory] = useState<'single_private' | 'shared_twin' | 'deluxe_suite'>('single_private');
  const [expandedTipId, setExpandedTipId] = useState<string | null>(null);
  const [downloadedNotice, setDownloadedNotice] = useState<boolean>(false);
  const [remoteChecklist, setRemoteChecklist] = useState<ClaimChecklistResponseDto | null>(null);
  const [remoteAudit, setRemoteAudit] = useState<ClaimAuditSummaryDto | null>(null);
  const [templateItems, setTemplateItems] = useState<typeof INITIAL_CHECKLIST | null>(null);
  const [templateInsurerLabel, setTemplateInsurerLabel] = useState<string>('');
  const [payoutEstimate, setPayoutEstimate] = useState<PayoutEstimateResultDto | null>(null);
  // Start with 0 checked so readiness is never pre-faked before user interaction or document scan
  const [checkedDocs, setCheckedDocs] = useState<Record<string, boolean>>({});

  // Fetch insurer checklist template rules from GET /api/checklists (uses requiredDocsJson)
  useEffect(() => {
    let cancelled = false;
    apiJson<{
      checklists?: BackendChecklistTemplateDto[];
    }>('/api/checklists', {}, { skipUnauthorizedCallback: true })
      .then((res) => {
        if (cancelled) return;
        const targetType = claimType.toUpperCase();
        const matchedList =
          res.checklists?.find(
            (c) =>
              c.insurerCode?.toUpperCase() === insurerCode.toUpperCase() &&
              c.claimType?.toUpperCase() === targetType
          ) ||
          res.checklists?.find((c) => c.insurerCode?.toUpperCase() === insurerCode.toUpperCase()) ||
          res.checklists?.[0];

        if (matchedList?.insurerName) {
          setTemplateInsurerLabel(matchedList.insurerName);
        }

        const requiredRules = matchedList?.requiredDocsJson;
        if (Array.isArray(requiredRules) && requiredRules.length > 0) {
          const sorted = [...requiredRules].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
          setTemplateItems(
            sorted.map((rule, idx) => {
              const keywords = Array.isArray(rule.requiredKeywords) ? rule.requiredKeywords : [];
              const sigText = rule.requireSignature ? 'Requires hospital seal/doctor signature.' : '';
              return {
                id: rule.docType || `rule-${idx}`,
                title: rule.label || rule.docType || `Document #${idx + 1}`,
                subtitle:
                  keywords.length > 0
                    ? `Mandatory checks: ${keywords.slice(0, 4).join(', ')}`
                    : rule.required
                    ? 'Mandatory insurer checklist document'
                    : 'Optional supporting document',
                irdaiTip:
                  [
                    rule.required ? 'Required for settlement under insurer & IRDAI norms.' : 'Recommended if applicable.',
                    sigText,
                  ]
                    .filter(Boolean)
                    .join(' '),
                requiredFor: claimType,
              };
            })
          );
          return;
        }

        const legacyItems = matchedList?.items;
        if (Array.isArray(legacyItems) && legacyItems.length > 0) {
          setTemplateItems(
            legacyItems.map((item, idx) => ({
              id: item.docType || item.id || item.code || `api-doc-${idx}`,
              title: item.title || item.label || item.code || `Document #${idx + 1}`,
              subtitle: item.subtitle || item.description || 'Mandatory IRDAI claim document',
              irdaiTip: item.irdaiTip || 'Verify hospital stamp, date, and patient details match.',
              requiredFor:
                item.requiredFor === 'cashless' || item.requiredFor === 'reimbursement'
                  ? item.requiredFor
                  : 'both',
            }))
          );
        }
      })
      .catch(() => {
        // Silent fallback to INITIAL_CHECKLIST only if backend is unreachable
      });

    return () => {
      cancelled = true;
    };
  }, [insurerCode, claimType]);

  // Fetch claim-specific live checklist + audit when an active claim exists
  useEffect(() => {
    if (checklistOverride) {
      setRemoteChecklist(checklistOverride);
    }
    if (auditSummaryOverride) {
      setRemoteAudit(auditSummaryOverride);
    }
    if (!claimId || !getAuthToken()) {
      if (!checklistOverride) setRemoteChecklist(null);
      if (!auditSummaryOverride) setRemoteAudit(null);
      return;
    }

    let cancelled = false;
    if (!checklistOverride) {
      apiJson<ClaimChecklistResponseDto>(`/api/claims/${encodeURIComponent(claimId)}/checklist`)
        .then((res) => {
          if (!cancelled) setRemoteChecklist(res);
        })
        .catch(() => {});
    }
    if (!auditSummaryOverride) {
      apiJson<{ audit?: ClaimAuditSummaryDto }>(`/api/claims/${encodeURIComponent(claimId)}/audit`)
        .then((res) => {
          if (!cancelled && res.audit) setRemoteAudit(res.audit);
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
    };
  }, [claimId, checklistOverride, auditSummaryOverride]);

  const backendItems = remoteChecklist?.items || remoteChecklist?.checklist || [];
  const hasLiveBackendChecklist = Boolean(remoteChecklist && backendItems.length > 0);

  // Fetch real deterministic payout & deduction estimate from backend when in self-check mode
  useEffect(() => {
    if (hasLiveBackendChecklist) return;
    let cancelled = false;
    const roomCfg = ROOM_ESTIMATE_PARAMS[roomCategory];
    const timer = window.setTimeout(() => {
      apiJson<PayoutEstimateResultDto>(
        '/api/payout-estimate',
        {
          method: 'POST',
          body: JSON.stringify({
            totalHospitalBillRupees: estimatedBill,
            sumInsuredRupees: 500000,
            policyRoomCapPerDayRupees: roomCfg.dailyCapRupees,
            actualRoomRentPerDayRupees: roomCfg.dailyRentRupees,
            hospitalStayDays: 4,
            copayPct: roomCfg.copayPct,
            consumablesRupees: 0,
            deductibleRupees: 0,
          }),
        },
        { skipUnauthorizedCallback: true }
      )
        .then((res) => {
          if (!cancelled) setPayoutEstimate(res);
        })
        .catch(() => {
          if (!cancelled) setPayoutEstimate(null);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [hasLiveBackendChecklist, estimatedBill, roomCategory]);

  const toggleDoc = (id: string) => {
    setCheckedDocs((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const baseChecklist = templateItems || INITIAL_CHECKLIST;
  const relevantDocs = baseChecklist.filter(
    (doc) => doc.requiredFor === 'both' || doc.requiredFor === claimType
  );

  const totalRequired = hasLiveBackendChecklist
    ? remoteChecklist?.requiredTotal ?? backendItems.length
    : relevantDocs.length;
  const totalChecked = hasLiveBackendChecklist
    ? remoteChecklist?.requiredPassed ?? backendItems.filter((d) => d.status === 'PASSED').length
    : relevantDocs.filter((d) => checkedDocs[d.id]).length;
  const allChecked = totalChecked === totalRequired && totalRequired > 0;

  // Consistent Document Readiness % (used by both the Ring and Checklist Completeness Bar)
  const readinessPct = hasLiveBackendChecklist && typeof remoteChecklist?.readinessPct === 'number'
    ? Math.max(0, Math.min(100, Math.round(remoteChecklist.readinessPct)))
    : totalRequired > 0
    ? Math.round((totalChecked / totalRequired) * 100)
    : 0;

  // Acceptance Possibility % (max 99%, strictly separate metric shown in Claim Outcome Card)
  const roomCapCut =
    payoutEstimate?.roomRentProportionateDeductionRupees ??
    (roomCategory === 'deluxe_suite' ? Math.round(estimatedBill * 0.5) : 0);
  const roomPenaltyPct = roomCategory === 'deluxe_suite' ? 12 : 0;

  const localAcceptanceChance =
    totalChecked === 0
      ? 0
      : Math.min(99, Math.max(0, Math.round(readinessPct * 0.99) - roomPenaltyPct));

  const acceptanceChance = hasLiveBackendChecklist
    ? typeof remoteChecklist?.acceptancePossibilityPct === 'number'
      ? totalChecked === 0 && remoteChecklist.acceptancePossibilityPct <= 0
        ? 0
        : Math.min(99, Math.max(0, Math.round(remoteChecklist.acceptancePossibilityPct)))
      : 0
    : localAcceptanceChance;

  const rejectionChance = 100 - acceptanceChance;

  const computedBand: AcceptanceBand | undefined =
    remoteChecklist?.acceptanceBand ||
    (acceptanceChance === 0
      ? 'NOT_READY'
      : acceptanceChance >= 80
      ? 'HIGH'
      : acceptanceChance >= 50
      ? 'MODERATE'
      : 'LOW');

  const localFactors: AcceptanceFactorDto[] = [];
  if (!hasLiveBackendChecklist) {
    if (totalChecked === 0) {
      localFactors.push({
        factor: 'Documents not yet verified',
        impactPct: -100,
        reason: 'Check off documents you hold or upload your bill for automated OCR verification.',
      });
    } else if (totalChecked < totalRequired) {
      localFactors.push({
        factor: `${totalRequired - totalChecked} required document(s) pending`,
        impactPct: -(100 - readinessPct),
        reason: 'Attach all mandatory documents to avoid TPA query delays.',
      });
    }
    if (roomCategory === 'deluxe_suite') {
      localFactors.push({
        factor: 'Room rent above ₹5,000/day cap',
        impactPct: -roomPenaltyPct,
        reason: 'Room upgrades above typical 1% Sum Insured cap can trigger proportionate deduction.',
      });
    }
  }

  let riskLevel: 'Low' | 'Medium' | 'High' = 'High';
  let riskColor = 'text-rose-700 bg-rose-50 border-rose-200';
  if (readinessPct === 0) {
    riskLevel = 'High';
    riskColor = 'text-rose-700 bg-rose-50 border-rose-200';
  } else if (acceptanceChance >= 80) {
    riskLevel = 'Low';
    riskColor = 'text-emerald-800 bg-emerald-50 border-emerald-200';
  } else if (acceptanceChance >= 50) {
    riskLevel = 'Medium';
    riskColor = 'text-amber-800 bg-amber-50 border-amber-200';
  }

  // Real audit deductions when live claim exists, or backend payout-estimate room deduction when self-checking
  const liveNumbers = remoteAudit ? getSanitizedAuditNumbers(remoteAudit, null) : null;
  const liveDeductionRupees = liveNumbers
    ? Math.round(
        (liveNumbers.nonPayableDeductionPaise +
          liveNumbers.roomRentDeductionPaise +
          liveNumbers.copayDeductionPaise) /
          100
      )
    : 0;
  const estimatedDeductionRupees = hasLiveBackendChecklist ? liveDeductionRupees : Math.round(roomCapCut);

  const handleToggleAll = () => {
    if (hasLiveBackendChecklist) return;
    const nextState: Record<string, boolean> = {};
    relevantDocs.forEach((doc) => {
      nextState[doc.id] = !allChecked;
    });
    setCheckedDocs((prev) => ({ ...prev, ...nextState }));
  };

  const handleDownloadChecklist = () => {
    const roomLabel = ROOM_ESTIMATE_PARAMS[roomCategory].label;
    const docLines = hasLiveBackendChecklist
      ? backendItems.map((item) => {
          const extras = [
            item.missingKeywords?.length ? `Missing keywords: ${item.missingKeywords.join(', ')}` : '',
            item.aiMissingItems?.length ? `Flagged: ${item.aiMissingItems.join(', ')}` : '',
          ]
            .filter(Boolean)
            .join(' | ');
          return `[${item.status}] ${item.title}${extras ? `\n           ${extras}` : ''}`;
        })
      : relevantDocs.map((doc) => {
          const status = checkedDocs[doc.id] ? '[READY]  ' : '[MISSING]';
          return `${status} ${doc.title}\n           Note: ${doc.irdaiTip}`;
        });

    const lines = [
      'CLAIMSAATHI - IRDAI CLAIM AUDIT CHECKLIST REPORT',
      '================================================',
      `Generated: ${new Date().toLocaleString('en-IN')}`,
      `Insurer: ${templateInsurerLabel || insurerCode.replace(/_/g, ' ')}`,
      `Mode: ${hasLiveBackendChecklist ? 'Live Verified Claim Checklist' : 'Pre-Submission Self-Check'}`,
      `Claim Type: ${claimType === 'cashless' ? 'Cashless Approval' : 'Reimbursement Claim'}`,
      !hasLiveBackendChecklist ? `Estimated Bill: INR ${estimatedBill.toLocaleString('en-IN')}` : '',
      !hasLiveBackendChecklist ? `Room Category: ${roomLabel}` : '',
      `Checklist Readiness: ${readinessPct}% (${totalChecked} of ${totalRequired} documents ready)`,
      `Estimated Acceptance Chance: ${acceptanceChance}% (Rejection Risk: ${rejectionChance}%)`,
      estimatedDeductionRupees > 0
        ? `Estimated Deduction Impact: INR ${estimatedDeductionRupees.toLocaleString('en-IN')}`
        : '',
      '',
      'DOCUMENT CHECKLIST:',
      ...docLines,
      '',
      'IRDAI Reminder: Insurers must settle claims within 30 days of complete document receipt (IRDAI Master Circular 2024).',
    ];

    downloadTextReport(`ClaimSaathi-${claimType}-Checklist.txt`, lines.filter(Boolean).join('\n'));
    setDownloadedNotice(true);
    setTimeout(() => setDownloadedNotice(false), 3500);
  };

  const ringRadius = 42;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - readinessPct / 100);
  const ringStrokeColor =
    readinessPct >= 85 ? '#059669' : readinessPct >= 50 ? '#D97706' : readinessPct > 0 ? '#E11D48' : '#94A3B8';

  const progressTone: 'emerald' | 'amber' | 'rose' | 'slate' =
    readinessPct === 0 ? 'slate' : readinessPct >= 85 ? 'emerald' : readinessPct >= 50 ? 'amber' : 'rose';

  const content = (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
      {!embedded && (
        <div className="max-w-2xl space-y-2">
          <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wider">
            Document Checklist
          </p>
          <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 font-heading tracking-tight">
            Check claim readiness before you submit
          </h2>
        </div>
      )}

      {/* Mobile Readiness Summary Banner */}
      <div className="lg:hidden bg-white rounded-2xl border border-slate-200 p-4 space-y-3 shadow-2xs">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
              Checklist Readiness ({totalChecked}/{totalRequired})
            </p>
            <p className="text-sm font-bold text-slate-900 tabular-nums">
              <span className="text-emerald-700">{readinessPct}% Complete</span>
              {acceptanceChance > 0 && (
                <>
                  {' · '}
                  <span className="text-slate-700">{acceptanceChance}% Acceptance</span>
                </>
              )}
            </p>
          </div>
          <span className={`text-xs font-semibold px-3 py-1 rounded-full border ${riskColor}`}>
            {riskLevel} Risk
          </span>
        </div>
        <TooltipProgressBar percent={readinessPct} tone={progressTone} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Panel: Mode Header & Checklist */}
        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200/90 p-5 sm:p-6 shadow-xs space-y-5">
          {/* Source Banner */}
          <div
            className={`flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border text-xs ${
              hasLiveBackendChecklist
                ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            <div className="flex items-center gap-2 font-semibold">
              {hasLiveBackendChecklist ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              ) : (
                <Info className="w-4 h-4 text-slate-500 shrink-0" />
              )}
              <span>
                {hasLiveBackendChecklist
                  ? `Live OCR Claim Checklist (${templateInsurerLabel || insurerCode.replace(/_/g, ' ')})`
                  : `Pre-Submission Checklist (${templateInsurerLabel || insurerCode.replace(/_/g, ' ')})`}
              </span>
            </div>
            {!hasLiveBackendChecklist && onSelectUploadDocType && (
              <button
                type="button"
                onClick={() => onSelectUploadDocType('')}
                className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:underline cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload Bill for Auto-Check</span>
              </button>
            )}
          </div>

          {!hasLiveBackendChecklist && (
            <>
              {/* Claim Type Segmented Tabs */}
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl border border-slate-200/60">
                <button
                  type="button"
                  onClick={() => setClaimType('reimbursement')}
                  className={`py-2.5 px-3 rounded-lg font-semibold text-xs sm:text-sm transition-colors cursor-pointer ${
                    claimType === 'reimbursement'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Reimbursement
                </button>
                <button
                  type="button"
                  onClick={() => setClaimType('cashless')}
                  className={`py-2.5 px-3 rounded-lg font-semibold text-xs sm:text-sm transition-colors cursor-pointer ${
                    claimType === 'cashless'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Cashless
                </button>
              </div>

              {/* Bill Amount & Room Category (evaluated against backend /api/claims/payout-estimate) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <div className="flex justify-between items-center text-xs">
                    <span className="font-semibold text-slate-700">Estimated Bill</span>
                    <span className="font-mono font-bold text-slate-900 tabular-nums">
                      ₹{estimatedBill.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <input
                    type="range"
                    min="25000"
                    max="1000000"
                    step="25000"
                    value={estimatedBill}
                    onChange={(e) => setEstimatedBill(Number(e.target.value))}
                    style={{
                      background: `linear-gradient(to right, #047857 0%, #047857 ${((estimatedBill - 25000) / (1000000 - 25000)) * 100}%, #E2E8F0 ${((estimatedBill - 25000) / (1000000 - 25000)) * 100}%, #E2E8F0 100%)`,
                    }}
                    className="w-full claim-slider cursor-pointer"
                  />
                  <div className="flex items-center gap-1.5">
                    {[
                      { label: '₹50K', value: 50000 },
                      { label: '₹1.5L', value: 150000 },
                      { label: '₹3L', value: 300000 },
                      { label: '₹5L', value: 500000 },
                    ].map((preset) => (
                      <button
                        key={preset.value}
                        type="button"
                        onClick={() => setEstimatedBill(preset.value)}
                        className={`flex-1 py-1 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer ${
                          estimatedBill === preset.value
                            ? 'bg-emerald-700 text-white border-emerald-700'
                            : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-emerald-50'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">
                    Room Category (vs ₹5,000/day cap)
                  </label>
                  <select
                    value={roomCategory}
                    onChange={(e) =>
                      setRoomCategory(e.target.value as 'single_private' | 'shared_twin' | 'deluxe_suite')
                    }
                    className="w-full bg-slate-50 border border-slate-200 text-xs font-medium rounded-xl p-2.5 text-slate-800 focus:ring-2 focus:ring-emerald-600 outline-none"
                  >
                    <option value="shared_twin">Shared / Twin Sharing (₹3,500/day)</option>
                    <option value="single_private">Single Private AC (₹5,000/day)</option>
                    <option value="deluxe_suite">Deluxe Suite (₹10,000/day)</option>
                  </select>
                </div>
              </div>
            </>
          )}

          {/* Checklist Rows */}
          <div className="space-y-2.5 pt-1">
            <div className="flex justify-between items-center">
              <span className="text-xs font-semibold text-slate-700">
                {hasLiveBackendChecklist
                  ? `Verified Documents (${totalChecked}/${totalRequired})`
                  : `Available Documents (${totalChecked}/${totalRequired})`}
              </span>
              {!hasLiveBackendChecklist && (
                <button
                  type="button"
                  onClick={handleToggleAll}
                  className="text-xs font-semibold text-emerald-700 hover:underline cursor-pointer"
                >
                  {allChecked ? 'Clear All' : 'Check All'}
                </button>
              )}
            </div>

            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {hasLiveBackendChecklist
                ? backendItems.map((item, idx) => {
                    const itemId = item.id || item.code || item.docType || `live-item-${idx}`;
                    const isPassed = item.status === 'PASSED';
                    const isAction = item.status === 'ACTION_REQUIRED';
                    const isProcessing = item.status === 'PROCESSING';
                    const badgeClass = isPassed
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      : isAction
                      ? 'bg-amber-50 text-amber-800 border border-amber-200'
                      : isProcessing
                      ? 'bg-slate-100 text-slate-700 border border-slate-200'
                      : 'bg-rose-50 text-rose-700 border border-rose-200';

                    return (
                      <div key={itemId} className="p-3.5 bg-white space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs sm:text-sm font-semibold text-slate-900">
                              {item.title ||
                                item.label ||
                                (item.docType
                                  ? item.docType
                                      .replace(/_/g, ' ')
                                      .replace(/\b\w/g, (c) => c.toUpperCase())
                                  : `Document #${idx + 1}`)}
                            </p>
                            <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                              {item.subtitle ||
                                item.description ||
                                item.aiNotes ||
                                (item.hospitalName
                                  ? `Detected hospital: ${item.hospitalName}`
                                  : item.required === false
                                  ? 'Optional supporting document'
                                  : 'Mandatory insurer checklist document')}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {item.required === false && (
                              <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                Optional
                              </span>
                            )}
                            {onSelectUploadDocType && !isPassed && !isProcessing && item.docType && (
                              <button
                                type="button"
                                onClick={() => onSelectUploadDocType(item.docType || '')}
                                className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white cursor-pointer"
                              >
                                {item.status === 'MISSING' ? 'Upload' : 'Re-upload'}
                              </button>
                            )}
                            <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${badgeClass}`}>
                              {item.status}
                            </span>
                          </div>
                        </div>
                        {item.missingKeywords && item.missingKeywords.length > 0 && (
                          <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200/70 rounded-lg px-2.5 py-1">
                            Missing keywords: {item.missingKeywords.join(', ')}
                          </p>
                        )}
                        {item.aiMissingItems && item.aiMissingItems.length > 0 && (
                          <p className="text-[11px] text-rose-800 bg-rose-50 border border-rose-200/70 rounded-lg px-2.5 py-1">
                            Flagged items: {item.aiMissingItems.join(', ')}
                          </p>
                        )}
                      </div>
                    );
                  })
                : relevantDocs.map((doc) => {
                    const isChecked = !!checkedDocs[doc.id];
                    const isTipOpen = expandedTipId === doc.id;
                    return (
                      <div
                        key={doc.id}
                        className={`p-3.5 transition-colors ${isChecked ? 'bg-white' : 'bg-slate-50/70'}`}
                      >
                        <div className="flex items-start gap-3">
                          <input
                            id={`doc-${doc.id}`}
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleDoc(doc.id)}
                            className="mt-0.5 w-4 h-4 accent-emerald-700 rounded cursor-pointer shrink-0"
                          />
                          <label htmlFor={`doc-${doc.id}`} className="flex-1 min-w-0 cursor-pointer">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs sm:text-sm font-semibold text-slate-900">
                                {doc.title}
                              </span>
                              <span
                                className={`text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                                  isChecked
                                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                    : 'bg-slate-100 text-slate-600 border border-slate-200'
                                }`}
                              >
                                {isChecked ? 'Ready' : 'Pending'}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                              {doc.subtitle}
                            </p>
                          </label>
                          <button
                            type="button"
                            onClick={() => setExpandedTipId(isTipOpen ? null : doc.id)}
                            aria-label={`IRDAI guideline for ${doc.title}`}
                            title="View IRDAI guideline"
                            className={`p-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
                              isTipOpen
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'text-slate-400 hover:text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            <Info className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {isTipOpen && (
                          <div className="mt-2.5 ml-7 text-[11px] text-emerald-900 bg-emerald-50 border border-emerald-200/70 rounded-lg px-3 py-2">
                            {doc.irdaiTip}
                          </div>
                        )}
                      </div>
                    );
                  })}
            </div>
          </div>
        </div>

        {/* Right Panel: Consistent Readiness & Acceptance Summary */}
        <div className="lg:col-span-5 lg:sticky lg:top-6 bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <FileCheck2 className="w-4 h-4 text-emerald-700" />
              <h3 className="font-semibold text-sm text-slate-900">Readiness Summary</h3>
            </div>
            <span className={`text-xs font-semibold px-2.5 py-0.5 rounded-full border ${riskColor}`}>
              {riskLevel} Risk
            </span>
          </div>

          {remoteChecklist?.hospitalName && (
            <div className="flex items-center gap-2 text-xs font-medium text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
              <Building2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
              <span className="truncate">Hospital: {remoteChecklist.hospitalName}</span>
            </div>
          )}

          {/* Checklist Readiness Card (Ring and Progress Bar strictly aligned to readinessPct) */}
          <div className="bg-slate-50/80 rounded-xl p-4 border border-slate-200/70 space-y-3">
            <div className="flex items-center gap-4">
              <div className="relative w-20 h-20 shrink-0 flex items-center justify-center">
                <svg className="w-20 h-20 -rotate-90" viewBox="0 0 100 100" aria-hidden="true">
                  <circle
                    cx="50"
                    cy="50"
                    r={ringRadius}
                    fill="none"
                    stroke="#E2E8F0"
                    strokeWidth="8"
                  />
                  <circle
                    cx="50"
                    cy="50"
                    r={ringRadius}
                    fill="none"
                    stroke={ringStrokeColor}
                    strokeWidth="8"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={ringOffset}
                    className="transition-all duration-500 ease-out"
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center font-heading tabular-nums">
                  <span className="text-lg font-bold text-slate-900">{readinessPct}%</span>
                </div>
              </div>
              <div className="space-y-1">
                <p className="text-xs font-semibold text-slate-900">
                  {totalChecked} of {totalRequired} documents ready
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {readinessPct === 100
                    ? 'All required documents attached. Ready for final audit.'
                    : readinessPct === 0
                    ? hasLiveBackendChecklist
                      ? 'Upload required documents to verify claim readiness.'
                      : 'Check the documents you hold or upload your bill to start.'
                    : 'Missing documents can delay TPA settlement by 10–14 days.'}
                </p>
              </div>
            </div>

            <TooltipProgressBar
              percent={readinessPct}
              label="Checklist Completeness"
              sublabel={`${totalChecked}/${totalRequired} docs ready`}
              tone={progressTone}
            />
          </div>

          <ClaimOutcomeCard
            rawAcceptanceScore={acceptanceChance}
            acceptanceBand={computedBand}
            acceptanceFactors={remoteChecklist?.acceptanceFactors || localFactors}
            docCount={totalChecked}
          />

          {remoteChecklist?.aiMissingItems && remoteChecklist.aiMissingItems.length > 0 && (
            <div className="p-3.5 bg-rose-50 border border-rose-200/80 rounded-xl space-y-1 text-xs text-rose-900">
              <p className="font-semibold">AI Flagged Missing Details</p>
              <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                {remoteChecklist.aiMissingItems.map((item, idx) => (
                  <li key={`${item}-${idx}`}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Real deterministic audit payout / room cap deduction summary */}
          {hasLiveBackendChecklist && liveNumbers ? (
            <div className="p-3.5 bg-emerald-50/70 border border-emerald-200/80 rounded-xl space-y-1.5 text-xs">
              <div className="flex justify-between font-semibold text-slate-900">
                <span>Scanned Billed Total</span>
                <span className="tabular-nums">{formatPaiseToInr(liveNumbers.totalBilledPaise)}</span>
              </div>
              <div className="flex justify-between text-emerald-800 font-semibold">
                <span>Estimated Payable</span>
                <span className="tabular-nums">{formatPaiseToInr(liveNumbers.estimatedPayablePaise)}</span>
              </div>
              {estimatedDeductionRupees > 0 && (
                <div className="flex justify-between text-amber-800 pt-1 border-t border-emerald-200/70">
                  <span>IRDAI Rules &amp; Cap Deductions</span>
                  <span className="tabular-nums font-semibold">
                    -₹{estimatedDeductionRupees.toLocaleString('en-IN')}
                  </span>
                </div>
              )}
            </div>
          ) : (
            roomCategory === 'deluxe_suite' && (
              <div className="p-3.5 bg-rose-50 border border-rose-200/80 rounded-xl text-xs text-rose-900 space-y-1">
                <p className="font-semibold flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                  <span>
                    Proportionate Room Cut Estimate:{' '}
                    {estimatedDeductionRupees > 0
                      ? `₹${estimatedDeductionRupees.toLocaleString('en-IN')}`
                      : 'Applicable'}
                  </span>
                </p>
                <p className="text-[11px] leading-relaxed text-rose-800">
                  Calculated via IRDAI rules engine for a ₹10,000/day suite under a 1% (₹5,000/day) room rent limit on a ₹5L policy.
                </p>
              </div>
            )
          )}

          <div className="space-y-2">
            <button
              type="button"
              onClick={handleDownloadChecklist}
              className="w-full bg-emerald-700 hover:bg-emerald-800 text-white font-semibold py-3 px-4 rounded-xl transition-colors flex items-center justify-center gap-2 text-xs sm:text-sm cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Download Checklist Report</span>
            </button>
            {downloadedNotice && (
              <p className="text-[11px] text-center font-medium text-emerald-700">
                Checklist report downloaded.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <section id="audit-widget" className="scroll-mt-20 py-14 sm:py-16 bg-[#F4FBF7]">
      {content}
    </section>
  );
};
