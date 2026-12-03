import React from 'react';
import { Heart } from 'lucide-react';
import { BrandLogo } from './BrandLogo';

interface FooterProps {
  onNavigatePage?: (page: 'home' | 'audit' | 'calculator' | 'faqs') => void;
  onReplayNavGuide?: () => void;
}

export const Footer: React.FC<FooterProps> = ({ onNavigatePage, onReplayNavGuide }) => {
  const handleNav = (page: 'home' | 'audit' | 'calculator' | 'faqs', sectionId?: string) => {
    if (onNavigatePage) {
      onNavigatePage(page);
    }
    if (sectionId && page === 'home') {
      setTimeout(() => {
        const el = document.getElementById(sectionId);
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      }, 120);
    }
  };

  return (
    <footer className="bg-emerald-950 text-emerald-100/75 text-xs py-10 border-t border-emerald-900">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
        
        <div className="grid grid-cols-1 md:grid-cols-12 gap-8 items-start">
          
          {/* Brand Col */}
          <div className="md:col-span-5 space-y-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-white/95 p-1 flex items-center justify-center shadow-xs">
                <BrandLogo sizeClass="w-full h-full" />
              </div>
              <span className="font-heading text-lg font-bold text-white tracking-tight">
                Claim<span className="text-emerald-300">Saathi</span>
              </span>
            </div>
            <p className="text-xs text-emerald-100/70 leading-relaxed max-w-sm">
              India's health insurance claim checklist and document scanner. Helping policyholders claim their rightful payouts without unfair room rent deductions or TPA delays.
            </p>
          </div>

          {/* Quick Links */}
          <div className="md:col-span-3 space-y-2">
            <p className="font-bold text-white uppercase tracking-wider text-[11px]">Quick Navigation</p>
            <ul className="space-y-1.5 text-xs">
              <li>
                <button onClick={() => handleNav('home', 'how-it-works')} className="hover:text-emerald-300 transition-colors text-left cursor-pointer">
                  How It Works
                </button>
              </li>
              <li>
                <button onClick={() => handleNav('audit')} className="hover:text-emerald-300 transition-colors text-left cursor-pointer">
                  Audit Your Hospital Bill & Documents Now
                </button>
              </li>
              <li>
                <button onClick={() => handleNav('calculator')} className="hover:text-emerald-300 transition-colors text-left cursor-pointer">
                  Reimbursement Payout & Co-pay Calculator
                </button>
              </li>
              <li>
                <button onClick={() => handleNav('home', 'trust-rights')} className="hover:text-emerald-300 transition-colors text-left cursor-pointer">
                  IRDAI Consumer Rights
                </button>
              </li>
              <li>
                <button onClick={() => handleNav('faqs')} className="hover:text-emerald-300 transition-colors text-left cursor-pointer">
                  Frequently Asked Questions
                </button>
              </li>
              {onReplayNavGuide && (
                <li>
                  <button onClick={onReplayNavGuide} className="hover:text-emerald-300 transition-colors text-left cursor-pointer">
                    Navigation Quick Guide
                  </button>
                </li>
              )}
            </ul>
          </div>

          {/* IRDAI Disclaimer */}
          <div className="md:col-span-4 space-y-2 bg-emerald-900/50 p-4 rounded-xl border border-emerald-800/80">
            <p className="font-bold text-emerald-200 text-[11px] uppercase tracking-wider">Regulatory Information</p>
            <p className="text-[11px] text-emerald-100/75 leading-relaxed">
              ClaimSaathi is an independent educational tool providing document auditing based on public IRDAI Master Circular guidelines (2024). We are not an insurance broker or TPA. For legal disputes, escalate via the official Bima Bharosa portal.
            </p>
          </div>

        </div>

        {/* Bottom Bar */}
        <div className="pt-6 border-t border-emerald-900 flex flex-col sm:flex-row items-center justify-between gap-4 text-[11px]">
          <p>© 2026 ClaimSaathi India. All rights reserved.</p>
          <p className="flex items-center gap-1 text-emerald-100/75">
            Made with <Heart className="w-3 h-3 text-rose-400 fill-rose-400" /> for Indian Policyholders
          </p>
        </div>

      </div>
    </footer>
  );
};
