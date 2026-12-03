import React, { useEffect, useRef } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { ArrowRight, ScanLine } from 'lucide-react';

gsap.registerPlugin(ScrollTrigger);

interface FinalCTAProps {
  onOpenAudit: () => void;
  onOpenCalculator: () => void;
}

export const FinalCTA: React.FC<FinalCTAProps> = ({ onOpenAudit, onOpenCalculator }) => {
  const sectionRef = useRef<HTMLElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const isReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (isReduced || !sectionRef.current || !cardRef.current) return;

    const ctx = gsap.context(() => {
      gsap.fromTo(
        cardRef.current,
        { y: 26, opacity: 0, scale: 0.98 },
        {
          y: 0,
          opacity: 1,
          scale: 1,
          duration: 0.55,
          ease: 'power2.out',
          scrollTrigger: {
            trigger: sectionRef.current,
            start: 'top 85%',
            once: true,
          },
        }
      );
    }, sectionRef);

    return () => ctx.revert();
  }, []);

  return (
    <section ref={sectionRef} className="py-12 sm:py-16 bg-[#F4FBF7]">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
        <div
          ref={cardRef}
          className="bg-white border border-slate-200/90 rounded-2xl p-6 sm:p-10 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-6"
        >
          
          <div className="space-y-2 max-w-xl">
            <h2 className="text-xl sm:text-2xl font-bold font-heading text-slate-900">
              Ready to verify your hospital bill before submission?
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              Run the document checklist or estimate your reimbursement payout in under a minute — free and without sign-up.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onOpenAudit}
              className="inline-flex items-center justify-center gap-2 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold px-5 py-3 rounded-xl text-xs sm:text-sm transition-colors cursor-pointer"
            >
              <ScanLine className="w-4 h-4" />
              <span>Open Bill Scanner</span>
              <ArrowRight className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={onOpenCalculator}
              className="inline-flex items-center justify-center bg-slate-100 hover:bg-slate-200/70 text-slate-800 font-semibold px-5 py-3 rounded-xl text-xs sm:text-sm transition-colors cursor-pointer"
            >
              Calculate Payout
            </button>
          </div>

        </div>
      </div>
    </section>
  );
};
