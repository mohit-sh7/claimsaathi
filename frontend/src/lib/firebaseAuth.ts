import { FirebaseApp, getApps, initializeApp } from 'firebase/app';
import {
  Auth,
  GoogleAuthProvider,
  getAuth,
  isSignInWithEmailLink,
  sendSignInLinkToEmail,
  signInWithEmailLink,
  signInWithPopup,
} from 'firebase/auth';

const EMAIL_LINK_STORAGE_KEY = 'claimsaathi_firebase_email_signin_v1';

interface FirebaseWebEnv {
  VITE_FIREBASE_API_KEY?: string;
  VITE_FIREBASE_AUTH_DOMAIN?: string;
  VITE_FIREBASE_PROJECT_ID?: string;
  VITE_FIREBASE_APP_ID?: string;
}

function getFirebaseConfig() {
  const metaEnv = ((import.meta as unknown as { env?: FirebaseWebEnv }).env ?? {}) as FirebaseWebEnv;
  return {
    apiKey: (metaEnv.VITE_FIREBASE_API_KEY ?? '').trim(),
    authDomain: (metaEnv.VITE_FIREBASE_AUTH_DOMAIN ?? '').trim(),
    projectId: (metaEnv.VITE_FIREBASE_PROJECT_ID ?? '').trim(),
    appId: (metaEnv.VITE_FIREBASE_APP_ID ?? '').trim(),
  };
}

export function isFirebaseConfigured(): boolean {
  const cfg = getFirebaseConfig();
  return Boolean(cfg.apiKey && cfg.authDomain && cfg.projectId && cfg.appId);
}

function getFirebaseAuthInstance(): Auth {
  const cfg = getFirebaseConfig();
  if (!cfg.apiKey || !cfg.authDomain || !cfg.projectId || !cfg.appId) {
    throw new Error('Firebase Web config is not configured.');
  }
  const existing = getApps();
  const app: FirebaseApp = existing.length > 0 ? existing[0] : initializeApp(cfg);
  return getAuth(app);
}

export async function sendFirebaseEmailSignInLink(email: string): Promise<void> {
  const auth = getFirebaseAuthInstance();
  const normalized = email.trim();
  const redirectUrl = `${window.location.origin}${window.location.pathname}`;
  await sendSignInLinkToEmail(auth, normalized, {
    url: redirectUrl,
    handleCodeInApp: true,
  });
  try {
    window.localStorage.setItem(EMAIL_LINK_STORAGE_KEY, normalized);
  } catch {
    // Ignore storage errors in strict privacy mode
  }
}

export async function signInWithGoogleFirebase(): Promise<{
  idToken: string;
  email: string;
  name: string;
}> {
  const auth = getFirebaseAuthInstance();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const credential = await signInWithPopup(auth, provider);
  const idToken = await credential.user.getIdToken();
  return {
    idToken,
    email: credential.user.email ?? '',
    name: credential.user.displayName ?? credential.user.email?.split('@')[0] ?? 'ClaimSaathi User',
  };
}

export async function completeFirebaseEmailLinkIfPresent(): Promise<{
  idToken: string;
  email: string;
  name: string;
} | null> {
  if (!isFirebaseConfigured()) return null;
  const auth = getFirebaseAuthInstance();
  if (!isSignInWithEmailLink(auth, window.location.href)) {
    return null;
  }

  let savedEmail = '';
  try {
    savedEmail = window.localStorage.getItem(EMAIL_LINK_STORAGE_KEY) ?? '';
  } catch {
    savedEmail = '';
  }
  if (!savedEmail) {
    savedEmail = window.prompt('Please confirm your Gmail / email address to complete sign-in:') ?? '';
  }
  if (!savedEmail.trim()) {
    return null;
  }

  const result = await signInWithEmailLink(auth, savedEmail.trim(), window.location.href);
  try {
    window.localStorage.removeItem(EMAIL_LINK_STORAGE_KEY);
    const cleanUrl = `${window.location.origin}${window.location.pathname}`;
    window.history.replaceState({}, document.title, cleanUrl);
  } catch {
    // Ignore history/storage restrictions
  }

  const idToken = await result.user.getIdToken();
  return {
    idToken,
    email: result.user.email ?? savedEmail.trim(),
    name: result.user.displayName ?? savedEmail.trim().split('@')[0] ?? 'ClaimSaathi User',
  };
}
