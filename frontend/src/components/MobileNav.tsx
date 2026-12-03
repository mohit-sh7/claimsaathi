import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Home, Calculator, HelpCircle, User, ScanLine, Camera, X } from 'lucide-react';
import { UserProfile } from './AuthModal';

type ActivePage = 'home' | 'audit' | 'calculator' | 'faqs';

interface MobileNavProps {
  activePage: ActivePage;
  currentUser: UserProfile | null;
  onNavigatePage: (page: ActivePage) => void;
  onOpenCameraScan: () => void;
  onOpenAuth: (mode?: 'login' | 'signup') => void;
}

export const MobileNav: React.FC<MobileNavProps> = ({
  activePage,
  currentUser,
  onNavigatePage,
  onOpenCameraScan,
  onOpenAuth,
}) => {
  const isScannerActive = activePage === 'audit';
  const [showCameraHint, setShowCameraHint] = useState(true);

  const handleCenterScanClick = () => {
    setShowCameraHint(false);
    onOpenCameraScan();
  };

  return (
    <div className="md:hidden fixed bottom-3 inset-x-0 z-40 px-3 pointer-events-none pb-[env(safe-area-inset-bottom)]">
      <nav
        aria-label="Mobile navigation"
        className="relative max-w-[400px] mx-auto h-[72px] pointer-events-auto"
      >
        {/* Dark floating pill bar with smooth concave center notch */}
        <svg
          viewBox="0 0 360 72"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="absolute inset-0 w-full h-full drop-shadow-[0_12px_28px_rgba(15,23,42,0.28)]"
        >
          <path
            d="M 24,10
               L 120,10
               C 142,10 148,44 180,44
               C 212,44 218,10 240,10
               L 336,10
               Q 360,10 360,34
               L 360,48
               Q 360,72 336,72
               L 24,72
               Q 0,72 0,48
               L 0,34
               Q 0,10 24,10 Z"
            fill="#07221A"
          />
        </svg>

        {/* Elevated Center Scan FAB */}
        <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 z-20 flex items-center justify-center">
          {/* Mobile-only floating indicator pointing to the bottom Scan button */}
          <AnimatePresence>
            {showCameraHint && (
              <motion.div
                initial={{ opacity: 0, y: 6, scale: 0.94 }}
                animate={{ opacity: 1, y: [0, -4, 0], scale: 1 }}
                exit={{ opacity: 0, y: 4, scale: 0.94 }}
                transition={{
                  opacity: { duration: 0.2 },
                  y: { duration: 2.2, repeat: Infinity, ease: 'easeInOut' },
                }}
                className="absolute -top-11 left-1/2 -translate-x-1/2 whitespace-nowrap z-30"
              >
                <div className="relative flex items-center gap-1.5 bg-[#07221A] text-white border border-emerald-400/50 shadow-[0_8px_20px_rgba(6,78,59,0.4)] rounded-full pl-2.5 pr-1.5 py-1 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={handleCenterScanClick}
                    className="inline-flex items-center gap-1.5 text-emerald-100 hover:text-white cursor-pointer"
                  >
                    <Camera className="w-3 h-3 text-emerald-400 shrink-0" />
                    <span>Tap Scan to open camera</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowCameraHint(false);
                    }}
                    aria-label="Dismiss camera hint"
                    className="w-4 h-4 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-slate-300 cursor-pointer"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                  {/* Downward pointer arrow toward center Scan FAB */}
                  <span
                    aria-hidden="true"
                    className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-2 h-2 bg-[#07221A] border-r border-b border-emerald-400/50 rotate-45"
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Subtle ambient pulse ring */}
          <motion.span
            aria-hidden="true"
            animate={{ scale: [1, 1.18, 1], opacity: [0.45, 0, 0.45] }}
            transition={{ duration: 2.4, repeat: Infinity, ease: 'easeInOut' }}
            className="absolute inset-0 rounded-full bg-emerald-500/40 pointer-events-none"
          />

          <motion.button
            type="button"
            onClick={handleCenterScanClick}
            whileHover={{ scale: 1.07 }}
            whileTap={{ scale: 0.9 }}
            transition={{ type: 'spring', stiffness: 420, damping: 22 }}
            aria-label="Open Bill Scanner"
            className={`relative w-14 h-14 rounded-full flex items-center justify-center shadow-[0_8px_20px_rgba(5,150,105,0.45)] border-2 cursor-pointer overflow-hidden ${
              isScannerActive
                ? 'bg-emerald-500 text-white border-emerald-200'
                : 'bg-emerald-600 text-white border-white/20'
            }`}
          >
            {/* Animated scan-beam sweep across the center icon */}
            <motion.span
              aria-hidden="true"
              animate={{ y: [-14, 14, -14] }}
              transition={{ duration: 2.2, repeat: Infinity, ease: 'easeInOut' }}
              className="absolute inset-x-2.5 h-[2px] bg-white/75 rounded-full shadow-[0_0_8px_rgba(255,255,255,0.9)] pointer-events-none"
            />
            <ScanLine className="w-6 h-6 relative z-10 stroke-[2.2]" />
          </motion.button>
        </div>

        {/* 4 Flanking Icon Controls (2 Left, 2 Right) */}
        <div className="relative z-10 grid grid-cols-5 items-center h-full pt-2.5 px-2">
          {/* Left 1: Home */}
          <button
            type="button"
            onClick={() => onNavigatePage('home')}
            aria-label="Home"
            aria-current={activePage === 'home' ? 'page' : undefined}
            className="flex flex-col items-center justify-center h-12 relative cursor-pointer group"
          >
            <Home
              className={`w-5 h-5 transition-colors duration-200 ${
                activePage === 'home'
                  ? 'text-emerald-400'
                  : 'text-slate-300/80 group-hover:text-white'
              }`}
            />
            {activePage === 'home' && (
              <motion.span
                layoutId="mobile-nav-indicator"
                transition={{ type: 'spring', stiffness: 450, damping: 30 }}
                className="absolute bottom-1.5 w-3.5 h-[2.5px] rounded-full bg-emerald-400"
              />
            )}
          </button>

          {/* Left 2: Calculator */}
          <button
            type="button"
            onClick={() => onNavigatePage('calculator')}
            aria-label="Payout Calculator"
            aria-current={activePage === 'calculator' ? 'page' : undefined}
            className="flex flex-col items-center justify-center h-12 relative cursor-pointer group"
          >
            <Calculator
              className={`w-5 h-5 transition-colors duration-200 ${
                activePage === 'calculator'
                  ? 'text-emerald-400'
                  : 'text-slate-300/80 group-hover:text-white'
              }`}
            />
            {activePage === 'calculator' && (
              <motion.span
                layoutId="mobile-nav-indicator"
                transition={{ type: 'spring', stiffness: 450, damping: 30 }}
                className="absolute bottom-1.5 w-3.5 h-[2.5px] rounded-full bg-emerald-400"
              />
            )}
          </button>

          {/* Center Spacer under the Elevated Scan Button */}
          <div aria-hidden="true" className="flex items-end justify-center h-12 pb-1">
            <span className={`text-[10px] font-semibold tracking-wide ${
              isScannerActive ? 'text-emerald-400' : 'text-slate-400'
            }`}>
              Scan
            </span>
          </div>

          {/* Right 1: Help / FAQ */}
          <button
            type="button"
            onClick={() => onNavigatePage('faqs')}
            aria-label="Help & FAQ"
            aria-current={activePage === 'faqs' ? 'page' : undefined}
            className="flex flex-col items-center justify-center h-12 relative cursor-pointer group"
          >
            <HelpCircle
              className={`w-5 h-5 transition-colors duration-200 ${
                activePage === 'faqs'
                  ? 'text-emerald-400'
                  : 'text-slate-300/80 group-hover:text-white'
              }`}
            />
            {activePage === 'faqs' && (
              <motion.span
                layoutId="mobile-nav-indicator"
                transition={{ type: 'spring', stiffness: 450, damping: 30 }}
                className="absolute bottom-1.5 w-3.5 h-[2.5px] rounded-full bg-emerald-400"
              />
            )}
          </button>

          {/* Right 2: Account */}
          <button
            type="button"
            onClick={() => onOpenAuth('login')}
            aria-label={currentUser ? `Account (${currentUser.name})` : 'Sign in'}
            className="flex flex-col items-center justify-center h-12 relative cursor-pointer group"
          >
            {currentUser ? (
              <span className="w-6 h-6 rounded-full bg-emerald-500/20 border border-emerald-400/60 text-emerald-300 text-[11px] font-bold flex items-center justify-center">
                {currentUser.name.charAt(0).toUpperCase()}
              </span>
            ) : (
              <User className="w-5 h-5 text-slate-300/80 group-hover:text-white transition-colors duration-200" />
            )}
          </button>
        </div>
      </nav>
    </div>
  );
};
