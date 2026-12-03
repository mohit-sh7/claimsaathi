import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ScanLine, Calculator, HelpCircle, X, ArrowRight } from 'lucide-react';

interface NavbarOnboardingProps {
  isOpen: boolean;
  onClose: () => void;
}

interface TourStep {
  title: string;
  description: string;
  badge: string;
  icon: React.ReactNode;
  desktopPosition: string;
  desktopArrowPosition: string;
  mobileArrowPosition: string;
}

const TOUR_STEPS: TourStep[] = [
  {
    title: 'Tap Scan to open camera & check bills',
    description:
      'On mobile, tap the glowing Scan button below anytime to open your camera and auto-cut bills. On desktop, upload photos or PDFs in one click.',
    badge: 'Scan Button',
    icon: <ScanLine className="w-4 h-4 text-emerald-700" />,
    desktopPosition: 'md:top-1/2 md:-translate-y-1/2',
    desktopArrowPosition: 'top-1/2 -translate-y-1/2',
    mobileArrowPosition: 'left-1/2 -translate-x-1/2',
  },
  {
    title: 'Home & Payout Calculator',
    description:
      'Switch between the Home overview and Calculator to estimate room-rent caps, co-pay, and expected bank payout.',
    badge: 'Quick Tools',
    icon: <Calculator className="w-4 h-4 text-emerald-700" />,
    desktopPosition: 'md:top-24',
    desktopArrowPosition: 'top-8',
    mobileArrowPosition: 'left-[28%] -translate-x-1/2',
  },
  {
    title: 'IRDAI Rights, FAQ & Account',
    description:
      'Check your 30-day IRDAI settlement rights, look up claim answers, or sign in to keep your checklist handy.',
    badge: 'Help & Profile',
    icon: <HelpCircle className="w-4 h-4 text-emerald-700" />,
    desktopPosition: 'md:bottom-8 md:top-auto',
    desktopArrowPosition: 'bottom-8',
    mobileArrowPosition: 'left-[74%] -translate-x-1/2',
  },
];

export const NavbarOnboarding: React.FC<NavbarOnboardingProps> = ({ isOpen, onClose }) => {
  const [stepIndex, setStepIndex] = useState(0);

  useEffect(() => {
    if (isOpen) {
      setStepIndex(0);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const currentStep = TOUR_STEPS[stepIndex];
  const isLast = stepIndex === TOUR_STEPS.length - 1;

  const handleNext = () => {
    if (isLast) {
      onClose();
    } else {
      setStepIndex((prev) => prev + 1);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          {/* Subtle click-away backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 z-40 bg-slate-950/20 backdrop-blur-[1px]"
            aria-hidden="true"
          />

          {/* Responsive Coachmark Card (left-rail beside on desktop, above bottom-nav on mobile) */}
          <motion.div
            role="dialog"
            aria-modal="false"
            aria-label="Navbar quick guide"
            initial={{ opacity: 0, y: 10, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.97 }}
            transition={{ duration: 0.2 }}
            className={`fixed z-50 bottom-24 inset-x-4 max-w-xs mx-auto md:mx-0 md:inset-x-auto md:bottom-auto md:left-[102px] md:w-80 ${currentStep.desktopPosition}`}
          >
            <div className="relative bg-white rounded-2xl border border-slate-200 shadow-xl p-4 space-y-3">
              {/* Desktop Left Pointer Arrow */}
              <span
                aria-hidden="true"
                className={`hidden md:block absolute -left-1.5 w-3 h-3 bg-white border-l border-b border-slate-200 rotate-45 ${currentStep.desktopArrowPosition}`}
              />

              {/* Mobile Bottom Pointer Arrow */}
              <span
                aria-hidden="true"
                className={`md:hidden absolute -bottom-1.5 w-3 h-3 bg-white border-r border-b border-slate-200 rotate-45 ${currentStep.mobileArrowPosition}`}
              />

              {/* Header */}
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2">
                  <span className="w-7 h-7 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center">
                    {currentStep.icon}
                  </span>
                  <span className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded-full">
                    {currentStep.badge}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Dismiss guide"
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Copy */}
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-slate-900 font-heading">
                  {currentStep.title}
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {currentStep.description}
                </p>
              </div>

              {/* Footer Controls */}
              <div className="flex items-center justify-between pt-1">
                <div className="flex items-center gap-1.5">
                  {TOUR_STEPS.map((step, idx) => (
                    <button
                      key={step.title}
                      type="button"
                      onClick={() => setStepIndex(idx)}
                      aria-label={`Step ${idx + 1}`}
                      className={`h-1.5 rounded-full transition-all cursor-pointer ${
                        idx === stepIndex
                          ? 'w-5 bg-emerald-700'
                          : 'w-1.5 bg-slate-200 hover:bg-slate-300'
                      }`}
                    />
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="text-xs font-medium text-slate-500 hover:text-slate-800 px-2 py-1 cursor-pointer"
                  >
                    Skip
                  </button>
                  <button
                    type="button"
                    onClick={handleNext}
                    className="inline-flex items-center gap-1 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
                  >
                    <span>{isLast ? 'Got it' : 'Next'}</span>
                    {!isLast && <ArrowRight className="w-3 h-3" />}
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
};
