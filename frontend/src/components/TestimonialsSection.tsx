import React, { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { TESTIMONIALS } from '../data/claimData';

gsap.registerPlugin(ScrollTrigger);

export const TestimonialsSection: React.FC = () => {
  const sectionRef = useRef<HTMLElement>(null);
  const statsRef = useRef<HTMLDivElement>(null);
  const cardsRef = useRef<HTMLDivElement>(null);

  const [approval, setApproval] = useState(0);
  const [days, setDays] = useState(0);

  useEffect(() => {
    const isReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (isReduced) {
      setApproval(98.4);
      setDays(4.2);
      return;
    }

    if (!sectionRef.current) return;

    const ctx = gsap.context(() => {
      if (statsRef.current) {
        ScrollTrigger.create({
          trigger: statsRef.current,
          start: 'top 85%',
          once: true,
          onEnter: () => {
            gsap.to({}, {
              duration: 1.2,
              ease: 'power2.out',
              onUpdate: function () {
                const p = this.progress();
                setApproval(Number((p * 98.4).toFixed(1)));
                setDays(Number((p * 4.2).toFixed(1)));
              },
            });
          },
        });
      }

      if (cardsRef.current) {
        gsap.fromTo(
          cardsRef.current.children,
          { y: 26, opacity: 0 },
          {
            y: 0,
            opacity: 1,
            duration: 0.55,
            stagger: 0.12,
            ease: 'power2.out',
            scrollTrigger: {
              trigger: cardsRef.current,
              start: 'top 84%',
              once: true,
            },
          }
        );
      }
    }, sectionRef);

    return () => ctx.revert();
  }, []);

  return (
    <section ref={sectionRef} className="py-14 sm:py-16 bg-[#F4FBF7]">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
        
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-2">
            <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wider">
              Claim Outcomes
            </p>
            <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 font-heading tracking-tight">
              Policyholders who caught deductions early
            </h2>
          </div>

          <div ref={statsRef} className="flex items-center gap-6 text-xs tabular-nums">
            <div>
              <p className="text-lg font-bold font-heading text-slate-900">{approval}%</p>
              <p className="text-slate-500">First-pass rate</p>
            </div>
            <div className="h-7 w-px bg-slate-200" />
            <div>
              <p className="text-lg font-bold font-heading text-slate-900">{days} Days</p>
              <p className="text-slate-500">Avg approval</p>
            </div>
          </div>
        </div>

        <div ref={cardsRef} className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {TESTIMONIALS.map((t) => (
            <div
              key={t.id}
              className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-2xs flex flex-col justify-between space-y-4"
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-500">
                    {t.insurer}
                  </span>
                  <span className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full tabular-nums">
                    Saved {t.amountSaved}
                  </span>
                </div>

                <p className="text-xs font-semibold text-slate-900">
                  {t.issue}
                </p>

                <p className="text-xs text-slate-600 leading-relaxed">
                  &ldquo;{t.story}&rdquo;
                </p>
              </div>

              <div className="flex items-center gap-3 pt-3 border-t border-slate-100">
                <img
                  src={t.avatarUrl}
                  alt={t.name}
                  referrerPolicy="no-referrer"
                  loading="lazy"
                  className="w-8 h-8 rounded-full object-cover border border-slate-200"
                />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 truncate">{t.name}</p>
                  <p className="text-[11px] text-slate-500 truncate">{t.location}</p>
                </div>
              </div>
            </div>
          ))}
        </div>

      </div>
    </section>
  );
};
