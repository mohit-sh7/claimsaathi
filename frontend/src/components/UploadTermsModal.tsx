import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { FilePenLine, ShieldCheck, Copyright, X } from 'lucide-react';

interface UploadTermsModalProps {
  isOpen: boolean;
  onAccept: () => void;
  onCancel: () => void;
}

export const UPLOAD_TERMS_STORAGE_KEY = 'claimsaathi_upload_terms_v1';

export const hasAcceptedUploadTerms = (): boolean => {
  try {
    return window.localStorage.getItem(UPLOAD_TERMS_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
};

export const markUploadTermsAccepted = (): void => {
  try {
    window.localStorage.setItem(UPLOAD_TERMS_STORAGE_KEY, '1');
  } catch {
    // Ignore storage errors in private browsing
  }
};

const TERMS_TIMELINE = [
  {
    title: 'Condition of Use',
    description:
      'ClaimSaathi provides advisory bill checks and IRDAI checklists only. Final approval rests solely with your insurer or TPA — ClaimSaathi is not responsible if your claim is delayed, reduced, or rejected.',
    icon: FilePenLine,
    iconTint: 'text-slate-800',
  },
  {
    title: 'Privacy Policy',
    description:
      'Uploaded hospital bills, discharge photos, and PDFs are stored encrypted in private backend storage and PII-masked before any automated Gemini compliance check.',
    icon: ShieldCheck,
    iconTint: 'text-emerald-800',
  },
  {
    title: 'Disclaimer & Copyright',
    description:
      'Guidance on this site is based on public IRDAI Master Circular norms for personal policyholder use. Always verify final requirements with your hospital desk or insurer.',
    icon: Copyright,
    iconTint: 'text-slate-800',
  },
];

export const UploadTermsModal: React.FC<UploadTermsModalProps> = ({
  isOpen,
  onAccept,
  onCancel,
}) => {
  const [agreed, setAgreed] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setAgreed(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onCancel]);

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/60 backdrop-blur-xs">
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="upload-terms-title"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            transition={{ duration: 0.2 }}
            className="relative w-full max-w-md bg-gradient-to-br from-white via-white to-emerald-50/70 rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] overflow-y-auto"
          >
            {/* Subtle diagonal decorative wash like reference */}
            <div
              aria-hidden="true"
              className="absolute -bottom-16 -left-16 w-72 h-72 bg-emerald-100/45 rounded-full blur-2xl pointer-events-none"
            />

            <div className="relative z-10 p-6 sm:p-7 space-y-6">
              {/* Top Header */}
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-2">
                  <h3
                    id="upload-terms-title"
                    className="font-heading font-bold text-2xl text-slate-900 tracking-tight leading-none"
                  >
                    Terms of Service
                  </h3>
                  <span className="inline-block bg-emerald-950 text-emerald-300 text-[11px] font-medium px-3.5 py-1 rounded-full shadow-xs">
                    last updated on Dec 2026
                  </span>
                </div>

                <button
                  type="button"
                  onClick={onCancel}
                  aria-label="Close terms"
                  className="p-1.5 rounded-full text-slate-400 hover:text-slate-700 hover:bg-emerald-50 transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Vertical Left-Line Timeline */}
              <div className="relative pl-12 space-y-6 py-1">
                {/* Continuous Vertical Line */}
                <div
                  aria-hidden="true"
                  className="absolute left-[17px] top-0 bottom-0 w-[2px] bg-emerald-900 rounded-full"
                />

                {TERMS_TIMELINE.map((item) => {
                  const Icon = item.icon;
                  return (
                    <div key={item.title} className="relative">
                      {/* Circular Highlight Node */}
                      <div className="absolute -left-12 top-0.5 w-9 h-9 rounded-full bg-emerald-200 border-2 border-white shadow-sm flex items-center justify-center">
                        <Icon className="w-4 h-4 text-emerald-900" />
                      </div>

                      <div className="space-y-1">
                        <h4 className="font-heading font-bold text-base text-slate-900">
                          {item.title}
                        </h4>
                        <p className="text-xs text-slate-600 leading-relaxed">
                          {item.description}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Acknowledgment Checkbox & Actions */}
              <div className="space-y-3 pt-1 border-t border-slate-200/70">
                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-white/90 cursor-pointer hover:bg-white transition-colors">
                  <input
                    type="checkbox"
                    checked={agreed}
                    onChange={(e) => setAgreed(e.target.checked)}
                    className="mt-0.5 w-4 h-4 accent-emerald-700 rounded cursor-pointer shrink-0"
                  />
                  <span className="text-xs font-medium text-slate-800 leading-snug">
                    I accept these terms and understand ClaimSaathi is not responsible if my claim is rejected.
                  </span>
                </label>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={onCancel}
                    className="flex-1 py-2.5 px-4 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={!agreed}
                    onClick={() => {
                      markUploadTermsAccepted();
                      onAccept();
                    }}
                    className="flex-1 py-2.5 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Accept &amp; Continue
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
