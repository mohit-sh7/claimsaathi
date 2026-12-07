/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import Lenis from 'lenis';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

import { Navbar } from './components/Navbar';
import { MobileNav } from './components/MobileNav';
import { HeroSection } from './components/HeroSection';
import { HowItWorksSection } from './components/HowItWorksSection';
import { InteractiveAuditWidget } from './components/InteractiveAuditWidget';
import { PayoutCalculator } from './components/PayoutCalculator';
import { TrustPrivacySection } from './components/TrustPrivacySection';
import { TestimonialsSection } from './components/TestimonialsSection';
import { FAQSection } from './components/FAQSection';
import { FinalCTA } from './components/FinalCTA';
import { Footer } from './components/Footer';
import { AuditModal } from './components/AuditModal';
import { AuthModal, UserProfile } from './components/AuthModal';
import { NavbarOnboarding } from './components/NavbarOnboarding';
import { ScanSessionProvider } from './context/ScanSessionContext';
import { ScanLine, Calculator, ArrowRight } from 'lucide-react';
import {
  StoredUserProfile,
  apiJson,
  clearAuthSession,
  getStoredSession,
  registerUnauthorizedHandler,
  saveAuthSession,
} from './lib/api';
import { completeFirebaseEmailLinkIfPresent } from './lib/firebaseAuth';

import { AuditPage } from './pages/AuditPage';
import { CalculatorPage } from './pages/CalculatorPage';
import { FAQPage } from './pages/FAQPage';

gsap.registerPlugin(ScrollTrigger);

type ActivePage = 'home' | 'audit' | 'calculator' | 'faqs';

const NAV_TOUR_STORAGE_KEY = 'claimsaathi_nav_tour_v1';
const AUTO_AUTH_PROMPT_SESSION_KEY = 'claimsaathi_auto_auth_prompt_v1';

