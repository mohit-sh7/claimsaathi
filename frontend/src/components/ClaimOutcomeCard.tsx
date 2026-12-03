import React from 'react';
import { motion } from 'motion/react';
import { CheckCircle2, AlertTriangle, Info } from 'lucide-react';
import { AcceptanceBand, AcceptanceFactorDto } from '../lib/api';

interface ClaimOutcomeCardProps {
  /** Raw readiness percentage (0-100); automatically capped at 99% */
  rawAcceptanceScore: number;
  subtitle?: string;
  acceptanceBand?: AcceptanceBand;
  acceptanceFactors?: AcceptanceFactorDto[];
  docCount?: number;
}

const BAND_LABELS: Record<AcceptanceBand, { label: string; style: string }> = {
  HIGH: {
    label: 'High Readiness',
    style: 'bg-emerald-100 text-emerald-900 border-emerald-300',
  },
  MODERATE: {
    label: 'Moderate Readiness',
    style: 'bg-amber-100 text-amber-900 border-amber-300',
  },
  LOW: {
    label: 'Low Readiness',
    style: 'bg-rose-100 text-rose-900 border-rose-300',
  },
  NOT_READY: {
    label: 'Not Ready',
    style: 'bg-slate-200 text-slate-800 border-slate-300',
  },
};

/**
 * Displays claim acceptance vs. rejection odds side-by-side with smooth motion animations.
 * Acceptance is intentionally capped at 99% so rejection risk is never 0%
 * and drops cleanly to 0% when no documents are uploaded.
 */
export const ClaimOutcomeCard: React.FC<ClaimOutcomeCardProps> = ({
  rawAcceptanceScore,
  subtitle,
  acceptanceBand,
  acceptanceFactors,
  docCount,
}) => {
  const acceptanceChance =
    docCount === 0 || rawAcceptanceScore <= 0
      ? 0
      : Math.min(99, Math.max(0, Math.round(rawAcceptanceScore)));
  const rejectionChance = 100 - acceptanceChance;
  const bandMeta = acceptanceBand ? BAND_LABELS[acceptanceBand] : null;

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, ease: 'easeOut' }}
      className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-slate-900 uppercase tracking-wider">
          Claim Outcome Chances
        </span>
        {bandMeta ? (
          <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${bandMeta.style}`}>
            {bandMeta.label}
          </span>
        ) : (
          <span className="text-[11px] font-medium text-slate-500">
            Estimate only
          </span>
        )}
      </div>

      {/* Side-by-side Acceptance vs Rejection Stats */}
      <div className="grid grid-cols-2 gap-2.5 tabular-nums">
        <motion.div
          whileHover={{ y: -2 }}
          transition={{ type: 'spring', stiffness: 400, damping: 25 }}
          className="rounded-xl bg-white border border-emerald-200/90 p-3 shadow-2xs"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-800">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>Acceptance</span>
          </div>
          <motion.p
            key={acceptanceChance}
            initial={{ scale: 0.9, opacity: 0.5 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 320, damping: 22 }}
            className="text-2xl font-extrabold font-heading text-emerald-700 mt-1"
          >
            {acceptanceChance}%
          </motion.p>
        </motion.div>

        <motion.div
          whileHover={{ y: -2 }}
          transition={{ type: 'spring', stiffness: 400, damping: 25 }}
          className="rounded-xl bg-white border border-rose-200/90 p-3 shadow-2xs"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-800">
            <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
            <span>Rejection Risk</span>
          </div>
          <motion.p
            key={rejectionChance}
            initial={{ scale: 0.9, opacity: 0.5 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 320, damping: 22 }}
            className="text-2xl font-extrabold font-heading text-rose-700 mt-1"
          >
            {rejectionChance}%
          </motion.p>
        </motion.div>
      </div>

      {/* Animated Dual Split Bar */}
      <div className="space-y-1.5">
        <div className="h-2.5 w-full rounded-full bg-slate-200 overflow-hidden flex">
          <motion.div
            className="h-full bg-emerald-600"
            initial={{ width: 0 }}
            animate={{ width: `${acceptanceChance}%` }}
            transition={{ duration: 0.65, ease: 'easeOut' }}
          />
          <motion.div
            className="h-full bg-rose-500"
            initial={{ width: 0 }}
            animate={{ width: `${rejectionChance}%` }}
            transition={{ duration: 0.65, ease: 'easeOut' }}
          />
        </div>
        <p className="text-[11px] text-slate-500 leading-snug flex items-start gap-1.5">
          <Info className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
          <span>
            {subtitle ??
              'Acceptance is capped at 99% — final decision rests with your insurer & TPA medical review.'}
          </span>
        </p>
      </div>

      {/* Backend Acceptance Factors Breakdown (Desktop 2-col or stacked cleanly) */}
      {acceptanceFactors && acceptanceFactors.length > 0 && (
        <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-600">
            Score Breakdown Factors
          </p>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-1.5">
            {acceptanceFactors.map((item, idx) => {
              const isPositive = item.impactPct >= 0;
              return (
                <motion.div
                  key={`${item.factor}-${idx}`}
                  initial={{ opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: 0.08 + idx * 0.05, duration: 0.25 }}
                  className="flex items-start justify-between gap-2 text-[11px] bg-white rounded-lg px-2.5 py-1.5 border border-slate-200/70"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-800 capitalize leading-snug">
                      {item.factor.replace(/_/g, ' ')}
                    </p>
                    <p className="text-slate-500 leading-snug">{item.reason}</p>
                  </div>
                  <span
                    className={`font-mono font-bold shrink-0 ${
                      isPositive ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {isPositive ? `+${item.impactPct}%` : `${item.impactPct}%`}
                  </span>
                </motion.div>
              );
            })}
          </div>
        </div>
      )}
    </motion.div>
  );
};
