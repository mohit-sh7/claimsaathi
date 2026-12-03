import React, { useState, useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import {
  Home,
  Calculator,
  ScanLine,
  Scale,
  HelpCircle,
  User,
  UserCheck,
  LogOut,
  FileCheck,
  Bell,
  Check,
  Loader2,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { UserProfile } from './AuthModal';
import { NotificationItemDto, apiJson, getAuthToken } from '../lib/api';
import { useScanSession } from '../context/ScanSessionContext';

type ActivePage = 'home' | 'audit' | 'calculator' | 'faqs';

interface NavbarProps {
  currentUser: UserProfile | null;
  activePage?: ActivePage;
  onNavigatePage?: (page: ActivePage) => void;
  onOpenAuth: (mode?: 'login' | 'signup') => void;
  onLogout: () => void;
  onOpenAudit: () => void;
  onOpenQuickAudit?: () => void;
  onOpenCalculator: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentUser,
  activePage = 'home',
  onNavigatePage,
  onOpenAuth,
  onLogout,
  onOpenAudit,
  onOpenQuickAudit,
}) => {
  const [scrolled, setScrolled] = useState(false);
  const [userDropdownOpen, setUserDropdownOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [showReadNotifs, setShowReadNotifs] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItemDto[]>([]);
  const desktopDropdownRef = useRef<HTMLDivElement>(null);
  const mobileDropdownRef = useRef<HTMLDivElement>(null);
  const desktopNotifRef = useRef<HTMLDivElement>(null);
  const mobileNotifRef = useRef<HTMLDivElement>(null);

  const { live, notificationVersion } = useScanSession();
  const isBackgroundScanning = live.scanPhase === 'scanning';

  const isNotifRead = (n: NotificationItemDto) => Boolean(n.read ?? n.isRead ?? n.readAt);

  useEffect(() => {
    if (!currentUser || !getAuthToken()) {
      setNotifications([]);
      return;
    }

    let cancelled = false;
    apiJson<{ notifications?: NotificationItemDto[]; items?: NotificationItemDto[] } | NotificationItemDto[]>(
      '/api/notifications',
      {},
      { skipUnauthorizedCallback: true }
    )
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res) ? res : res.notifications || res.items || [];
        setNotifications(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        // Silent graceful fallback
      });

    return () => {
      cancelled = true;
    };
  }, [currentUser, notificationVersion]);

  const unreadNotifications = notifications.filter((n) => !isNotifRead(n));
  const readNotificationsCount = notifications.length - unreadNotifications.length;
  const visibleNotifications = showReadNotifs ? notifications : unreadNotifications;
  const unreadCount = unreadNotifications.length;

  const handleMarkNotificationRead = async (id: string) => {
    const readTimestamp = new Date().toISOString();
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, read: true, isRead: true, readAt: readTimestamp } : n))
    );
    try {
      await apiJson(`/api/notifications/${encodeURIComponent(id)}/read`, {
        method: 'PATCH',
      });
    } catch {
      // Keep optimistic state if offline
    }
  };

  const handleMarkAllNotificationsRead = async () => {
    const readTimestamp = new Date().toISOString();
    setNotifications((prev) =>
      prev.map((n) => ({ ...n, read: true, isRead: true, readAt: n.readAt ?? readTimestamp }))
    );
    try {
      await apiJson('/api/notifications/read-all', {
        method: 'PATCH',
      });
    } catch {
      // Keep optimistic state if offline
    }
  };

  useEffect(() => {
    const handleScroll = () => {
      setScrolled(window.scrollY > 24);
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  useEffect(() => {
    if (!userDropdownOpen && !notifOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      const insideDesktop = desktopDropdownRef.current?.contains(target);
      const insideMobile = mobileDropdownRef.current?.contains(target);
      const insideDesktopNotif = desktopNotifRef.current?.contains(target);
      const insideMobileNotif = mobileNotifRef.current?.contains(target);
      if (!insideDesktop && !insideMobile) {
        setUserDropdownOpen(false);
      }
      if (!insideDesktopNotif && !insideMobileNotif) {
        setNotifOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setUserDropdownOpen(false);
        setNotifOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [userDropdownOpen, notifOpen]);

  const handleNavClick = (page: ActivePage, sectionId?: string) => {
    setUserDropdownOpen(false);
    if (onNavigatePage) {
      onNavigatePage(page);
    }
    if (sectionId && page === 'home') {
      setTimeout(() => {
        const element = document.getElementById(sectionId);
        if (element) {
          element.scrollIntoView({ behavior: 'smooth' });
        }
      }, 120);
    }
  };

  const handleScanClick = () => {
    setUserDropdownOpen(false);
    if (activePage === 'audit' && onOpenQuickAudit) {
      onOpenQuickAudit();
    } else {
      onOpenAudit();
    }
  };

  return (
    <>
      {/* ================================================================ */}
      {/* DESKTOP LEFT-HAND FLOATING VERTICAL RAIL (Reference Inspired)    */}
      {/* ================================================================ */}
      <aside
        aria-label="Primary sidebar navigation"
        className="hidden md:flex fixed left-3 top-3 bottom-3 w-[76px] z-50 flex-col items-center justify-between py-4 px-2 rounded-[28px] bg-white/95 backdrop-blur-xl border border-emerald-200/70 shadow-[0_10px_35px_rgba(6,78,59,0.08)]"
      >
        {/* Top: Brand Icon */}
        <button
          type="button"
          onClick={() => handleNavClick('home')}
          aria-label="ClaimSaathi Home"
          title="ClaimSaathi"
          className="w-11 h-11 rounded-2xl bg-[#F4FBF7] border border-emerald-200/80 flex items-center justify-center shadow-2xs p-1.5 hover:scale-105 active:scale-95 transition-transform cursor-pointer shrink-0"
        >
          <BrandLogo sizeClass="w-full h-full" />
        </button>

        {/* Middle: Navigation Stack with Big Animated Center Scan Button */}
        <nav className="flex flex-col items-center gap-2 w-full my-auto">
          {/* Home */}
          <button
            type="button"
            onClick={() => handleNavClick('home')}
            aria-current={activePage === 'home' ? 'page' : undefined}
            className={`w-full py-2.5 rounded-2xl flex flex-col items-center justify-center gap-1 transition-all cursor-pointer ${
              activePage === 'home'
                ? 'bg-[#F4FBF7] text-emerald-900 shadow-2xs border border-emerald-200/80'
                : 'text-slate-500 hover:text-emerald-900 hover:bg-emerald-50/60'
            }`}
          >
            <Home className="w-[18px] h-[18px] stroke-[2]" />
            <span className="text-[10px] font-semibold leading-none">Home</span>
          </button>

          {/* Calculator */}
          <button
            type="button"
            onClick={() => handleNavClick('calculator')}
            aria-current={activePage === 'calculator' ? 'page' : undefined}
            className={`w-full py-2.5 rounded-2xl flex flex-col items-center justify-center gap-1 transition-all cursor-pointer ${
              activePage === 'calculator'
                ? 'bg-[#F4FBF7] text-emerald-900 shadow-2xs border border-emerald-200/80'
                : 'text-slate-500 hover:text-emerald-900 hover:bg-emerald-50/60'
            }`}
          >
            <Calculator className="w-[18px] h-[18px] stroke-[2]" />
            <span className="text-[10px] font-semibold leading-none">Calc</span>
          </button>

          {/* Subtle Divider */}
          <div className="w-8 h-px bg-emerald-200/70 my-1" />

          {/* BIG CENTER SCAN LOGO (Distinct Contrasting Color + Animation) */}
          <div className="flex flex-col items-center gap-1 py-1">
            <div className="relative flex items-center justify-center">
              {/* Breathing glow halo */}
              <motion.span
                aria-hidden="true"
                animate={{ scale: [1, 1.22, 1], opacity: [0.4, 0.08, 0.4] }}
                transition={{ duration: 2.5, repeat: Infinity, ease: 'easeInOut' }}
                className="absolute inset-0 rounded-full bg-gradient-to-tr from-emerald-500 via-teal-400 to-emerald-300 blur-md pointer-events-none"
              />

              <motion.button
                type="button"
                onClick={handleScanClick}
                whileHover={{ scale: 1.09, rotate: 2 }}
                whileTap={{ scale: 0.92 }}
                transition={{ type: 'spring', stiffness: 400, damping: 20 }}
                aria-label="Open Bill Scanner"
                title="Bill Scanner"
                aria-current={activePage === 'audit' ? 'page' : undefined}
                className={`relative w-13 h-13 rounded-full flex items-center justify-center text-white shadow-[0_8px_22px_rgba(5,150,105,0.4)] cursor-pointer overflow-hidden border-2 ${
                  activePage === 'audit'
                    ? 'bg-gradient-to-tr from-emerald-600 via-emerald-500 to-teal-500 border-white'
                    : 'bg-gradient-to-tr from-emerald-800 via-emerald-600 to-teal-600 border-white/85'
                }`}
              >
                {/* Animated laser scan sweep */}
                <motion.span
                  aria-hidden="true"
                  animate={{ y: [-14, 14, -14] }}
                  transition={{ duration: 2.1, repeat: Infinity, ease: 'easeInOut' }}
                  className="absolute inset-x-2.5 h-[2px] bg-white/80 rounded-full shadow-[0_0_8px_rgba(255,255,255,0.95)] pointer-events-none"
                />
                <ScanLine className="w-6 h-6 relative z-10 stroke-[2.2]" />
              </motion.button>
            </div>
            <span
              className={`text-[10px] font-bold leading-none mt-0.5 ${
                activePage === 'audit' ? 'text-emerald-700' : 'text-emerald-900'
              }`}
            >
              {isBackgroundScanning ? `${live.scanProgress}%` : 'Scan'}
            </span>
          </div>

          {/* Subtle Divider */}
          <div className="w-8 h-px bg-emerald-200/70 my-1" />

          {/* IRDAI Rights */}
          <button
            type="button"
            onClick={() => handleNavClick('home', 'trust-rights')}
            className="w-full py-2.5 rounded-2xl flex flex-col items-center justify-center gap-1 text-slate-500 hover:text-emerald-900 hover:bg-emerald-50/60 transition-all cursor-pointer"
          >
            <Scale className="w-[18px] h-[18px] stroke-[2]" />
            <span className="text-[10px] font-semibold leading-none">Rights</span>
          </button>

          {/* Help & FAQ */}
          <button
            type="button"
            onClick={() => handleNavClick('faqs')}
            aria-current={activePage === 'faqs' ? 'page' : undefined}
            className={`w-full py-2.5 rounded-2xl flex flex-col items-center justify-center gap-1 transition-all cursor-pointer ${
              activePage === 'faqs'
                ? 'bg-[#F4FBF7] text-emerald-900 shadow-2xs border border-emerald-200/80'
                : 'text-slate-500 hover:text-emerald-900 hover:bg-emerald-50/60'
            }`}
          >
            <HelpCircle className="w-[18px] h-[18px] stroke-[2]" />
            <span className="text-[10px] font-semibold leading-none">FAQ</span>
          </button>
        </nav>

        {/* Bottom: Notifications & Account / Sign In */}
        <div className="relative w-full space-y-2" ref={desktopDropdownRef}>
          {currentUser && (
            <div className="relative flex justify-center" ref={desktopNotifRef}>
              <button
                type="button"
                onClick={() => setNotifOpen((prev) => !prev)}
                aria-label="Notifications"
                className="relative w-10 h-10 rounded-2xl bg-[#F4FBF7] hover:bg-emerald-50 border border-emerald-200/80 flex items-center justify-center text-emerald-900 transition-colors cursor-pointer"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center">
                    {unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute left-full bottom-0 ml-3 w-80 bg-white rounded-2xl shadow-xl border border-slate-200 p-2.5 z-50 animate-fade-in">
                  <div className="flex items-center justify-between gap-2 px-2 pb-2 border-b border-slate-100">
                    <span className="text-xs font-bold text-slate-900">Notifications</span>
                    <div className="flex items-center gap-2">
                      {unreadCount > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleMarkAllNotificationsRead()}
                          className="text-[10px] font-semibold text-emerald-700 hover:underline cursor-pointer"
                        >
                          Mark all read
                        </button>
                      )}
                      <span className="text-[10px] font-semibold text-slate-600">
                        {unreadCount} unread
                      </span>
                    </div>
                  </div>
                  <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
                    {visibleNotifications.length === 0 ? (
                      <p className="text-xs text-slate-500 text-center py-4">
                        {unreadCount === 0 && notifications.length > 0
                          ? 'All notifications read.'
                          : 'No notifications right now.'}
                      </p>
                    ) : (
                      visibleNotifications.map((n) => {
                        const isRead = isNotifRead(n);
                        return (
                          <div
                            key={n.id}
                            className={`p-2 text-xs flex items-start justify-between gap-2 ${
                              isRead ? 'opacity-60' : 'bg-emerald-50/40'
                            }`}
                          >
                            <div className="min-w-0">
                              {n.title && (
                                <p className="font-semibold text-slate-900 truncate">{n.title}</p>
                              )}
                              <p className="text-[11px] text-slate-600 leading-snug">{n.message}</p>
                            </div>
                            {!isRead && (
                              <button
                                type="button"
                                onClick={() => void handleMarkNotificationRead(n.id)}
                                title="Mark as read"
                                className="p-1 rounded-md text-emerald-700 hover:bg-emerald-100 cursor-pointer shrink-0"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                  {readNotificationsCount > 0 && (
                    <div className="pt-2 mt-1 border-t border-slate-100 flex justify-end px-1">
                      <button
                        type="button"
                        onClick={() => setShowReadNotifs((prev) => !prev)}
                        className="text-[10px] font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                      >
                        {showReadNotifs
                          ? 'Hide read notifications'
                          : `Show read (${readNotificationsCount})`}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {currentUser ? (
            <>
              <button
                type="button"
                onClick={() => setUserDropdownOpen((prev) => !prev)}
                className="w-full py-2 rounded-2xl flex flex-col items-center justify-center gap-1 text-slate-700 hover:bg-white/70 transition-all cursor-pointer"
              >
                <div className="w-8 h-8 rounded-full bg-slate-900 text-white text-xs font-bold flex items-center justify-center">
                  {currentUser.name.charAt(0).toUpperCase()}
                </div>
                <span className="text-[10px] font-semibold leading-none max-w-full truncate px-1">
                  Account
                </span>
              </button>

              {userDropdownOpen && (
                <div className="absolute left-full bottom-0 ml-3 w-56 bg-white rounded-2xl shadow-xl border border-slate-200 p-2 z-50 animate-fade-in">
                  <div className="px-3 py-2 border-b border-slate-100 mb-1">
                    <p className="text-xs font-semibold text-slate-900 truncate">{currentUser.name}</p>
                    <p className="text-[11px] text-slate-500 truncate">{currentUser.email}</p>
                    {currentUser.insurer && (
                      <div className="mt-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 text-[10px] font-semibold">
                        <UserCheck className="w-3 h-3" />
                        <span>{currentUser.insurer}</span>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setUserDropdownOpen(false);
                      onOpenAudit();
                    }}
                    className="w-full text-left px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-lg flex items-center gap-2 cursor-pointer"
                  >
                    <FileCheck className="w-4 h-4 text-emerald-700" />
                    <span>Saved Claim Checklist</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setUserDropdownOpen(false);
                      onLogout();
                    }}
                    className="w-full text-left px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 rounded-lg flex items-center gap-2 cursor-pointer"
                  >
                    <LogOut className="w-4 h-4 text-rose-500" />
                    <span>Sign Out</span>
                  </button>
                </div>
              )}
            </>
          ) : (
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              className="w-full py-2.5 rounded-2xl flex flex-col items-center justify-center gap-1 text-slate-500 hover:text-slate-900 hover:bg-white/70 transition-all cursor-pointer"
            >
              <User className="w-[18px] h-[18px] stroke-[2]" />
              <span className="text-[10px] font-semibold leading-none">Sign in</span>
            </button>
          )}
        </div>
      </aside>

      {/* ================================================================ */}
      {/* MOBILE COMPACT TOP BAR (< md, paired with notched bottom MobileNav) */}
      {/* ================================================================ */}
      <header
        className={`md:hidden fixed top-0 left-0 right-0 z-50 transition-all duration-200 ${
          scrolled
            ? 'bg-white/95 backdrop-blur-md border-b border-emerald-100 shadow-xs'
            : 'bg-[#F4FBF7]/90 backdrop-blur-md border-b border-emerald-100/80'
        }`}
      >
        <div className="px-4 h-14 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => handleNavClick('home')}
            className="flex items-center gap-2 cursor-pointer text-left"
            aria-label="ClaimSaathi Home"
          >
            <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-white border border-slate-200/80 p-1 shadow-2xs">
              <BrandLogo sizeClass="w-full h-full" />
            </div>
            <span className="font-heading text-base font-bold tracking-tight text-slate-900">
              ClaimSaathi
            </span>
          </button>

          <div className="flex items-center gap-2" ref={mobileDropdownRef}>
            {currentUser && (
              <div className="relative" ref={mobileNotifRef}>
                <button
                  type="button"
                  onClick={() => setNotifOpen((prev) => !prev)}
                  aria-label="Notifications"
                  className="relative w-8 h-8 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-700 cursor-pointer"
                >
                  <Bell className="w-4 h-4" />
                  {unreadCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-rose-600 text-white text-[9px] font-bold flex items-center justify-center">
                      {unreadCount}
                    </span>
                  )}
                </button>

                {notifOpen && (
                  <div className="absolute right-0 mt-2 w-72 bg-white rounded-xl shadow-lg border border-slate-200 p-2 z-50 animate-fade-in">
                    <div className="flex items-center justify-between gap-2 px-2 pb-1.5 border-b border-slate-100">
                      <span className="text-xs font-bold text-slate-900">Notifications</span>
                      <div className="flex items-center gap-2">
                        {unreadCount > 0 && (
                          <button
                            type="button"
                            onClick={() => void handleMarkAllNotificationsRead()}
                            className="text-[10px] font-semibold text-emerald-700 hover:underline cursor-pointer"
                          >
                            Mark all read
                          </button>
                        )}
                        <span className="text-[10px] font-semibold text-slate-600">
                          {unreadCount} unread
                        </span>
                      </div>
                    </div>
                    <div className="max-h-48 overflow-y-auto divide-y divide-slate-100">
                      {visibleNotifications.length === 0 ? (
                        <p className="text-xs text-slate-500 text-center py-3">
                          {unreadCount === 0 && notifications.length > 0
                            ? 'All notifications read.'
                            : 'No notifications right now.'}
                        </p>
                      ) : (
                        visibleNotifications.map((n) => {
                          const isRead = isNotifRead(n);
                          return (
                            <div
                              key={n.id}
                              className={`p-2 text-xs flex items-start justify-between gap-2 ${
                                isRead ? 'opacity-60' : 'bg-emerald-50/40'
                              }`}
                            >
                              <div className="min-w-0">
                                {n.title && (
                                  <p className="font-semibold text-slate-900 truncate">{n.title}</p>
                                )}
                                <p className="text-[11px] text-slate-700 leading-snug">{n.message}</p>
                              </div>
                              {!isRead && (
                                <button
                                  type="button"
                                  onClick={() => void handleMarkNotificationRead(n.id)}
                                  title="Mark as read"
                                  className="p-1 rounded text-emerald-700 hover:bg-emerald-100 cursor-pointer shrink-0"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                    {readNotificationsCount > 0 && (
                      <div className="pt-1.5 mt-1 border-t border-slate-100 flex justify-end px-1">
                        <button
                          type="button"
                          onClick={() => setShowReadNotifs((prev) => !prev)}
                          className="text-[10px] font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                        >
                          {showReadNotifs
                            ? 'Hide read'
                            : `Show read (${readNotificationsCount})`}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {currentUser ? (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setUserDropdownOpen((prev) => !prev)}
                  className="flex items-center gap-1.5 py-1 pl-1.5 pr-2.5 bg-white border border-slate-200 rounded-full cursor-pointer"
                >
                  <div className="w-6 h-6 rounded-full bg-slate-900 text-white text-[11px] font-bold flex items-center justify-center">
                    {currentUser.name.charAt(0).toUpperCase()}
                  </div>
                  <span className="text-xs font-semibold text-slate-800 max-w-[80px] truncate">
                    {currentUser.name}
                  </span>
                </button>

                {userDropdownOpen && (
                  <div className="absolute right-0 mt-2 w-52 bg-white rounded-xl shadow-lg border border-slate-200 p-1.5 z-50 animate-fade-in">
                    <div className="px-3 py-2 border-b border-slate-100 mb-1">
                      <p className="text-xs font-semibold text-slate-900 truncate">{currentUser.name}</p>
                      <p className="text-[11px] text-slate-500 truncate">{currentUser.email}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setUserDropdownOpen(false);
                        onLogout();
                      }}
                      className="w-full text-left px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 rounded-lg flex items-center gap-2 cursor-pointer"
                    >
                      <LogOut className="w-4 h-4 text-rose-500" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => onOpenAuth('login')}
                className="text-xs font-semibold text-slate-700 px-3 py-1.5 rounded-full border border-slate-200 bg-white cursor-pointer"
              >
                Sign in
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Floating Persistent Scan Status Pill when navigating away mid-scan */}
      {isBackgroundScanning && activePage !== 'audit' && (
        <button
          type="button"
          onClick={() => handleNavClick('audit')}
          className="fixed bottom-20 right-4 md:bottom-5 md:right-6 z-40 inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold shadow-lg shadow-emerald-700/25 border border-emerald-500/40 cursor-pointer transition-all"
        >
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          <span>Scanning bill ({live.scanProgress}%) — View</span>
        </button>
      )}
    </>
  );
};
