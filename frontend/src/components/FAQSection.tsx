import React, { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { motion, AnimatePresence } from 'motion/react';
import { ChevronDown, ArrowRight } from 'lucide-react';
import { FAQS } from '../data/claimData';
import { apiJson } from '../lib/api';

gsap.registerPlugin(ScrollTrigger);

interface FAQSectionProps {
  onViewAllFaqs?: () => void;
}

export const FAQSection: React.FC<FAQSectionProps> = ({ onViewAllFaqs }) => {
  const [openId, setOpenId] = useState<string>('faq-1');
  const [liveRightsCount, setLiveRightsCount] = useState<number | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previewFaqs = FAQS.slice(0, 4);

  useEffect(() => {
    let cancelled = false;
    apiJson<{ rights?: unknown[]; items?: unknown[] } | unknown[]>(
      '/api/irdai/rights',
      {},
      { skipUnauthorizedCallback: true }
    )
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res) ? res : res.rights || res.items || [];
        if (list.length > 0) {
          setLiveRightsCount(list.length);
        }
      })
      .catch(() => {
        // Silent graceful fallback
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const isReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (isReduced || !sectionRef.current || !listRef.current) return;

    const ctx = gsap.context(() => {
      gsap.fromTo(
        listRef.current,
        { y: 22, opacity: 0 },
        {
          y: 0,
          opacity: 1,
          duration: 0.5,
          ease: 'power2.out',
          scrollTrigger: {
            trigger: listRef.current,
            start: 'top 85%',
            once: true,
          },
        }
      );
    }, sectionRef);

    return () => ctx.revert();
  }, []);

  return (
    <section id="faqs" ref={sectionRef} className="scroll-mt-20 py-14 sm:py-16 bg-white border-t border-slate-200/70">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
        
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-2">
            <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wider">
              Common Questions
            </p>
            <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 font-heading tracking-tight">
              Frequently asked questions
            </h2>
          </div>

          {onViewAllFaqs && (
            <button
              type="button"
              onClick={onViewAllFaqs}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 hover:underline cursor-pointer self-start sm:self-auto"
            >
              <span>
                {liveRightsCount
                  ? `Search all FAQs & ${liveRightsCount} IRDAI rights`
                  : 'Search all FAQs'}
              </span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div ref={listRef} className="divide-y divide-slate-200 border border-slate-200 rounded-2xl bg-white overflow-hidden">
          {previewFaqs.map((faq) => {
            const isOpen = openId === faq.id;
            return (
              <div key={faq.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(isOpen ? '' : faq.id)}
                  className="w-full p-4 sm:p-5 text-left flex items-center justify-between gap-4 cursor-pointer hover:bg-slate-50/70 transition-colors focus:outline-none"
                >
                  <span className="text-sm font-semibold text-slate-900 leading-snug">
                    {faq.question}
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-200 ${
                      isOpen ? 'rotate-180 text-emerald-700' : ''
                    }`}
                  />
                </button>

                <AnimatePresence initial={false}>
                  {isOpen && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.2, ease: 'easeInOut' }}
                      className="overflow-hidden"
                    >
                      <div className="px-4 sm:px-5 pb-4 sm:pb-5 text-xs sm:text-sm text-slate-600 leading-relaxed">
                        {faq.answer}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </div>

      </div>
    </section>
  );
};