export default function App() {
  const [activePage, setActivePage] = useState<ActivePage>('home');
  const [homeToolTab, setHomeToolTab] = useState<'scanner' | 'calculator'>('scanner');
  const [auditModalOpen, setAuditModalOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(() => {
    return getStoredSession()?.user ?? null;
  });
  const [showNavOnboarding, setShowNavOnboarding] = useState(false);
  const [mobileCameraRequested, setMobileCameraRequested] = useState(false);
  const lenisRef = useRef<Lenis | null>(null);

  // Register global 401 handler and validate stored token via GET /api/auth/me
  useEffect(() => {
    registerUnauthorizedHandler(() => {
      setCurrentUser(null);
      setAuthMode('login');
      setAuthModalOpen(true);
    });

    const session = getStoredSession();
    let cancelled = false;

    completeFirebaseEmailLinkIfPresent()
      .then(async (fbResult) => {
        if (cancelled || !fbResult) return;
        const authRes = await apiJson<{
          token: string;
          user: StoredUserProfile;
        }>(
          '/api/auth/firebase',
          {
            method: 'POST',
            body: JSON.stringify({
              idToken: fbResult.idToken,
              name: fbResult.name,
            }),
          },
          { skipUnauthorizedCallback: true }
        );
        if (cancelled || !authRes.token) return;
        const userObj: StoredUserProfile = {
          ...authRes.user,
          email: authRes.user?.email || fbResult.email,
          name: authRes.user?.name || fbResult.name,
          isVerified: true,
        };
        saveAuthSession(authRes.token, userObj, true);
        setCurrentUser(userObj);
        setAuthModalOpen(false);
      })
      .catch(() => {
        // Ignore invalid/expired email link or keep normal sign-in flow
      });

    if (!session?.token) {
      return () => {
        cancelled = true;
        registerUnauthorizedHandler(null);
      };
    }

    apiJson<{ user?: StoredUserProfile } & StoredUserProfile>('/api/auth/me')
      .then((res) => {
        if (cancelled) return;
        const verifiedUser = res.user ?? res;
        if (verifiedUser?.email || verifiedUser?.name) {
          setCurrentUser((prev) => ({
            ...prev,
            ...verifiedUser,
            isVerified: true,
          }));
        }
      })
      .catch(() => {
        // 401 is handled by registerUnauthorizedHandler; network offline keeps cached profile cleanly
      });

    return () => {
      cancelled = true;
      registerUnauthorizedHandler(null);
    };
  }, []);

  useEffect(() => {
    try {
      const seen = window.localStorage.getItem(NAV_TOUR_STORAGE_KEY);
      if (seen !== '1') {
        const timer = window.setTimeout(() => setShowNavOnboarding(true), 700);
        return () => window.clearTimeout(timer);
      }
    } catch {
      // Ignore storage access errors in private browsing
    }
  }, []);

  const handleCloseNavOnboarding = () => {
    setShowNavOnboarding(false);
    try {
      window.localStorage.setItem(NAV_TOUR_STORAGE_KEY, '1');
    } catch {
      // Ignore storage access errors
    }
  };

  // Automatically prompt the login screen after 15s for signed-out guests
  useEffect(() => {
    if (currentUser || authModalOpen || showNavOnboarding || auditModalOpen) {
      return;
    }

    try {
      if (window.sessionStorage.getItem(AUTO_AUTH_PROMPT_SESSION_KEY) === '1') {
        return;
      }
    } catch {
      // Ignore sessionStorage restrictions
    }

    const timer = window.setTimeout(() => {
      try {
        window.sessionStorage.setItem(AUTO_AUTH_PROMPT_SESSION_KEY, '1');
      } catch {
        // Ignore sessionStorage restrictions
      }
      setAuthMode('login');
      setAuthModalOpen(true);
    }, 15000);

    return () => window.clearTimeout(timer);
  }, [currentUser, authModalOpen, showNavOnboarding, auditModalOpen]);

  useEffect(() => {
    // Respect user prefers-reduced-motion
    const isReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (isReduced) return;

    // Initialize Lenis smooth inertial scrolling
    const lenis = new Lenis({
      duration: 1.2,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      smoothWheel: true,
    });
    lenisRef.current = lenis;

    lenis.on('scroll', ScrollTrigger.update);

    const updateTicker = (time: number) => {
      lenis.raf(time * 1000);
    };

    gsap.ticker.add(updateTicker);
    gsap.ticker.lagSmoothing(0);

    return () => {
      gsap.ticker.remove(updateTicker);
      lenis.destroy();
      lenisRef.current = null;
    };
  }, []);

  // Recalculate ScrollTrigger positions when returning to home or switching tools/pages
  useEffect(() => {
    if (lenisRef.current) {
      lenisRef.current.scrollTo(0, { immediate: true });
    } else {
      window.scrollTo(0, 0);
    }

    if (activePage === 'home') {
      const rafId = requestAnimationFrame(() => {
        ScrollTrigger.refresh();
      });
      return () => cancelAnimationFrame(rafId);
    }
  }, [activePage]);

  useEffect(() => {
    if (activePage !== 'home') return;
    const rafId = requestAnimationFrame(() => {
      ScrollTrigger.refresh();
    });
    return () => cancelAnimationFrame(rafId);
  }, [activePage, homeToolTab]);

  const navigateToPage = (page: ActivePage) => {
    setActivePage(page);
  };

  const handleOpenCalculator = () => {
    navigateToPage('calculator');
  };

  const handleOpenAudit = () => {
    navigateToPage('audit');
  };

  const handleOpenQuickAudit = () => {
    setAuditModalOpen(true);
  };

  const handleOpenMobileCameraScan = () => {
    setActivePage('audit');
    setMobileCameraRequested(true);
  };

  const handleOpenAuth = (mode: 'login' | 'signup' = 'login') => {
    setAuthMode(mode);
    setAuthModalOpen(true);
  };

  const handleLogout = () => {
    setCurrentUser(null);
    clearAuthSession();
  };

  return (
    <ScanSessionProvider
      isAuthenticated={Boolean(currentUser)}
      defaultInsurerName={currentUser?.insurer}
      onRequireAuth={() => handleOpenAuth('login')}
    >
    <div className="min-h-screen bg-[#F4FBF7] text-slate-900 font-sans antialiased overflow-x-clip pb-24 md:pb-0 selection:bg-emerald-500/20 selection:text-emerald-900">
      
      {/* Navigation Header */}
      <Navbar
        currentUser={currentUser}
        activePage={activePage}
        onNavigatePage={navigateToPage}
        onOpenAuth={handleOpenAuth}
        onLogout={handleLogout}
        onOpenAudit={() => handleOpenAudit()}
        onOpenQuickAudit={handleOpenQuickAudit}
        onOpenCalculator={handleOpenCalculator}
      />

      {/* Page Routing (clearance for desktop left rail & mobile bars) */}
      <div className="md:pl-[92px]">
      <main>
        {activePage === 'home' && (
          <>
            <HeroSection
              onOpenAudit={handleOpenAudit}
              onOpenCalculator={handleOpenCalculator}
            />
            <HowItWorksSection />

            {/* Progressive-Disclosure Tool Switcher */}
            <section className="py-12 sm:py-16 bg-[#F4FBF7]">
              <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="inline-flex p-1 bg-white border border-emerald-200/80 rounded-xl shadow-2xs self-start">
                    <button
                      type="button"
                      onClick={() => setHomeToolTab('scanner')}
                      className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                        homeToolTab === 'scanner'
                          ? 'bg-emerald-700 text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <ScanLine className="w-4 h-4" />
                      <span>Document Scanner</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setHomeToolTab('calculator')}
                      className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                        homeToolTab === 'calculator'
                          ? 'bg-emerald-700 text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Calculator className="w-4 h-4" />
                      <span>Payout Estimator</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => (homeToolTab === 'scanner' ? handleOpenAudit() : handleOpenCalculator())}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 hover:underline cursor-pointer self-start sm:self-auto"
                  >
                    <span>
                      {homeToolTab === 'scanner' ? 'Open full Bill Scanner page' : 'Open full Calculator with insurer presets'}
                    </span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {homeToolTab === 'scanner' ? (
                <InteractiveAuditWidget embedded />
              ) : (
                <PayoutCalculator embedded />
              )}
            </section>

            <TrustPrivacySection />
            <TestimonialsSection />
            <FAQSection onViewAllFaqs={() => navigateToPage('faqs')} />
            <FinalCTA
              onOpenAudit={() => handleOpenAudit()}
              onOpenCalculator={handleOpenCalculator}
            />
          </>
        )}

        {activePage === 'audit' && (
          <AuditPage
            currentUser={currentUser}
            onRequireAuth={() => handleOpenAuth('login')}
            onBackToHome={() => navigateToPage('home')}
            onNavigateToCalculator={() => navigateToPage('calculator')}
            autoOpenCamera={mobileCameraRequested}
            onAutoOpenCameraHandled={() => setMobileCameraRequested(false)}
          />
        )}

        {activePage === 'calculator' && (
          <CalculatorPage
            onBackToHome={() => navigateToPage('home')}
            onNavigateToAudit={() => navigateToPage('audit')}
          />
        )}

        {activePage === 'faqs' && (
          <FAQPage
            onBackToHome={() => navigateToPage('home')}
            onNavigateToAudit={() => navigateToPage('audit')}
            onNavigateToCalculator={() => navigateToPage('calculator')}
          />
        )}
      </main>

      {/* Footer */}
      <Footer
        onNavigatePage={navigateToPage}
        onReplayNavGuide={() => setShowNavOnboarding(true)}
      />
      </div>

      {/* Mobile Bottom Navigation */}
      <MobileNav
        activePage={activePage}
        currentUser={currentUser}
        onNavigatePage={navigateToPage}
        onOpenCameraScan={handleOpenMobileCameraScan}
        onOpenAuth={handleOpenAuth}
      />

      {/* Lightweight Navbar Onboarding Coachmark */}
      <NavbarOnboarding
        isOpen={showNavOnboarding}
        onClose={handleCloseNavOnboarding}
      />

      {/* Interactive Free Document Audit Modal */}
      <AuditModal
        isOpen={auditModalOpen}
        onClose={() => setAuditModalOpen(false)}
        currentUser={currentUser}
        onRequireAuth={() => handleOpenAuth('login')}
      />

      {/* Login / Sign Up Modal */}
      <AuthModal
        isOpen={authModalOpen}
        initialMode={authMode}
        onClose={() => setAuthModalOpen(false)}
        onLoginSuccess={(user) => {
          setCurrentUser(user);
        }}
      />

    </div>
    </ScanSessionProvider>
  );
}


