import React, { useEffect, useRef } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { ScanLine, Calculator, ArrowRight, ShieldCheck, CheckCircle2 } from 'lucide-react';
import { TESTIMONIALS } from '../data/claimData';

gsap.registerPlugin(ScrollTrigger);

interface HeroSectionProps {
  onOpenAudit: () => void;
  onOpenCalculator: () => void;
}

export const HeroSection: React.FC<HeroSectionProps> = ({
  onOpenAudit,
  onOpenCalculator,
}) => {
  const containerRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const isReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (isReducedMotion || !containerRef.current) return;

    const ctx = gsap.context(() => {
      gsap.fromTo(
        '[data-hero-reveal]',
        { y: 18, opacity: 0 },
        { y: 0, opacity: 1, duration: 0.5, stagger: 0.08, ease: 'power2.out' }
      );

      gsap.utils.toArray<HTMLElement>('[data-hero-avatar]').forEach((el, idx) => {
        gsap.to(el, {
          y: idx % 2 === 0 ? -10 : 10,
          duration: 3.2 + idx * 0.4,
          repeat: -1,
          yoyo: true,
          ease: 'sine.inOut',
        });

        gsap.to(el, {
          yPercent: idx % 2 === 0 ? -16 : 14,
          ease: 'none',
          scrollTrigger: {
            trigger: containerRef.current,
            start: 'top top',
            end: 'bottom top',
            scrub: true,
          },
        });
      });

      if (contentRef.current) {
        gsap.to(contentRef.current, {
          opacity: 0.5,
          y: 18,
          ease: 'none',
          scrollTrigger: {
            trigger: containerRef.current,
            start: '65% top',
            end: 'bottom top',
            scrub: true,
          },
        });
      }
    }, containerRef);

    return () => ctx.revert();
  }, []);

  return (
    <section
      ref={containerRef}
      style={{
        background:
          'radial-gradient(circle at 22% 24%, rgba(16, 185, 129, 0.9) 0%, rgba(5, 150, 105, 0.92) 38%, rgba(6, 95, 70, 0.96) 78%, rgba(4, 120, 87, 0.92) 100%)',
      }}
      className="relative pt-24 pb-0 md:pt-16 md:pb-0 text-white overflow-hidden"
    >
      {/* Soft Green & White Atmospheric Mesh Overlays */}
      <div
        aria-hidden="true"
        className="absolute -top-24 left-1/2 -translate-x-1/2 w-[620px] h-[320px] rounded-full bg-white/15 blur-3xl pointer-events-none"
      />
      <div
        aria-hidden="true"
        className="absolute -bottom-16 inset-x-0 h-44 bg-gradient-to-t from-white via-emerald-50/60 to-transparent pointer-events-none"
      />

      {/* Subtle Orbital Rings */}
      <div
        aria-hidden="true"
        className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[540px] h-[540px] sm:w-[760px] sm:h-[760px] rounded-full border border-white/12 pointer-events-none"
      />
      <div
        aria-hidden="true"
        className="hidden sm:block absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[1040px] h-[1040px] rounded-full border border-white/10 pointer-events-none"
      />

      {/* Floating Edge Avatars (Tablet / Desktop only) */}
      <div
        data-hero-avatar
        className="hidden sm:flex absolute left-4 lg:left-12 top-1/3 w-12 h-12 rounded-full bg-white p-1 shadow-lg items-center justify-center pointer-events-none"
      >
        <img
          src={TESTIMONIALS[0].avatarUrl}
          alt={TESTIMONIALS[0].name}
          referrerPolicy="no-referrer"
          className="w-full h-full rounded-full object-cover"
        />
      </div>

      <div
        data-hero-avatar
        className="hidden sm:flex absolute left-10 lg:left-24 bottom-24 w-10 h-10 rounded-full bg-emerald-100 border-2 border-white shadow-md items-center justify-center text-xs font-bold text-emerald-900 pointer-events-none"
      >
        RK
      </div>

      <div
        data-hero-avatar
        className="hidden sm:flex absolute right-4 lg:right-12 top-1/3 w-12 h-12 rounded-full bg-white p-1 shadow-lg items-center justify-center pointer-events-none"
      >
        <img
          src={TESTIMONIALS[1].avatarUrl}
          alt={TESTIMONIALS[1].name}
          referrerPolicy="no-referrer"
          className="w-full h-full rounded-full object-cover"
        />
      </div>

      <div
        data-hero-avatar
        className="hidden sm:flex absolute right-10 lg:right-24 bottom-24 w-10 h-10 rounded-full bg-white p-0.5 shadow-md items-center justify-center pointer-events-none"
      >
        <img
          src={TESTIMONIALS[2].avatarUrl}
          alt={TESTIMONIALS[2].name}
          referrerPolicy="no-referrer"
          className="w-full h-full rounded-full object-cover"
        />
      </div>

      {/* Centered Hero Content */}
      <div
        ref={contentRef}
        className="relative z-10 max-w-3xl mx-auto px-4 sm:px-6 text-center space-y-6"
      >
        <div
          data-hero-reveal
          className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/15 border border-white/25 backdrop-blur-sm text-xs font-semibold text-white"
        >
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-200" />
          <span>IRDAI Master Circular Aligned</span>
        </div>

        <h1
          data-hero-reveal
          className="text-3xl sm:text-5xl lg:text-[54px] font-bold font-heading tracking-tight leading-[1.12] text-white drop-shadow-xs"
        >
          Ready to get your claim
          <br />
          checked with zero stress?
        </h1>

        <p
          data-hero-reveal
          className="text-sm sm:text-base lg:text-lg text-emerald-50/95 max-w-xl mx-auto leading-relaxed"
        >
          Verify hospital bills, discharge summaries, and prescriptions before submission to avoid avoidable TPA queries and room-rent deductions.
        </p>

        {/* Primary Mobile & Desktop CTAs */}
        <div
          data-hero-reveal
          className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 pt-1 max-w-md sm:max-w-none mx-auto"
        >
          <button
            type="button"
            onClick={onOpenAudit}
            className="inline-flex items-center justify-center gap-2.5 bg-white hover:bg-emerald-50 active:scale-[0.98] text-emerald-950 font-bold text-sm sm:text-base px-7 py-3.5 rounded-full shadow-[0_14px_30px_rgba(6,78,59,0.3)] transition-all cursor-pointer"
          >
            <ScanLine className="w-4 h-4 text-emerald-700" />
            <span>Open Bill Scanner</span>
            <ArrowRight className="w-4 h-4 text-emerald-700" />
          </button>

          <button
            type="button"
            onClick={onOpenCalculator}
            className="inline-flex items-center justify-center gap-2 bg-white/15 hover:bg-white/25 active:scale-[0.98] text-white border border-white/30 backdrop-blur-sm font-semibold text-sm sm:text-base px-6 py-3.5 rounded-full transition-all cursor-pointer"
          >
            <Calculator className="w-4 h-4" />
            <span>Estimate Payout</span>
          </button>
        </div>

        <div
          data-hero-reveal
          className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-emerald-50/90 font-medium"
        >
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-200" />
            No sign-up required
          </span>
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-200" />
            Cashless &amp; Reimbursement
          </span>
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-200" />
            Processed locally in browser
          </span>
        </div>

        {/* Bottom Big Stat Anchor */}
        <div data-hero-reveal className="pt-4 sm:pt-6 pb-2">
          <p className="text-[11px] sm:text-xs font-medium text-emerald-950/80 mb-0.5">
            Policyholders have already checked
          </p>
          <p className="text-6xl sm:text-8xl font-extrabold font-heading tracking-tighter text-emerald-900 leading-none select-none tabular-nums">
            45,000+
          </p>
        </div>
      </div>
    </section>
  );
};
