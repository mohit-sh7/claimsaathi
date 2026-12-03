import React, { useEffect, useRef, useState } from 'react';
import {
  HelpCircle,
  Search,
  ChevronDown,
  ArrowRight,
  Send,
  Scale,
  FileWarning,
  FileText,
  Download,
  Copy,
  Check,
  Loader2,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { FAQS } from '../data/claimData';
import { Breadcrumb } from '../components/Breadcrumb';

type FAQEntry = (typeof FAQS)[number];
import { ApiError, apiJson } from '../lib/api';
import { downloadTextReport } from '../utils/downloadReport';

interface FAQPageProps {
  onBackToHome: () => void;
  onNavigateToAudit: () => void;
  onNavigateToCalculator: () => void;
}

interface IrdaiRightDto {
  id?: string;
  title?: string;
  heading?: string;
  question?: string;
  description?: string;
  summary?: string;
  answer?: string;
  clause?: string;
  timeline?: string;
}

interface NonPayableDto {
  id?: string;
  name?: string;
  item?: string;
  category?: string;
  rule?: string;
  reason?: string;
  isPayable?: boolean;
}

export const FAQPage: React.FC<FAQPageProps> = ({
  onBackToHome,
  onNavigateToAudit,
  onNavigateToCalculator,
}) => {
  const [openId, setOpenId] = useState<string>('faq-1');
  const [category, setCategory] = useState<string>('All');
  const [searchTerm, setSearchTerm] = useState<string>('');

  const [questionQuery, setQuestionQuery] = useState<string>('');
  const [guideResponse, setGuideResponse] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);

  // Live IRDAI endpoints state
  const [irdaiRights, setIrdaiRights] = useState<IrdaiRightDto[]>([]);
  const [nonPayables, setNonPayables] = useState<NonPayableDto[]>([]);
  const [nonPayableQuery, setNonPayableQuery] = useState<string>('');
  const [nonPayablesLoading, setNonPayablesLoading] = useState<boolean>(false);

  // Grievance draft tool state
  const [grievanceOpen, setGrievanceOpen] = useState<boolean>(false);
  const [grievanceInsurer, setGrievanceInsurer] = useState<string>('Star Health');
  const [grievanceAmount, setGrievanceAmount] = useState<string>('24000');
  const [grievanceReason, setGrievanceReason] = useState<string>(
    'Unjustified proportionate deduction on consumables and associate charges despite policy limits'
  );
  const [grievanceLoading, setGrievanceLoading] = useState<boolean>(false);
  const [grievanceDraftText, setGrievanceDraftText] = useState<string | null>(null);
  const [grievanceError, setGrievanceError] = useState<string | null>(null);
  const [copiedLetter, setCopiedLetter] = useState<boolean>(false);

  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  // Fetch GET /api/irdai/rights on mount
  useEffect(() => {
    let cancelled = false;
    apiJson<{ rights?: IrdaiRightDto[]; items?: IrdaiRightDto[] } | IrdaiRightDto[]>(
      '/api/irdai/rights',
      {},
      { skipUnauthorizedCallback: true }
    )
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res) ? res : res.rights || res.items || [];
        if (Array.isArray(list)) {
          setIrdaiRights(list);
        }
      })
      .catch(() => {
        // Fallback smoothly to static FAQS when offline
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Searchable GET /api/irdai/non-payables?q=...
  useEffect(() => {
    let cancelled = false;
    setNonPayablesLoading(true);
    const timer = window.setTimeout(() => {
      const q = encodeURIComponent(nonPayableQuery.trim());
      apiJson<{ items?: NonPayableDto[]; nonPayables?: NonPayableDto[] } | NonPayableDto[]>(
        `/api/irdai/non-payables?q=${q}`,
        {},
        { skipUnauthorizedCallback: true }
      )
        .then((res) => {
          if (cancelled) return;
          const list = Array.isArray(res) ? res : res.items || res.nonPayables || [];
          setNonPayables(Array.isArray(list) ? list.slice(0, 8) : []);
        })
        .catch(() => {
          if (!cancelled) setNonPayables([]);
        })
        .finally(() => {
          if (!cancelled) setNonPayablesLoading(false);
        });
    }, 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [nonPayableQuery]);

  const categories = ['All', 'General', 'Reimbursement', 'Cashless', 'Rejections', 'IRDAI Guidelines'];

  const dynamicRightFaqs: FAQEntry[] = irdaiRights.map((r, idx) => ({
    id: r.id || `irdai-live-${idx}`,
    question: r.question || r.title || r.heading || `IRDAI Policyholder Right #${idx + 1}`,
    answer:
      [r.answer || r.description || r.summary, r.clause ? `Clause: ${r.clause}` : '', r.timeline ? `Timeline: ${r.timeline}` : '']
        .filter(Boolean)
        .join(' — ') || 'Covered under IRDAI Master Circular 2024.',
    category: 'IRDAI Guidelines',
  }));

  const combinedFaqs = [...FAQS, ...dynamicRightFaqs];

  const filteredFaqs = combinedFaqs.filter((faq) => {
    const matchesCat = category === 'All' || faq.category === category;
    const matchesSearch =
      faq.question.toLowerCase().includes(searchTerm.toLowerCase()) ||
      faq.answer.toLowerCase().includes(searchTerm.toLowerCase());
    return matchesCat && matchesSearch;
  });

  const handleAskGuide = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!questionQuery.trim()) return;

    setLoading(true);
    setGuideResponse(null);
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
    }

    const q = questionQuery.trim();
    const normalized = q.toLowerCase();

    try {
      const npRes = await apiJson<{ items?: NonPayableDto[]; nonPayables?: NonPayableDto[] } | NonPayableDto[]>(
        `/api/irdai/non-payables?q=${encodeURIComponent(q)}`,
        {},
        { skipUnauthorizedCallback: true }
      );
      const npList = Array.isArray(npRes) ? npRes : npRes.items || npRes.nonPayables || [];
      if (npList.length > 0) {
        const first = npList[0];
        const label = first.name || first.item || 'Matched Item';
        const desc = first.rule || first.reason || 'Excluded under IRDAI Schedule I non-payable guidelines unless covered by a rider.';
        setGuideResponse(`${label}: ${desc}`);
        setLoading(false);
        return;
      }
    } catch {
      // Fall through to local knowledge fallback
    }

    timerRef.current = window.setTimeout(() => {
      setLoading(false);
      if (normalized.includes('room rent') || normalized.includes('proportionate') || normalized.includes('icu')) {
        setGuideResponse(
          'Under IRDAI Master Circular 2024, proportionate deductions only apply to associated medical charges. ICU charges and fixed-MRP implants or medicines cannot be reduced.'
        );
      } else if (normalized.includes('reject') || normalized.includes('denied')) {
        setGuideResponse(
          'Insurers must state specific policy clauses for any rejection. Review missing items in the Bill Scanner and escalate unresolved disputes via Bima Bharosa or the Insurance Ombudsman.'
        );
      } else if (normalized.includes('cashless') || normalized.includes('delay') || normalized.includes('30 day')) {
        setGuideResponse(
          'Cashless discharge authorization must be decided within 3 hours of final bill submission, and reimbursement claims within 30 days (with 2% above bank rate penalty interest for delays).'
        );
      } else if (normalized.includes('consumable') || normalized.includes('glove') || normalized.includes('ppe')) {
        setGuideResponse(
          'Non-medical consumables (gloves, PPE, admin fees) are excluded unless you hold a Consumables Rider, though surgical implants remain covered.'
        );
      } else {
        setGuideResponse(
          'Before submitting, confirm your stamped discharge summary, itemized bill, pharmacy invoices with Drug License numbers, and diagnostic lab reports are attached.'
        );
      }
      timerRef.current = null;
    }, 350);
  };

  const handleGenerateGrievanceDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    setGrievanceLoading(true);
    setGrievanceError(null);
    setGrievanceDraftText(null);
    try {
      const res = await apiJson<{ draft?: string; letter?: string; content?: string }>(
        '/api/irdai/grievance-draft',
        {
          method: 'POST',
          body: JSON.stringify({
            insurerName: grievanceInsurer,
            disputedAmountRupees: Number(grievanceAmount) || 0,
            disputeReason: grievanceReason,
            reason: grievanceReason,
          }),
        }
      );
      setGrievanceDraftText(res.draft || res.letter || res.content || 'Draft generated cleanly.');
    } catch (err) {
      setGrievanceError(
        err instanceof ApiError
          ? err.message
          : 'Could not reach grievance generator endpoint on localhost:4000.'
      );
    } finally {
      setGrievanceLoading(false);
    }
  };

  return (
    <div className="pt-18 md:pt-8 pb-24 md:pb-16 bg-[#F4FBF7] min-h-screen">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        <Breadcrumb
          onBackToHome={onBackToHome}
          items={[{ label: 'Help & FAQ', active: true }]}
        />

        <div className="bg-white rounded-2xl border border-slate-200/90 p-5 sm:p-7 shadow-xs space-y-1.5">
          <h1 className="text-2xl sm:text-3xl font-bold font-heading text-slate-900 tracking-tight">
            Help &amp; Frequently Asked Questions
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            Clear answers on hospital bill checks, IRDAI non-payables, room-rent limits, and claim grievance timelines.
          </p>
        </div>

        {/* Live IRDAI Master Circular Highlights */}
        {irdaiRights.length > 0 && (
          <div className="bg-white rounded-2xl p-5 border border-emerald-200/80 shadow-xs space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs sm:text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Scale className="w-4 h-4 text-emerald-700" />
                <span>IRDAI Policyholder Rights</span>
              </p>
              <span className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                Live Circular
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {irdaiRights.slice(0, 4).map((right, idx) => (
                <div
                  key={right.id || idx}
                  className="p-3 rounded-xl bg-emerald-50/50 border border-emerald-200/60 space-y-1 text-xs"
                >
                  <p className="font-semibold text-slate-900">
                    {right.title || right.heading || right.question}
                  </p>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    {right.description || right.summary || right.answer}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Quick Claim Question Lookup */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200/90 shadow-xs space-y-3">
          <p className="text-xs sm:text-sm font-semibold text-slate-900">
            Quick Claim Question Lookup
          </p>

          <form onSubmit={(e) => void handleAskGuide(e)} className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              placeholder="e.g. Room rent deduction, gloves, cashless delay, rejected claim..."
              value={questionQuery}
              onChange={(e) => setQuestionQuery(e.target.value)}
              className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs sm:text-sm text-slate-800 outline-none focus:ring-2 focus:ring-emerald-600 focus:bg-white"
            />
            <button
              type="submit"
              disabled={loading || !questionQuery.trim()}
              className="px-4 py-2.5 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-semibold rounded-xl inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer shrink-0"
            >
              {loading ? (
                <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
              ) : (
                <>
                  <span>Get Answer</span>
                  <Send className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </form>

          {guideResponse && (
            <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-950 text-xs sm:text-sm leading-relaxed animate-fade-in">
              {guideResponse}
            </div>
          )}
        </div>

        {/* Searchable IRDAI Non-Payables Lookup */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200/90 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs sm:text-sm font-semibold text-slate-900 flex items-center gap-2">
              <FileWarning className="w-4 h-4 text-amber-600" />
              <span>IRDAI Schedule I Non-Payables Lookup</span>
            </p>
            {nonPayablesLoading && (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-700" />
            )}
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
            <input
              type="text"
              placeholder="Search items like gloves, admission fee, thermometer, syringe..."
              value={nonPayableQuery}
              onChange={(e) => setNonPayableQuery(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-10 pr-4 py-2.5 text-xs sm:text-sm text-slate-800 outline-none focus:ring-2 focus:ring-emerald-600 focus:bg-white"
            />
          </div>

          {nonPayables.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              {nonPayables.map((item, idx) => (
                <div
                  key={item.id || `${item.name || item.item}-${idx}`}
                  className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 text-xs flex items-start justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 truncate">
                      {item.name || item.item}
                    </p>
                    <p className="text-[11px] text-slate-600 leading-snug">
                      {item.rule || item.reason || item.category || 'IRDAI Annexure I rule'}
                    </p>
                  </div>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${
                      item.isPayable
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : 'bg-rose-50 text-rose-700 border border-rose-200'
                    }`}
                  >
                    {item.isPayable ? 'Payable' : 'Non-Payable'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Insurer Dispute / Grievance Letter Generator */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200/90 shadow-xs space-y-3">
          <button
            type="button"
            onClick={() => setGrievanceOpen((prev) => !prev)}
            className="w-full flex items-center justify-between gap-3 text-left cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-emerald-700" />
              <div>
                <p className="text-xs sm:text-sm font-semibold text-slate-900">
                  Draft Insurer Grievance / Dispute Letter
                </p>
                <p className="text-[11px] text-slate-500">
                  Generate an IRDAI-referenced dispute draft for wrongful claim cuts
                </p>
              </div>
            </div>
            <ChevronDown
              className={`w-4 h-4 text-slate-500 transition-transform ${
                grievanceOpen ? 'rotate-180 text-emerald-700' : ''
              }`}
            />
          </button>

          {grievanceOpen && (
            <form onSubmit={(e) => void handleGenerateGrievanceDraft(e)} className="space-y-3 pt-2 border-t border-slate-100">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Insurer Name
                  </label>
                  <input
                    type="text"
                    value={grievanceInsurer}
                    onChange={(e) => setGrievanceInsurer(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Disputed Amount (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={grievanceAmount}
                    onChange={(e) => setGrievanceAmount(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Dispute Reason
                </label>
                <textarea
                  rows={2}
                  value={grievanceReason}
                  onChange={(e) => setGrievanceReason(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <button
                type="submit"
                disabled={grievanceLoading}
                className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2 cursor-pointer"
              >
                {grievanceLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Generate Grievance Draft</span>
              </button>

              {grievanceError && (
                <p className="text-xs font-semibold text-rose-700">{grievanceError}</p>
              )}

              {grievanceDraftText && (
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2">
                  <pre className="whitespace-pre-wrap font-sans text-xs text-slate-800 leading-relaxed">
                    {grievanceDraftText}
                  </pre>
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(grievanceDraftText);
                        setCopiedLetter(true);
                        setTimeout(() => setCopiedLetter(false), 2000);
                      }}
                      className="inline-flex items-center gap-1 text-xs font-semibold px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-800 hover:bg-slate-100 cursor-pointer"
                    >
                      {copiedLetter ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedLetter ? 'Copied' : 'Copy Letter'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextReport('ClaimSaathi-Grievance-Letter.txt', grievanceDraftText)
                      }
                      className="inline-flex items-center gap-1 text-xs font-semibold px-3 py-1.5 rounded-lg bg-emerald-700 text-white hover:bg-emerald-800 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download TXT</span>
                    </button>
                  </div>
                </div>
              )}
            </form>
          )}
        </div>

        {/* Search & Category Tabs */}
        <div className="space-y-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
            <input
              type="text"
              placeholder="Filter FAQs..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full bg-white border border-slate-200 rounded-xl pl-10 pr-4 py-2.5 text-xs sm:text-sm text-slate-800 outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                  category === cat
                    ? 'bg-emerald-700 text-white'
                    : 'bg-white text-slate-600 border border-slate-200 hover:bg-emerald-50'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {/* FAQ Accordion List */}
        <div className="divide-y divide-slate-200 bg-white border border-slate-200 rounded-2xl overflow-hidden">
          {filteredFaqs.length === 0 ? (
            <div className="text-center py-10 px-4">
              <HelpCircle className="w-7 h-7 text-slate-300 mx-auto mb-2" />
              <p className="text-xs text-slate-500 font-medium">
                No matching questions found for &ldquo;{searchTerm}&rdquo;.
              </p>
            </div>
          ) : (
            filteredFaqs.map((faq) => {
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
            })
          )}
        </div>

        {/* Compact Navigation Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <button
            type="button"
            onClick={onNavigateToAudit}
            className="p-5 bg-white rounded-2xl border border-slate-200 hover:border-emerald-300 text-left space-y-1.5 transition-colors cursor-pointer"
          >
            <p className="text-sm font-semibold text-slate-900 flex items-center justify-between">
              <span>Open Bill Scanner</span>
              <ArrowRight className="w-4 h-4 text-emerald-700" />
            </p>
            <p className="text-xs text-slate-500">
              Upload your hospital bill or verify your document checklist.
            </p>
          </button>

          <button
            type="button"
            onClick={onNavigateToCalculator}
            className="p-5 bg-white rounded-2xl border border-slate-200 hover:border-emerald-300 text-left space-y-1.5 transition-colors cursor-pointer"
          >
            <p className="text-sm font-semibold text-slate-900 flex items-center justify-between">
              <span>Payout Calculator</span>
              <ArrowRight className="w-4 h-4 text-emerald-700" />
            </p>
            <p className="text-xs text-slate-500">
              Estimate room-rent deductions, co-pay, and final payout.
            </p>
          </button>
        </div>
      </div>
    </div>
  );
};
