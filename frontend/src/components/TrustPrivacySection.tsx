import React, { useEffect, useRef } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { Lock, Scale, Award } from 'lucide-react';
import { SUPPORTED_INSURERS } from '../data/claimData';

gsap.registerPlugin(ScrollTrigger);

const PILLARS = [
  {
    title: '30-Day Settlement Rule',
    description: 'IRDAI 2024 rules require insurers to settle claims within 30 days or pay 2% above bank rate interest.',
    icon: Scale,
  },
  {
    title: 'Browser-Only Privacy',
    description: 'Your bills and checklists stay in your active session with zero third-party ad tracking.',
    icon: Lock,
  },
  {
    title: 'Ombudsman Escalation',
    description: 'Escalate unfair deductions or 30+ day delays free via Bima Bharosa up to ₹50 Lakhs.',
    icon: Award,
  },
];

export const TrustPrivacySection: React.FC = () => {
  const sectionRef = useRef<HTMLElement>(null);
  const cardsRef = useRef<HTMLDivElement>(null);
  const insurersRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const isReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (isReduced || !sectionRef.current) return;

    const ctx = gsap.context(() => {
      if (cardsRef.current) {
        gsap.fromTo(
          cardsRef.current.children,
          { y: 28, opacity: 0 },
          {
            y: 0,
            opacity: 1,
            duration: 0.55,
            stagger: 0.1,
            ease: 'power2.out',
            scrollTrigger: {
              trigger: cardsRef.current,
              start: 'top 84%',
              once: true,
            },
          }
        );
      }

      if (insurersRef.current) {
        gsap.fromTo(
          insurersRef.current.children,
          { scale: 0.92, opacity: 0 },
          {
            scale: 1,
            opacity: 1,
            duration: 0.35,
            stagger: 0.04,
            ease: 'back.out(1.4)',
            scrollTrigger: {
              trigger: insurersRef.current,
              start: 'top 88%',
              once: true,
            },
          }
        );
      }
    }, sectionRef);

    return () => ctx.revert();
  }, []);

  return (
    <section id="trust-rights" ref={sectionRef} className="scroll-mt-20 py-14 sm:py-16 bg-white border-y border-slate-200/70">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
        
        <div className="max-w-2xl space-y-2">
          <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wider">
            Policyholder Rights
          </p>
          <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 font-heading tracking-tight">
            Built around Indian IRDAI rules
          </h2>
        </div>

        <div ref={cardsRef} className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {PILLARS.map((pillar) => {
            const Icon = pillar.icon;
            return (
              <div
                key={pillar.title}
                className="rounded-2xl border border-emerald-100 bg-[#F4FBF7] p-5 space-y-3"
              >
                <div className="w-9 h-9 rounded-lg bg-white border border-slate-200 text-emerald-700 flex items-center justify-center">
                  <Icon className="w-4 h-4" />
                </div>
                <h3 className="text-sm sm:text-base font-bold text-slate-900">{pillar.title}</h3>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  {pillar.description}
                </p>
              </div>
            );
          })}
        </div>

        {/* Supported Insurers Strip */}
        <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-5 sm:p-6 space-y-4">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider text-center">
            Works with major Indian insurers &amp; TPAs
          </p>
          <div ref={insurersRef} className="flex flex-wrap items-center justify-center gap-2 sm:gap-2.5">
            {SUPPORTED_INSURERS.map((partner) => (
              <div
                key={partner.name}
                className="px-3 py-1.5 rounded-full bg-white border border-slate-200/90 text-slate-700 text-xs font-medium flex items-center gap-2"
              >
                <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-bold flex items-center justify-center">
                  {partner.code}
                </span>
                <span>{partner.name}</span>
              </div>
            ))}
          </div>
        </div>

      </div>
    </section>
  );
};
