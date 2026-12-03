import React, { useEffect, useRef } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { UploadCloud, FileSearch, CheckCircle2 } from 'lucide-react';

gsap.registerPlugin(ScrollTrigger);

const STEPS = [
  {
    number: '01',
    title: 'Upload or pick checklist',
    description: 'Select Cashless or Reimbursement and upload your hospital bill or check off documents you have.',
    icon: UploadCloud,
  },
  {
    number: '02',
    title: 'Catch deductions early',
    description: 'Flag missing doctor signatures, unlinked pharmacy bills, and room-rent proportionate cuts.',
    icon: FileSearch,
  },
  {
    number: '03',
    title: 'Export submission packet',
    description: 'Download a clean, IRDAI-aligned checklist summary before submitting to your hospital or TPA.',
    icon: CheckCircle2,
  },
];

export const HowItWorksSection: React.FC = () => {
  const sectionRef = useRef<HTMLElement>(null);
  const progressLineRef = useRef<HTMLDivElement>(null);
  const cardsGridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const isReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (isReduced || !sectionRef.current) return;

    const mm = gsap.matchMedia();

    mm.add('(min-width: 768px)', () => {
      if (progressLineRef.current) {
        gsap.fromTo(
          progressLineRef.current,
          { scaleX: 0 },
          {
            scaleX: 1,
            ease: 'none',
            scrollTrigger: {
              trigger: sectionRef.current,
              start: 'top 75%',
              end: 'center 50%',
              scrub: 0.6,
            },
          }
        );
      }

      if (cardsGridRef.current) {
        gsap.fromTo(
          cardsGridRef.current.children,
          { y: 28, opacity: 0 },
          {
            y: 0,
            opacity: 1,
            duration: 0.55,
            stagger: 0.14,
            ease: 'power2.out',
            scrollTrigger: {
              trigger: cardsGridRef.current,
              start: 'top 82%',
              once: true,
            },
          }
        );
      }
    });

    mm.add('(max-width: 767px)', () => {
      if (cardsGridRef.current) {
        const cards = gsap.utils.toArray<HTMLElement>(cardsGridRef.current.children);
        cards.forEach((card) => {
          gsap.fromTo(
            card,
            { y: 22, opacity: 0 },
            {
              y: 0,
              opacity: 1,
              duration: 0.45,
              ease: 'power2.out',
              scrollTrigger: {
                trigger: card,
                start: 'top 88%',
                once: true,
              },
            }
          );
        });
      }
    });

    return () => mm.revert();
  }, []);

  return (
    <section id="how-it-works" ref={sectionRef} className="scroll-mt-20 py-14 sm:py-16 bg-white border-b border-slate-200/70">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
        
        <div className="max-w-2xl space-y-2">
          <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wider">
            How it works
          </p>
          <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 font-heading tracking-tight">
            Three steps before you submit your claim
          </h2>
        </div>

        {/* Scroll-linked Horizontal Progress Track (Desktop) */}
        <div className="hidden md:block h-1 w-full bg-slate-100 rounded-full overflow-hidden">
          <div
            ref={progressLineRef}
            className="h-full w-full bg-gradient-to-r from-emerald-500 via-teal-500 to-emerald-700 origin-left scale-x-0 rounded-full"
          />
        </div>

        <div ref={cardsGridRef} className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {STEPS.map((step) => {
            const Icon = step.icon;
            return (
              <div
                key={step.number}
                className="rounded-2xl border border-emerald-100 bg-[#F4FBF7] p-5 sm:p-6 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <div className="w-10 h-10 rounded-xl bg-white border border-slate-200 text-emerald-700 flex items-center justify-center shadow-2xs">
                    <Icon className="w-5 h-5" />
                  </div>
                  <span className="text-xs font-mono font-semibold text-slate-400">
                    {step.number}
                  </span>
                </div>
                <h3 className="text-base font-bold text-slate-900">{step.title}</h3>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  {step.description}
                </p>
              </div>
            );
          })}
        </div>

      </div>
    </section>
  );
};
