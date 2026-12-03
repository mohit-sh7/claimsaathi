import React from 'react';
import { Check } from 'lucide-react';

interface TooltipProgressBarProps {
  percent: number;
  label?: string;
  sublabel?: string;
  tone?: 'emerald' | 'amber' | 'rose' | 'slate';
}

export const TooltipProgressBar: React.FC<TooltipProgressBarProps> = ({
  percent,
  label,
  sublabel,
  tone = 'emerald',
}) => {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  // Clamp tooltip position slightly inside edges so it never overflows narrow mobile screens
  const tooltipLeft = Math.max(8, Math.min(92, clamped));

  const barColor =
    tone === 'amber'
      ? 'bg-amber-500'
      : tone === 'rose'
      ? 'bg-rose-600'
      : tone === 'slate'
      ? 'bg-slate-900'
      : 'bg-emerald-600';

  return (
    <div className="space-y-2.5">
      {(label || sublabel) && (
        <div className="flex items-center justify-between gap-2 text-xs">
          {label && <span className="font-semibold text-slate-900">{label}</span>}
          {sublabel && <span className="text-slate-500 font-medium">{sublabel}</span>}
        </div>
      )}

      <div className="relative pb-9">
        <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-300 ease-out ${barColor}`}
            style={{ width: `${clamped}%` }}
          />
        </div>

        {/* Dark Floating Percentage Tooltip Pill */}
        <div
          className="absolute top-4 -translate-x-1/2 transition-all duration-300 ease-out pointer-events-none"
          style={{ left: `${tooltipLeft}%` }}
        >
          <div className="relative bg-emerald-950 text-white text-[11px] font-bold px-2.5 py-0.5 rounded-lg shadow-md tabular-nums whitespace-nowrap">
            <span
              aria-hidden="true"
              className="absolute -top-1 left-1/2 -translate-x-1/2 w-2 h-2 bg-emerald-950 rotate-45"
            />
            <span className="relative z-10">{clamped}%</span>
          </div>
        </div>
      </div>
    </div>
  );
};

export interface StepItem {
  id: string;
  title: string;
}

interface StepProgressStepperProps {
  steps: StepItem[];
  activeIndex: number;
}

export const StepProgressStepper: React.FC<StepProgressStepperProps> = ({
  steps,
  activeIndex,
}) => {
  const safeIndex = Math.max(0, Math.min(steps.length - 1, activeIndex));
  const fillPercent =
    steps.length > 1 ? (safeIndex / (steps.length - 1)) * 100 : 100;

  return (
    <div className="pt-14 pb-2 px-2 sm:px-4">
      <div className="relative flex items-center justify-between">
        {/* Background track */}
        <div
          aria-hidden="true"
          className="absolute left-3.5 right-3.5 top-1/2 -translate-y-1/2 h-0.5 bg-slate-200 rounded-full"
        />

        {/* Active filled track */}
        <div
          aria-hidden="true"
          className="absolute left-3.5 top-1/2 -translate-y-1/2 h-0.5 bg-emerald-600 rounded-full transition-all duration-300 ease-out"
          style={{ width: `calc((100% - 28px) * ${fillPercent / 100})` }}
        />

        {steps.map((step, idx) => {
          const isCompleted = idx < activeIndex;
          const isActive = idx === activeIndex;

          // Keep edge tooltips from clipping on mobile screens
          const tooltipAlignment =
            idx === 0
              ? 'left-0 translate-x-0'
              : idx === steps.length - 1
              ? 'right-0 translate-x-0'
              : 'left-1/2 -translate-x-1/2';

          const caretAlignment =
            idx === 0
              ? 'left-3'
              : idx === steps.length - 1
              ? 'right-3'
              : 'left-1/2 -translate-x-1/2';

          return (
            <div key={step.id} className="relative z-10 flex flex-col items-center">
              {/* Floating Dark Step Popover above active step */}
              {isActive && (
                <div
                  className={`absolute -top-13 ${tooltipAlignment} z-20 pointer-events-none whitespace-nowrap`}
                >
                  <div className="relative bg-emerald-950 text-white rounded-xl px-3 py-1.5 shadow-lg text-center">
                    <p className="text-[10px] text-emerald-300 font-medium leading-tight">
                      Step {idx + 1}
                    </p>
                    <p className="text-[11px] font-semibold text-white leading-tight">
                      {step.title}
                    </p>
                    <span
                      aria-hidden="true"
                      className={`absolute -bottom-1 ${caretAlignment} w-2 h-2 bg-emerald-950 rotate-45`}
                    />
                  </div>
                </div>
              )}

              {/* Step Node Circle */}
              <div
                aria-current={isActive ? 'step' : undefined}
                title={step.title}
                className={`w-7 h-7 rounded-full flex items-center justify-center transition-all duration-300 ${
                  isCompleted
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : isActive
                    ? 'bg-white border-2 border-emerald-600 shadow-sm ring-4 ring-emerald-500/15'
                    : 'bg-white border-2 border-slate-200'
                }`}
              >
                {isCompleted ? (
                  <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                ) : isActive ? (
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-600" />
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
