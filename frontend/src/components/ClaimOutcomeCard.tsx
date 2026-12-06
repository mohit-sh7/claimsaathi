import React from 'react';
import { motion } from 'motion/react';
import { CheckCircle2, AlertTriangle, Info, ShieldAlert, XCircle } from 'lucide-react';
import { PolicyRiskAlertDto, ReadinessFactorDto, ReadinessTier } from '../lib/api';

interface ClaimOutcomeCardProps {
  readinessTier?: ReadinessTier;
  /** @deprecated Transitional readiness indicator (0-100); never represents approval probability. */
  readinessScore?: number;
  subtitle?: string;
  readinessFactors?: ReadinessFactorDto[];
  policyRiskAlerts?: PolicyRiskAlertDto[];
  docCount?: number;
}

const TIER_META: Record<
  ReadinessTier,
  { label: string; summary: string; badgeStyle: string; borderStyle: string }
> = {
  READY: {
    label: 'Ready to Submit',
    summary: 'No documentation blockers or missing required items detected.',
    badgeStyle: 'bg-emerald-100 text-emerald-900 border-emerald-300',
    borderStyle: 'border-emerald-200/90',
  },
  FIX_FIRST: {
    label: 'Fix Issues First',
    summary: 'Resolve the flagged blockers or verification warnings before filing.',
    badgeStyle: 'bg-amber-100 text-amber-900 border-amber-300',
    borderStyle: 'border-amber-200/90',
  },
  NOT_READY: {
    label: 'Not Ready',
    summary: 'Critical documentation gaps prevent pre-submission readiness.',
    badgeStyle: 'bg-rose-100 text-rose-900 border-rose-300',
    borderStyle: 'border-rose-200/90',
  },
};

export const ClaimOutcomeCard: React.FC<ClaimOutcomeCardProps> = ({
  readinessTier,
  readinessScore,
  subtitle,
  readinessFactors,
  policyRiskAlerts,
  docCount,
}) => {
  const effectiveTier: ReadinessTier =
    docCount === 0 ? 'NOT_READY' : readinessTier || 'FIX_FIRST';
  const tierMeta = TIER_META[effectiveTier];
  const factors = readinessFactors ?? [];
  const blockers = factors.filter((f) => f.severity === 'blocker');
  const warnings = factors.filter((f) => f.severity === 'warning');
  const risks = policyRiskAlerts ?? [];

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, ease: 'easeOut' }}
      className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-slate-900 uppercase tracking-wider">
          Document Readiness Tier
        </span>
        <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${tierMeta.badgeStyle}`}>
          {tierMeta.label}
        </span>
      </div>

      {/* Tier summary + Blocker / Warning counts */}
      <div className={`rounded-xl bg-white border ${tierMeta.borderStyle} p-3 space-y-2 shadow-2xs`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
            {effectiveTier === 'READY' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : effectiveTier === 'FIX_FIRST' ? (
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            ) : (
              <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{tierMeta.label}</span>
          </div>
          {typeof readinessScore === 'number' && docCount !== 0 && (
            <span className="text-[11px] font-mono font-semibold text-slate-500">
              Readiness index: {Math.max(0, Math.min(100, Math.round(readinessScore)))}/100
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2 tabular-nums text-[11px]">
          <div className="rounded-lg bg-rose-50/70 border border-rose-200/70 px-2.5 py-1.5 flex items-center justify-between">
            <span className="font-semibold text-rose-900">Hard Blockers</span>
            <span className="font-bold text-rose-700">{blockers.length}</span>
          </div>
          <div className="rounded-lg bg-amber-50/70 border border-amber-200/70 px-2.5 py-1.5 flex items-center justify-between">
            <span className="font-semibold text-amber-900">Warnings</span>
            <span className="font-bold text-amber-700">{warnings.length}</span>
          </div>
        </div>

        <p className="text-[11px] text-slate-500 leading-snug flex items-start gap-1.5">
          <Info className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
          <span>
            {subtitle ??
              `${tierMeta.summary} Final claim admissibility rests with your insurer & TPA medical review.`}
          </span>
        </p>
      </div>

      {/* Blockers & Warnings with How-to-Fix */}
      {factors.length > 0 && (
        <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-600">
            Readiness Blockers &amp; Warnings
          </p>
          <div className="space-y-1.5">
            {factors.map((item, idx) => {
              const isBlocker = item.severity === 'blocker';
              return (
                <motion.div
                  key={`${item.factor}-${idx}`}
                  initial={{ opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: 0.06 + idx * 0.04, duration: 0.2 }}
                  className="text-[11px] bg-white rounded-lg px-2.5 py-2 border border-slate-200/80 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800 capitalize">
                      {item.factor.replace(/_/g, ' ')}
                    </span>
                    <span
                      className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border shrink-0 ${
                        isBlocker
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      {isBlocker ? 'Blocker' : 'Warning'}
                    </span>
                  </div>
                  <p className="text-slate-600 leading-snug">{item.reason}</p>
                  <p className="text-emerald-800 font-medium leading-snug">
                    Fix: {item.howToFix}
                  </p>
                </motion.div>
              );
            })}
          </div>
        </div>
      )}

      {/* Separate Policy Risk Alerts (waiting periods, sub-limits, PED) */}
      {risks.length > 0 && (
        <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
          <div className="flex items-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5 text-amber-700" />
            <p className="text-[10px] font-bold uppercase tracking-wider text-amber-900">
              Policy Risk Alerts (Admissibility)
            </p>
          </div>
          <div className="space-y-1.5">
            {risks.map((risk, idx) => (
              <div
                key={`${risk.alert}-${idx}`}
                className="text-[11px] bg-amber-50/70 rounded-lg px-2.5 py-2 border border-amber-200/80 space-y-0.5"
              >
                <p className="font-semibold text-amber-950">{risk.reason}</p>
                <p className="text-amber-800">{risk.howToFix}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </motion.div>
  );
};
