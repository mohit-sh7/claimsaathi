import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  X,
  Mail,
  Lock,
  User,
  CheckCircle2,
  Eye,
  EyeOff,
  Building2,
  FileCheck,
  AlertCircle,
  ShieldCheck,
  Loader2,
  Smartphone,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import {
  ApiError,
  StoredUserProfile,
  apiJson,
  saveAuthSession,
} from '../lib/api';
import {
  isFirebaseConfigured,
  sendFirebaseEmailSignInLink,
  signInWithGoogleFirebase,
} from '../lib/firebaseAuth';

export type UserProfile = StoredUserProfile;

interface AuthApiResponse {
  token?: string;
  accessToken?: string;
  user?: {
    id?: string;
    name?: string;
    email?: string;
    phone?: string;
    insurer?: string;
    policyNo?: string;
  };
}

const IS_DEV = Boolean(
  (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV
);

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialMode?: 'login' | 'signup';
  onLoginSuccess: (user: UserProfile, rememberMe?: boolean) => void;
}

type AuthLang = 'en' | 'hi';

interface FieldErrors {
  fullName?: string;
  phone?: string;
  otp?: string;
  email?: string;
  password?: string;
}

const COPY = {
  en: {
    brandTitle: 'Intelligent claim assistance',
    heroHeadline: 'Find hidden deductions, missing doctor seals & co-pay rules.',
    heroSub:
      'Review hospital bills, prescriptions, and discharge summaries privately before your insurer evaluates them.',
    previewHeading: 'Live check preview',
    previewItem1Title: 'Diagnosis & ICD code match',
    previewItem1Status: 'Verified',
    previewItem2Title: 'Room rent cap check',
    previewItem2Status: 'Co-pay risk flagged',
    previewItem3Title: 'Doctor seal & signature',
    previewItem3Status: 'Verified',
    trustHeadline: 'Your documents are processed on your device',
    trustSub: 'Files never leave your browser',
    welcomeTitle: 'Welcome back',
    welcomeSub: 'Sign in to open your saved bill checks and calculations.',
    signupTitle: 'Create account',
    signupSub: 'Sign up to keep your claim checklists and payout notes organized.',
    tabOtp: 'Mobile OTP',
    tabEmailOtp: 'Email OTP',
    tabEmail: 'Password',
    fullNameLabel: 'Full name',
    fullNamePlaceholder: 'Enter your full name',
    phoneLabel: 'Mobile number',
    phonePlaceholder: '10-digit mobile number',
    sendOtp: 'Send OTP',
    resendOtp: 'Resend OTP',
    otpLabel: '6-digit verification code',
    otpPlaceholder: 'Enter 6-digit code',
    emailLabel: 'Email address',
    emailPlaceholder: 'name@example.com',
    passwordLabel: 'Password',
    newPasswordLabel: 'New password',
    passwordPlaceholder: 'Enter your password',
    newPasswordPlaceholder: 'Enter a new password (min 6 chars)',
    forgotPassword: 'Forgot password?',
    cancelReset: 'Back to password sign in',
    rememberMe: 'Remember me',
    insurerLabel: 'Health insurer',
    policyLabel: 'Policy number (optional)',
    policyPlaceholder: 'e.g. 1100-2918',
    submitLogin: 'Sign in',
    submitSignup: 'Create account',
    submitReset: 'Reset password & sign in',
    signingIn: 'Signing in...',
    creatingAccount: 'Creating account...',
    resettingPassword: 'Resetting password...',
    orDivider: 'Or continue with',
    googleBtn: 'Continue with Google',
    noAccount: "Don't have an account?",
    switchToSignup: 'Sign up',
    haveAccount: 'Already have an account?',
    switchToLogin: 'Sign in',
    errName: 'Please enter your full name.',
    errPhone: 'Enter a valid 10-digit mobile number.',
    errOtpFirst: 'Send the OTP code to your mobile number first.',
    errEmailOtpFirst: 'Send the OTP code to your email address first.',
    errOtpInvalid: 'Enter the 6-digit verification code.',
    errEmail: 'Enter a valid email address.',
    errPassword: 'Enter at least 6 characters for your password.',
    otpInfoPrefix: 'OTP sent to +91 ',
    otpInfoSuffix: '. Enter the 6-digit code to verify.',
    emailOtpInfoPrefix: 'OTP sent to ',
    emailOtpInfoSuffix: '. Check your inbox and enter the 6-digit code.',
    resetNeedEmail: 'Enter your email address first, then click Send OTP.',
    resetSentPrefix: 'Reset OTP sent to ',
    successLogin: 'Signed in successfully.',
    successSignup: 'Account created successfully.',
    resetSuccess: 'Password updated and signed in successfully.',
  },
  hi: {
    brandTitle: 'स्मार्ट क्लेम सहायता',
    heroHeadline: 'अस्पताल बिल में छिपी कटौतियाँ, डॉक्टर की मुहर और को-पे नियम पहले ही जाँचें।',
    heroSub:
      'बीमा कंपनी को सबमिट करने से पहले अपने बिल, प्रिस्क्रिप्शन और डिस्चार्ज समरी की निजी जांच करें।',
    previewHeading: 'दस्तावेज़ जांच झलक',
    previewItem1Title: 'डायग्नोसिस और कोड मिलान',
    previewItem1Status: 'सत्यापित',
    previewItem2Title: 'रूम रेंट सीमा जांच',
    previewItem2Status: 'कटौती चेतावनी',
    previewItem3Title: 'डॉक्टर की मुहर व हस्ताक्षर',
    previewItem3Status: 'सत्यापित',
    trustHeadline: 'आपके दस्तावेज़ केवल आपके डिवाइस पर प्रोसेस होते हैं',
    trustSub: 'फ़ाइलें आपके ब्राउज़र से बाहर नहीं जातीं',
    welcomeTitle: 'वापसी पर स्वागत है',
    welcomeSub: 'अपने सेव किए गए बिल ऑडिट और क्लेम गणना देखने के लिए साइन इन करें।',
    signupTitle: 'नया खाता बनाएँ',
    signupSub: 'अपनी क्लेम चेकलिस्ट और पेआउट विवरण सहेजने के लिए खाता बनाएँ।',
    tabOtp: 'मोबाइल OTP',
    tabEmailOtp: 'ईमेल OTP',
    tabEmail: 'पासवर्ड',
    fullNameLabel: 'पूरा नाम',
    fullNamePlaceholder: 'अपना पूरा नाम दर्ज करें',
    phoneLabel: 'मोबाइल नंबर',
    phonePlaceholder: '10 अंकों का मोबाइल नंबर',
    sendOtp: 'OTP भेजें',
    resendOtp: 'पुनः भेजें',
    otpLabel: '6 अंकों का OTP कोड',
    otpPlaceholder: '6 अंकों का कोड दर्ज करें',
    emailLabel: 'ईमेल पता',
    emailPlaceholder: 'name@example.com',
    passwordLabel: 'पासवर्ड',
    newPasswordLabel: 'नया पासवर्ड',
    passwordPlaceholder: 'अपना पासवर्ड दर्ज करें',
    newPasswordPlaceholder: 'नया पासवर्ड दर्ज करें (कम से कम 6 अक्षर)',
    forgotPassword: 'पासवर्ड भूल गए?',
    cancelReset: 'पासवर्ड साइन इन पर वापस जाएँ',
    rememberMe: 'मुझे याद रखें',
    insurerLabel: 'स्वास्थ्य बीमा कंपनी',
    policyLabel: 'पॉलिसी नंबर (वैकल्पिक)',
    policyPlaceholder: 'उदा. 1100-2918',
    submitLogin: 'साइन इन करें',
    submitSignup: 'खाता बनाएँ',
    submitReset: 'पासवर्ड रीसेट कर साइन इन करें',
    signingIn: 'साइन इन हो रहा है...',
    creatingAccount: 'खाता बन रहा है...',
    resettingPassword: 'पासवर्ड रीसेट हो रहा है...',
    orDivider: 'या इसके साथ जारी रखें',
    googleBtn: 'Google से जारी रखें',
    noAccount: 'क्या आपका खाता नहीं है?',
    switchToSignup: 'साइन अप करें',
    haveAccount: 'क्या पहले से खाता है?',
    switchToLogin: 'साइन इन करें',
    errName: 'कृपया अपना पूरा नाम दर्ज करें।',
    errPhone: 'कृपया 10 अंकों का सही मोबाइल नंबर दर्ज करें।',
    errOtpFirst: 'पहले अपने मोबाइल नंबर पर OTP भेजें।',
    errEmailOtpFirst: 'पहले अपने ईमेल पते पर OTP भेजें।',
    errOtpInvalid: 'कृपया 6 अंकों का OTP कोड दर्ज करें।',
    errEmail: 'कृपया सही ईमेल पता दर्ज करें।',
    errPassword: 'पासवर्ड कम से कम 6 अक्षरों का होना चाहिए।',
    otpInfoPrefix: '+91 ',
    otpInfoSuffix: ' पर OTP भेजा गया है। सत्यापित करने के लिए 6 अंकों का कोड दर्ज करें।',
    emailOtpInfoPrefix: '',
    emailOtpInfoSuffix: ' पर OTP भेजा गया है। कृपया अपना ईमेल जाँचें और 6 अंकों का कोड दर्ज करें।',
    resetNeedEmail: 'पहले ऊपर अपना ईमेल दर्ज करें, फिर OTP भेजें पर क्लिक करें।',
    resetSentPrefix: 'रीसेट OTP भेजा गया: ',
    successLogin: 'सफलतापूर्वक साइन इन हो गया।',
    successSignup: 'खाता सफलतापूर्वक बन गया।',
    resetSuccess: 'पासवर्ड सफलतापूर्वक बदल दिया गया और साइन इन हो गया।',
  },
} as const;

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  onClose,
  initialMode = 'login',
  onLoginSuccess,
}) => {
  const [lang, setLang] = useState<AuthLang>('en');
  const [mode, setMode] = useState<'login' | 'signup'>(initialMode);
  const [method, setMethod] = useState<'otp' | 'email_otp' | 'email'>('otp');
  const [isResettingPassword, setIsResettingPassword] = useState(false);

  // Form Fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [insurer, setInsurer] = useState('HDFC ERGO');
  const [policyNo, setPolicyNo] = useState('');

  // UI & Validation States
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const [infoMessage, setInfoMessage] = useState('');
  const [serverError, setServerError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const timersRef = useRef<number[]>([]);

  const t = COPY[lang];

  const clearPendingTimers = () => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
  };

  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setIsResettingPassword(false);
      setOtpSent(false);
      setOtpCode('');
      setSuccessMessage('');
      setFieldErrors({});
      setInfoMessage('');
      setServerError('');
      setLoading(false);
    } else {
      clearPendingTimers();
    }
  }, [isOpen, initialMode]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    return () => clearPendingTimers();
  }, []);

  if (!isOpen) return null;

  const getPasswordStrength = (pass: string) => {
    if (!pass) return { score: 0, label: '', color: 'bg-slate-200' };
    if (pass.length < 6) return { score: 1, label: 'Weak', color: 'bg-rose-500' };
    if (pass.length < 10) return { score: 2, label: 'Good', color: 'bg-amber-500' };
    return { score: 3, label: 'Strong', color: 'bg-emerald-600' };
  };

  const strength = getPasswordStrength(password);

  const handleFillDemoAccount = () => {
    setMode('login');
    setMethod('email');
    setIsResettingPassword(false);
    setOtpSent(false);
    setOtpCode('');
    setFieldErrors({});
    setServerError('');
    setEmail('sharma.family@claimsaathi.local');
    setPassword('Patient@ClaimSaathi123');
    setInfoMessage('Demo credentials filled. Click Sign in to connect to the backend.');
  };

  const completeAuthSuccess = (
    res: AuthApiResponse,
    fallbackEmailOrPhone: string,
    overrideMessage?: string
  ) => {
    const token = res.token || res.accessToken || '';
    const rawUser = res.user;
    const nameToUse =
      rawUser?.name ||
      fullName.trim() ||
      (fallbackEmailOrPhone.includes('@')
        ? fallbackEmailOrPhone.split('@')[0]
        : 'Policyholder');

    const userObj: UserProfile = {
      id: rawUser?.id,
      name: nameToUse,
      email: rawUser?.email || fallbackEmailOrPhone,
      phone: rawUser?.phone || (method === 'otp' ? phone : undefined),
      insurer: rawUser?.insurer || insurer,
      policyNo: rawUser?.policyNo || policyNo || undefined,
      isVerified: true,
    };

    if (token) {
      saveAuthSession(token, userObj, rememberMe);
    }

    setSuccessMessage(overrideMessage || (mode === 'login' ? t.successLogin : t.successSignup));
    const closeTimer = window.setTimeout(() => {
      onLoginSuccess(userObj, rememberMe);
      onClose();
      setSuccessMessage('');
    }, 550);
    timersRef.current.push(closeTimer);
  };

  const isEmailValid = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setInfoMessage('');
    setServerError('');

    const nextErrors: FieldErrors = {};

    if (mode === 'signup' && !isResettingPassword && !fullName.trim()) {
      nextErrors.fullName = t.errName;
    }

    if (isResettingPassword) {
      if (!isEmailValid(email)) {
        nextErrors.email = t.errEmail;
      }
      if (!otpSent) {
        nextErrors.otp = t.errEmailOtpFirst;
      } else if (otpCode.length !== 6) {
        nextErrors.otp = t.errOtpInvalid;
      }
      if (password.length < 6) {
        nextErrors.password = t.errPassword;
      }
    } else if (method === 'otp') {
      if (phone.length !== 10) {
        nextErrors.phone = t.errPhone;
      } else if (!otpSent) {
        nextErrors.otp = t.errOtpFirst;
      } else if (otpCode.length !== 6) {
        nextErrors.otp = t.errOtpInvalid;
      }
    } else if (method === 'email_otp') {
      if (!isEmailValid(email)) {
        nextErrors.email = t.errEmail;
      } else if (!otpSent) {
        nextErrors.otp = t.errEmailOtpFirst;
      } else if (otpCode.length !== 6) {
        nextErrors.otp = t.errOtpInvalid;
      }
    } else {
      if (!isEmailValid(email)) {
        nextErrors.email = t.errEmail;
      }
      if (password.length < 6) {
        nextErrors.password = t.errPassword;
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    setLoading(true);

    try {
      if (isResettingPassword) {
        const res = await apiJson<AuthApiResponse>(
          '/api/auth/reset-password',
          {
            method: 'POST',
            body: JSON.stringify({
              email: email.trim(),
              otp: otpCode,
              newPassword: password,
            }),
          },
          { skipUnauthorizedCallback: true }
        );
        setIsResettingPassword(false);
        completeAuthSuccess(res, email.trim(), t.resetSuccess);
      } else if (method === 'otp') {
        const res = await apiJson<AuthApiResponse>(
          '/api/auth/otp-verify',
          {
            method: 'POST',
            body: JSON.stringify({
              phone,
              otp: otpCode,
              ...(fullName.trim() ? { name: fullName.trim() } : {}),
            }),
          },
          { skipUnauthorizedCallback: true }
        );
        completeAuthSuccess(res, `+91 ${phone}`);
      } else if (method === 'email_otp') {
        const res = await apiJson<AuthApiResponse>(
          '/api/auth/otp-verify',
          {
            method: 'POST',
            body: JSON.stringify({
              email: email.trim(),
              otp: otpCode,
              ...(fullName.trim() ? { name: fullName.trim() } : {}),
            }),
          },
          { skipUnauthorizedCallback: true }
        );
        completeAuthSuccess(res, email.trim());
      } else if (mode === 'signup') {
        const res = await apiJson<AuthApiResponse>(
          '/api/auth/register',
          {
            method: 'POST',
            body: JSON.stringify({
              name: fullName.trim(),
              email: email.trim(),
              password,
            }),
          },
          { skipUnauthorizedCallback: true }
        );
        completeAuthSuccess(res, email.trim());
      } else {
        const res = await apiJson<AuthApiResponse>(
          '/api/auth/login',
          {
            method: 'POST',
            body: JSON.stringify({
              email: email.trim(),
              password,
            }),
          },
          { skipUnauthorizedCallback: true }
        );
        completeAuthSuccess(res, email.trim());
      }
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Could not reach the ClaimSaathi authentication server. Please try again.';
      setServerError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleSendOtp = async (overrideChannel?: 'phone' | 'email', purpose: 'auth' | 'reset' = 'auth') => {
    const channel = overrideChannel ?? (method === 'otp' ? 'phone' : 'email');
    setServerError('');

    if (channel === 'phone') {
      if (phone.length !== 10) {
        setFieldErrors((prev) => ({ ...prev, phone: t.errPhone }));
        return;
      }
      setFieldErrors((prev) => ({ ...prev, phone: undefined, otp: undefined }));
    } else {
      if (!isEmailValid(email)) {
        setFieldErrors((prev) => ({ ...prev, email: t.errEmail }));
        return;
      }
      setFieldErrors((prev) => ({ ...prev, email: undefined, otp: undefined }));
    }

    setLoading(true);
    try {
      const payload =
        channel === 'phone'
          ? { phone, purpose }
          : { email: email.trim(), purpose };

      const res = await apiJson<{ devOtp?: string; message?: string }>(
        '/api/auth/otp-request',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
        { skipUnauthorizedCallback: true }
      );
      setOtpSent(true);
      if (res.devOtp) {
        setOtpCode(String(res.devOtp));
        setInfoMessage(
          channel === 'phone'
            ? `Dev OTP prefilled for +91 ${phone}: ${res.devOtp}`
            : `Dev OTP prefilled for ${email.trim()}: ${res.devOtp}`
        );
      } else {
        setInfoMessage(
          res.message ||
            (channel === 'phone'
              ? `${t.otpInfoPrefix}${phone}${t.otpInfoSuffix}`
              : `${t.emailOtpInfoPrefix}${email.trim()}${t.emailOtpInfoSuffix}`)
        );
      }
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Failed to request OTP. Please check your connection or sign in with Email + Password.';
      setServerError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleSendFirebaseEmailLink = async () => {
    setServerError('');
    setInfoMessage('');
    if (!isEmailValid(email)) {
      setFieldErrors((prev) => ({ ...prev, email: t.errEmail }));
      return;
    }
    setFieldErrors((prev) => ({ ...prev, email: undefined, otp: undefined }));
    setLoading(true);
    try {
      await sendFirebaseEmailSignInLink(email.trim());
      setInfoMessage(
        `Firebase sign-in link sent to ${email.trim()}. Open the link in your Gmail inbox on this browser to finish signing in.`
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Could not send Firebase sign-in link. Use 6-digit OTP or Google Sign-In.';
      setServerError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setFieldErrors({});
    setServerError('');
    setInfoMessage('');
    if (isFirebaseConfigured()) {
      setLoading(true);
      try {
        const fb = await signInWithGoogleFirebase();
        const res = await apiJson<AuthApiResponse>(
          '/api/auth/firebase',
          {
            method: 'POST',
            body: JSON.stringify({ idToken: fb.idToken, name: fb.name }),
          },
          { skipUnauthorizedCallback: true }
        );
        completeAuthSuccess(res, fb.email);
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? err.message
            : err instanceof Error
            ? err.message
            : 'Google sign-in via Firebase failed.';
        setServerError(msg);
      } finally {
        setLoading(false);
      }
      return;
    }
    if (IS_DEV) {
      handleFillDemoAccount();
      return;
    }
    setInfoMessage('Configure Firebase Web env vars or use Mobile OTP / Email sign-in.');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'login' ? t.welcomeTitle : t.signupTitle}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-5 overflow-y-auto"
    >
      {/* Flat 50% Dark Overlay (clean neutral contrast, zero heavy blur or teal wash) */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.2 }}
        className="fixed inset-0 bg-slate-950/50"
        onClick={onClose}
      />

      {/* Single Clean Two-Column Container (max 2 container levels, zero checkerboard/seam bugs) */}
      <motion.div
        initial={{ opacity: 0, y: 16, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 320, damping: 28 }}
        className="relative w-full max-w-4xl bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 z-10 grid grid-cols-1 md:grid-cols-12 overflow-hidden max-h-[94vh] overflow-y-auto"
      >
        {/* Dedicated 40x40px Close Button in Outer Corner */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close sign in dialog"
          className="absolute top-3.5 right-3.5 z-30 w-10 h-10 rounded-full bg-white/90 md:bg-slate-100 hover:bg-white md:hover:bg-slate-200 text-slate-800 hover:text-slate-950 shadow-sm md:shadow-none flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
        >
          <X className="w-5 h-5" />
        </button>

        {/* ============================================================ */}
        {/* VIDEO SHOWCASE PANEL (Unobstructed Video Hero for Login/Sign)*/}
        {/* ============================================================ */}
        <div className="flex md:col-span-5 relative overflow-hidden p-4 sm:p-5 md:p-6 flex-col justify-between text-white aspect-video md:aspect-auto md:min-h-[540px] bg-[#07221A]">
          {/* Uploaded Product Video (full clarity, zero middle text clutter) */}
          <video
            src="/claimsaathi-auth.mp4"
            autoPlay
            loop
            muted
            playsInline
            preload="auto"
            aria-hidden="true"
            className="absolute inset-0 w-full h-full object-cover object-center"
          />

          {/* Subtle Top & Bottom Edge Vignettes Only (center stays crisp & clear) */}
          <div
            aria-hidden="true"
            className="absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-[#07221A]/75 to-transparent pointer-events-none"
          />
          <div
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-[#07221A]/85 via-[#07221A]/40 to-transparent pointer-events-none"
          />

          {/* Minimal Top Brand Badge */}
          <div className="relative z-10 flex items-center justify-between pr-12 md:pr-0">
            <div className="inline-flex items-center gap-2 rounded-full bg-white/90 backdrop-blur-md px-2.5 py-1 shadow-sm border border-white/80">
              <div className="w-5 h-5 rounded-md flex items-center justify-center">
                <BrandLogo sizeClass="w-full h-full" />
              </div>
              <span className="font-heading text-xs font-bold text-slate-900 tracking-tight">
                ClaimSaathi
              </span>
            </div>
          </div>

          {/* Minimal Bottom Privacy Line (Desktop only so mobile video stays ultra clean) */}
          <div className="hidden md:flex relative z-10 pt-3 items-center gap-2 text-xs text-emerald-50 font-medium drop-shadow-xs">
            <ShieldCheck className="w-4 h-4 text-emerald-300 shrink-0" />
            <span>{t.trustHeadline}</span>
          </div>
        </div>

        {/* ============================================================ */}
        {/* RIGHT PANEL: Clean Flat Form Card with Merged Trust Strip    */}
        {/* ============================================================ */}
        <div className="md:col-span-7 bg-white p-6 sm:p-8 flex flex-col justify-between">
          <div>
            {/* Top Row: ClaimSaathi Brand Name + EN/HI Toggle (well clear of 40px Close button) */}
            <div className="flex items-center justify-between gap-3 pr-12 mb-5">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#F4FBF7] border border-emerald-200 p-1.5 flex items-center justify-center shrink-0">
                  <BrandLogo sizeClass="w-full h-full" />
                </div>
                <span className="font-heading text-base font-bold text-slate-900 tracking-tight">
                  ClaimSaathi
                </span>
              </div>

              {/* Language Switch (EN | हिंदी) */}
              <div
                role="group"
                aria-label="Language switch"
                className="inline-flex p-0.5 rounded-lg bg-slate-100 border border-slate-200"
              >
                <button
                  type="button"
                  onClick={() => setLang('en')}
                  aria-pressed={lang === 'en'}
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${
                    lang === 'en'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-700 hover:text-slate-950'
                  }`}
                >
                  EN
                </button>
                <button
                  type="button"
                  onClick={() => setLang('hi')}
                  aria-pressed={lang === 'hi'}
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${
                    lang === 'hi'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-700 hover:text-slate-950'
                  }`}
                >
                  हिंदी
                </button>
              </div>
            </div>

            {/* Heading & Readable Subtitle */}
            <AnimatePresence mode="wait">
              <motion.div
                key={`${mode}-${lang}`}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16 }}
                className="mb-5"
              >
                <h2 className="text-2xl font-bold font-heading text-slate-900 tracking-tight">
                  {mode === 'login' ? t.welcomeTitle : t.signupTitle}
                </h2>
                <p className="text-sm text-slate-600 mt-1">
                  {mode === 'login' ? t.welcomeSub : t.signupSub}
                </p>
              </motion.div>
            </AnimatePresence>

            {/* Full-Width Segmented Control directly above fields (Mobile OTP default) */}
            <div
              role="tablist"
              aria-label="Sign in method"
              className="grid grid-cols-3 p-1 rounded-xl bg-slate-100 border border-slate-200 mb-5 gap-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={method === 'otp'}
                onClick={() => {
                  setMethod('otp');
                  setIsResettingPassword(false);
                  setOtpSent(false);
                  setOtpCode('');
                  setFieldErrors({});
                  setInfoMessage('');
                  setServerError('');
                }}
                className={`py-2.5 px-2 rounded-lg text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${
                  method === 'otp'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-700 hover:text-slate-950'
                }`}
              >
                <Smartphone className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>{t.tabOtp}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={method === 'email_otp'}
                onClick={() => {
                  setMethod('email_otp');
                  setIsResettingPassword(false);
                  setOtpSent(false);
                  setOtpCode('');
                  setFieldErrors({});
                  setInfoMessage('');
                  setServerError('');
                }}
                className={`py-2.5 px-2 rounded-lg text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${
                  method === 'email_otp'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-700 hover:text-slate-950'
                }`}
              >
                <Mail className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>{t.tabEmailOtp}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={method === 'email'}
                onClick={() => {
                  setMethod('email');
                  setIsResettingPassword(false);
                  setOtpSent(false);
                  setOtpCode('');
                  setFieldErrors({});
                  setInfoMessage('');
                  setServerError('');
                }}
                className={`py-2.5 px-2 rounded-lg text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${
                  method === 'email'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-700 hover:text-slate-950'
                }`}
              >
                <Lock className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>{t.tabEmail}</span>
              </button>
            </div>

            {/* Error / Info / Success Banners */}
            {serverError && (
              <div
                role="alert"
                className="mb-4 p-3 rounded-xl bg-rose-50 border border-rose-300 text-rose-800 text-sm font-medium flex items-start gap-2 animate-fade-in"
              >
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{serverError}</span>
              </div>
            )}

            {infoMessage && (
              <div className="mb-4 p-3 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-950 text-sm font-medium animate-fade-in">
                {infoMessage}
              </div>
            )}

            {successMessage && (
              <div className="mb-4 p-3.5 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-sm font-semibold flex items-center gap-2 animate-fade-in">
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
                <span>{successMessage}</span>
              </div>
            )}

            {IS_DEV && (
              <div className="mb-4 flex items-center justify-end">
                <button
                  type="button"
                  onClick={handleFillDemoAccount}
                  className="text-xs font-semibold text-emerald-700 hover:text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-3 py-1 rounded-full transition-colors cursor-pointer"
                >
                  Fill Demo Account
                </button>
              </div>
            )}

            {/* Form Fields */}
            <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
              {mode === 'signup' && !isResettingPassword && (
                <div>
                  <label
                    htmlFor="auth-full-name"
                    className="block text-sm font-semibold text-slate-800 mb-1.5"
                  >
                    {t.fullNameLabel}
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-600 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-full-name"
                      type="text"
                      placeholder={t.fullNamePlaceholder}
                      value={fullName}
                      onChange={(e) => {
                        setFullName(e.target.value);
                        if (fieldErrors.fullName) {
                          setFieldErrors((prev) => ({ ...prev, fullName: undefined }));
                        }
                      }}
                      aria-invalid={Boolean(fieldErrors.fullName)}
                      className={`w-full pl-10 pr-4 py-2.5 text-base text-slate-900 placeholder:text-slate-500 bg-white rounded-xl border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
                        fieldErrors.fullName
                          ? 'border-rose-600 focus-visible:ring-rose-500'
                          : 'border-slate-300 focus-visible:border-emerald-700 focus-visible:ring-emerald-600'
                      }`}
                    />
                  </div>
                  {fieldErrors.fullName && (
                    <p className="mt-1.5 text-sm font-medium text-rose-700 flex items-center gap-1.5">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{fieldErrors.fullName}</span>
                    </p>
                  )}
                </div>
              )}

              {method === 'otp' && (
                <div className="space-y-4">
                  <div>
                    <label
                      htmlFor="auth-phone"
                      className="block text-sm font-semibold text-slate-800 mb-1.5"
                    >
                      {t.phoneLabel}
                    </label>
                    <div className="relative flex items-center">
                      <span className="absolute left-3.5 text-base font-semibold text-slate-700">
                        +91
                      </span>
                      <input
                        id="auth-phone"
                        type="tel"
                        inputMode="numeric"
                        placeholder={t.phonePlaceholder}
                        maxLength={10}
                        value={phone}
                        onChange={(e) => {
                          setPhone(e.target.value.replace(/\D/g, ''));
                          if (fieldErrors.phone) {
                            setFieldErrors((prev) => ({ ...prev, phone: undefined }));
                          }
                        }}
                        aria-invalid={Boolean(fieldErrors.phone)}
                        className={`w-full pl-12 pr-28 py-2.5 text-base text-slate-900 placeholder:text-slate-500 bg-white rounded-xl border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
                          fieldErrors.phone
                            ? 'border-rose-600 focus-visible:ring-rose-500'
                            : 'border-slate-300 focus-visible:border-emerald-700 focus-visible:ring-emerald-600'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => void handleSendOtp('phone', 'auth')}
                        disabled={loading}
                        className="absolute right-1.5 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                      >
                        {otpSent ? t.resendOtp : t.sendOtp}
                      </button>
                    </div>
                    {fieldErrors.phone && (
                      <p className="mt-1.5 text-sm font-medium text-rose-700 flex items-center gap-1.5">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>{fieldErrors.phone}</span>
                      </p>
                    )}
                  </div>

                  {(otpSent || fieldErrors.otp) && (
                    <div className="animate-fade-in">
                      <label
                        htmlFor="auth-otp"
                        className="block text-sm font-semibold text-slate-800 mb-1.5"
                      >
                        {t.otpLabel}
                      </label>
                      <input
                        id="auth-otp"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        placeholder={t.otpPlaceholder}
                        value={otpCode}
                        onChange={(e) => {
                          setOtpCode(e.target.value.replace(/\D/g, ''));
                          if (fieldErrors.otp) {
                            setFieldErrors((prev) => ({ ...prev, otp: undefined }));
                          }
                        }}
                        aria-invalid={Boolean(fieldErrors.otp)}
                        className={`w-full text-center tracking-widest text-base font-mono font-bold py-2.5 bg-white text-slate-900 placeholder:text-slate-500 placeholder:tracking-normal placeholder:font-sans placeholder:font-normal rounded-xl border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
                          fieldErrors.otp
                            ? 'border-rose-600 focus-visible:ring-rose-500'
                            : 'border-slate-300 focus-visible:border-emerald-700 focus-visible:ring-emerald-600'
                        }`}
                      />
                      {fieldErrors.otp && (
                        <p className="mt-1.5 text-sm font-medium text-rose-700 flex items-center gap-1.5">
                          <AlertCircle className="w-4 h-4 shrink-0" />
                          <span>{fieldErrors.otp}</span>
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {method === 'email_otp' && (
                <div className="space-y-4">
                  <div>
                    <label
                      htmlFor="auth-email-otp-target"
                      className="block text-sm font-semibold text-slate-800 mb-1.5"
                    >
                      {t.emailLabel}
                    </label>
                    <div className="relative flex items-center">
                      <Mail className="w-4 h-4 text-slate-600 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        id="auth-email-otp-target"
                        type="email"
                        autoComplete="email"
                        placeholder={t.emailPlaceholder}
                        value={email}
                        onChange={(e) => {
                          setEmail(e.target.value);
                          if (fieldErrors.email) {
                            setFieldErrors((prev) => ({ ...prev, email: undefined }));
                          }
                        }}
                        aria-invalid={Boolean(fieldErrors.email)}
                        className={`w-full pl-10 pr-28 py-2.5 text-base text-slate-900 placeholder:text-slate-500 bg-white rounded-xl border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
                          fieldErrors.email
                            ? 'border-rose-600 focus-visible:ring-rose-500'
                            : 'border-slate-300 focus-visible:border-emerald-700 focus-visible:ring-emerald-600'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => void handleSendOtp('email', 'auth')}
                        disabled={loading}
                        className="absolute right-1.5 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                      >
                        {otpSent ? t.resendOtp : t.sendOtp}
                      </button>
                    </div>
                    {fieldErrors.email && (
                      <p className="mt-1.5 text-sm font-medium text-rose-700 flex items-center gap-1.5">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>{fieldErrors.email}</span>
                      </p>
                    )}

                    {isFirebaseConfigured() && (
                      <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-emerald-50/70 border border-emerald-200 px-3 py-2 text-xs">
                        <span className="text-emerald-950 font-medium">
                          Gmail without Resend domain limits:
                        </span>
                        <button
                          type="button"
                          disabled={loading}
                          onClick={() => void handleSendFirebaseEmailLink()}
                          className="font-semibold text-emerald-800 hover:text-emerald-950 underline cursor-pointer shrink-0"
                        >
                          Send Firebase Email Link
                        </button>
                      </div>
                    )}
                  </div>

                  {(otpSent || fieldErrors.otp) && (
                    <div className="animate-fade-in">
                      <label
                        htmlFor="auth-email-otp-code"
                        className="block text-sm font-semibold text-slate-800 mb-1.5"
                      >
                        {t.otpLabel}
                      </label>
                      <input
                        id="auth-email-otp-code"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        placeholder={t.otpPlaceholder}
                        value={otpCode}
                        onChange={(e) => {
                          setOtpCode(e.target.value.replace(/\D/g, ''));
                          if (fieldErrors.otp) {
                            setFieldErrors((prev) => ({ ...prev, otp: undefined }));
                          }
                        }}
                        aria-invalid={Boolean(fieldErrors.otp)}
                        className={`w-full text-center tracking-widest text-base font-mono font-bold py-2.5 bg-white text-slate-900 placeholder:text-slate-500 placeholder:tracking-normal placeholder:font-sans placeholder:font-normal rounded-xl border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
                          fieldErrors.otp
                            ? 'border-rose-600 focus-visible:ring-rose-500'
                            : 'border-slate-300 focus-visible:border-emerald-700 focus-visible:ring-emerald-600'
                        }`}
                      />
                      {fieldErrors.otp && (
                        <p className="mt-1.5 text-sm font-medium text-rose-700 flex items-center gap-1.5">
                          <AlertCircle className="w-4 h-4 shrink-0" />
                          <span>{fieldErrors.otp}</span>
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {method === 'email' && (
                <>
                  <div>
                    <label
                      htmlFor="auth-email"
                      className="block text-sm font-semibold text-slate-800 mb-1.5"
                    >
                      {t.emailLabel}
                    </label>
                    <div className="relative flex items-center">
                      <Mail className="w-4 h-4 text-slate-600 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        id="auth-email"
                        type="email"
                        autoComplete="email"
                        placeholder={t.emailPlaceholder}
                        value={email}
                        onChange={(e) => {
                          setEmail(e.target.value);
                          if (fieldErrors.email) {
                            setFieldErrors((prev) => ({ ...prev, email: undefined }));
                          }
                        }}
                        aria-invalid={Boolean(fieldErrors.email)}
                        className={`w-full pl-10 ${isResettingPassword ? 'pr-28' : 'pr-4'} py-2.5 text-base text-slate-900 placeholder:text-slate-500 bg-white rounded-xl border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
                          fieldErrors.email
                            ? 'border-rose-600 focus-visible:ring-rose-500'
                            : 'border-slate-300 focus-visible:border-emerald-700 focus-visible:ring-emerald-600'
                        }`}
                      />
                      {isResettingPassword && (
                        <button
                          type="button"
                          onClick={() => void handleSendOtp('email', 'reset')}
                          disabled={loading}
                          className="absolute right-1.5 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                        >
                          {otpSent ? t.resendOtp : t.sendOtp}
                        </button>
                      )}
                    </div>
                    {fieldErrors.email && (
                      <p className="mt-1.5 text-sm font-medium text-rose-700 flex items-center gap-1.5">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>{fieldErrors.email}</span>
                      </p>
                    )}

                    {isFirebaseConfigured() && (
                      <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-emerald-50/70 border border-emerald-200 px-3 py-2 text-xs">
                        <span className="text-emerald-950 font-medium">
                          Gmail without Resend domain limits:
                        </span>
                        <button
                          type="button"
                          disabled={loading}
                          onClick={() => void handleSendFirebaseEmailLink()}
                          className="font-semibold text-emerald-800 hover:text-emerald-950 underline cursor-pointer shrink-0"
                        >
                          Send Firebase Email Link
                        </button>
                      </div>
                    )}
                  </div>

                  {isResettingPassword && (
                    <div className="animate-fade-in">
                      <label
                        htmlFor="auth-reset-otp"
                        className="block text-sm font-semibold text-slate-800 mb-1.5"
                      >
                        {t.otpLabel}
                      </label>
                      <input
                        id="auth-reset-otp"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        placeholder={t.otpPlaceholder}
                        value={otpCode}
                        onChange={(e) => {
                          setOtpCode(e.target.value.replace(/\D/g, ''));
                          if (fieldErrors.otp) {
                            setFieldErrors((prev) => ({ ...prev, otp: undefined }));
                          }
                        }}
                        aria-invalid={Boolean(fieldErrors.otp)}
                        className={`w-full text-center tracking-widest text-base font-mono font-bold py-2.5 bg-white text-slate-900 placeholder:text-slate-500 placeholder:tracking-normal placeholder:font-sans placeholder:font-normal rounded-xl border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
                          fieldErrors.otp
                            ? 'border-rose-600 focus-visible:ring-rose-500'
                            : 'border-slate-300 focus-visible:border-emerald-700 focus-visible:ring-emerald-600'
                        }`}
                      />
                      {fieldErrors.otp && (
                        <p className="mt-1.5 text-sm font-medium text-rose-700 flex items-center gap-1.5">
                          <AlertCircle className="w-4 h-4 shrink-0" />
                          <span>{fieldErrors.otp}</span>
                        </p>
                      )}
                    </div>
                  )}

                  <div>
                    {/* Label + Right-Aligned Forgot Password Link Directly Above Field */}
                    <div className="flex items-center justify-between mb-1.5">
                      <label
                        htmlFor="auth-password"
                        className="text-sm font-semibold text-slate-800"
                      >
                        {isResettingPassword ? t.newPasswordLabel : t.passwordLabel}
                      </label>
                      {mode === 'login' && (
                        <button
                          type="button"
                          onClick={() => {
                            if (isResettingPassword) {
                              setIsResettingPassword(false);
                              setOtpSent(false);
                              setOtpCode('');
                              setFieldErrors({});
                              setInfoMessage('');
                              setServerError('');
                              return;
                            }
                            setIsResettingPassword(true);
                            setOtpSent(false);
                            setOtpCode('');
                            setFieldErrors({});
                            setServerError('');
                            if (isEmailValid(email)) {
                              void handleSendOtp('email', 'reset');
                            } else {
                              setInfoMessage(t.resetNeedEmail);
                            }
                          }}
                          className="text-sm font-semibold text-emerald-700 hover:text-emerald-900 hover:underline transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded"
                        >
                          {isResettingPassword ? t.cancelReset : t.forgotPassword}
                        </button>
                      )}
                    </div>

                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-600 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        id="auth-password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete={mode === 'login' && !isResettingPassword ? 'current-password' : 'new-password'}
                        placeholder={isResettingPassword ? t.newPasswordPlaceholder : t.passwordPlaceholder}
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          if (fieldErrors.password) {
                            setFieldErrors((prev) => ({ ...prev, password: undefined }));
                          }
                        }}
                        aria-invalid={Boolean(fieldErrors.password)}
                        className={`w-full pl-10 pr-11 py-2.5 text-base text-slate-900 placeholder:text-slate-500 bg-white rounded-xl border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
                          fieldErrors.password
                            ? 'border-rose-600 focus-visible:ring-rose-500'
                            : 'border-slate-300 focus-visible:border-emerald-700 focus-visible:ring-emerald-600'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-slate-600 hover:text-slate-900 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>

                    {fieldErrors.password && (
                      <p className="mt-1.5 text-sm font-medium text-rose-700 flex items-center gap-1.5">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>{fieldErrors.password}</span>
                      </p>
                    )}

                    {mode === 'signup' && password.length > 0 && (
                      <div className="mt-2 flex items-center gap-2">
                        <div className="flex-1 h-1.5 bg-slate-200 rounded-full overflow-hidden flex gap-1">
                          <div className={`h-full flex-1 ${strength.score >= 1 ? strength.color : 'bg-slate-200'}`} />
                          <div className={`h-full flex-1 ${strength.score >= 2 ? strength.color : 'bg-slate-200'}`} />
                          <div className={`h-full flex-1 ${strength.score >= 3 ? strength.color : 'bg-slate-200'}`} />
                        </div>
                        <span className="text-xs font-semibold text-slate-700">{strength.label}</span>
                      </div>
                    )}
                  </div>
                </>
              )}

              {mode === 'signup' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <label
                      htmlFor="auth-insurer"
                      className="block text-sm font-semibold text-slate-800 mb-1.5"
                    >
                      {t.insurerLabel}
                    </label>
                    <div className="relative">
                      <Building2 className="w-4 h-4 text-slate-600 absolute left-3 top-1/2 -translate-y-1/2" />
                      <select
                        id="auth-insurer"
                        value={insurer}
                        onChange={(e) => setInsurer(e.target.value)}
                        className="w-full pl-9 pr-3 py-2.5 text-base text-slate-900 rounded-xl border border-slate-300 bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                      >
                        <option value="HDFC ERGO">HDFC ERGO</option>
                        <option value="Star Health">Star Health</option>
                        <option value="Niva Bupa">Niva Bupa</option>
                        <option value="Care Health">Care Health</option>
                        <option value="ICICI Lombard">ICICI Lombard</option>
                        <option value="Bajaj Allianz">Bajaj Allianz</option>
                        <option value="Aditya Birla">Aditya Birla</option>
                        <option value="Other">Other insurer</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="auth-policy"
                      className="block text-sm font-semibold text-slate-800 mb-1.5"
                    >
                      {t.policyLabel}
                    </label>
                    <div className="relative">
                      <FileCheck className="w-4 h-4 text-slate-600 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        id="auth-policy"
                        type="text"
                        placeholder={t.policyPlaceholder}
                        value={policyNo}
                        onChange={(e) => setPolicyNo(e.target.value)}
                        className="w-full pl-9 pr-3 py-2.5 text-base text-slate-900 placeholder:text-slate-500 rounded-xl border border-slate-300 bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Remember me (Unchecked by default for shared device privacy) */}
              <div className="pt-0.5">
                <label className="inline-flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-400 text-emerald-700 accent-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 cursor-pointer"
                  />
                  <span>{t.rememberMe}</span>
                </label>
              </div>

              {/* Primary CTA Button with Spinner Loading State */}
              <motion.button
                type="submit"
                disabled={loading}
                whileTap={{ scale: 0.99 }}
                className="w-full mt-2 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-70 text-white text-base font-semibold py-3 rounded-full shadow-md shadow-emerald-700/25 transition-colors flex items-center justify-center gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {loading
                    ? isResettingPassword
                      ? t.resettingPassword
                      : mode === 'login'
                      ? t.signingIn
                      : t.creatingAccount
                    : isResettingPassword
                    ? t.submitReset
                    : mode === 'login'
                    ? t.submitLogin
                    : t.submitSignup}
                </span>
              </motion.button>
            </form>

            {/* Sentence Case Divider */}
            <div className="relative my-5 text-center">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-slate-200" />
              </div>
              <span className="relative bg-white px-3 text-xs font-medium text-slate-600">
                {t.orDivider}
              </span>
            </div>

            {/* Google Single Sign-On Pill */}
            <button
              type="button"
              disabled={loading}
              onClick={() => void handleGoogleSignIn()}
              className="w-full py-2.5 px-4 bg-white hover:bg-slate-50 border border-slate-300 rounded-full text-sm font-semibold text-slate-800 flex items-center justify-center gap-2.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                />
                <path
                  fill="#34A853"
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                />
                <path
                  fill="#EA4335"
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                />
              </svg>
              <span>{t.googleBtn}</span>
            </button>

            {/* Footer Switch Link */}
            <div className="mt-4 text-center text-sm text-slate-700">
              {mode === 'login' ? (
                <>
                  {t.noAccount}{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setMode('signup');
                      setIsResettingPassword(false);
                      setOtpSent(false);
                      setOtpCode('');
                      setFieldErrors({});
                      setInfoMessage('');
                      setServerError('');
                    }}
                    className="font-bold text-emerald-700 hover:text-emerald-900 hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded"
                  >
                    {t.switchToSignup}
                  </button>
                </>
              ) : (
                <>
                  {t.haveAccount}{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setIsResettingPassword(false);
                      setOtpSent(false);
                      setOtpCode('');
                      setFieldErrors({});
                      setInfoMessage('');
                      setServerError('');
                    }}
                    className="font-bold text-emerald-700 hover:text-emerald-900 hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded"
                  >
                    {t.switchToLogin}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Merged Verifiable Device-Privacy Strip inside Form Card (no 3rd nested box) */}
          <div className="mt-6 pt-4 border-t border-slate-200 flex items-center justify-between gap-3 text-xs text-slate-700">
            <div className="flex items-center gap-2 font-medium">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>{t.trustHeadline}</span>
            </div>
            <span className="hidden sm:inline-block font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full shrink-0">
              {t.trustSub}
            </span>
          </div>
        </div>
      </motion.div>
    </div>
  );
};
