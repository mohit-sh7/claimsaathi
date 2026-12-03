import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  ClaimTypeCode,
  InsurerCode,
  SanitizedScanHistoryEntryDto,
  getAuthToken,
  mapInsurerNameToCode,
} from '../lib/api';
import {
  fetchClaimScanHistory,
  fetchDocumentPreviewAsFile,
} from '../lib/claimWorkflow';
import { useLiveClaimScan } from '../hooks/useLiveClaimScan';

export type ScannerTab = 'upload' | 'checklist' | 'history';

export interface AutoCutMeta {
  wasAutoCut: boolean;
  wasResized: boolean;
  documentDetected: boolean;
  confidence: number;
  resizedWidth?: number;
  resizedHeight?: number;
}

interface ActiveScanStoragePointer {
  claimId: string;
  docId: string;
  insurerCode: InsurerCode;
  claimType: ClaimTypeCode;
  docType: string;
  fileExt: string;
  startedAt: string;
}

const ACTIVE_SCAN_STORAGE_KEY = 'claimsaathi_active_scan_v1';
const SANITIZED_HISTORY_STORAGE_KEY = 'claimsaathi_scan_history_v1';

export type LiveClaimScanState = ReturnType<typeof useLiveClaimScan>;

interface ScanSessionContextValue {
  live: LiveClaimScanState;
  scannerTab: ScannerTab;
  setScannerTab: React.Dispatch<React.SetStateAction<ScannerTab>>;
  insurerCode: InsurerCode;
  setInsurerCode: React.Dispatch<React.SetStateAction<InsurerCode>>;
  claimType: ClaimTypeCode;
  setClaimType: React.Dispatch<React.SetStateAction<ClaimTypeCode>>;
  docType: string;
  setDocType: React.Dispatch<React.SetStateAction<string>>;
  uploadedFile: File | null;
  setUploadedFile: React.Dispatch<React.SetStateAction<File | null>>;
  originalUploadedFile: File | null;
  setOriginalUploadedFile: React.Dispatch<React.SetStateAction<File | null>>;
  autoCutFileRef: File | null;
  setAutoCutFileRef: React.Dispatch<React.SetStateAction<File | null>>;
  showingOriginalCrop: boolean;
  setShowingOriginalCrop: React.Dispatch<React.SetStateAction<boolean>>;
  autoCutMeta: AutoCutMeta | null;
  setAutoCutMeta: React.Dispatch<React.SetStateAction<AutoCutMeta | null>>;
  usingSample: boolean;
  setUsingSample: React.Dispatch<React.SetStateAction<boolean>>;
  activeZoneId: string | null;
  setActiveZoneId: React.Dispatch<React.SetStateAction<string | null>>;
  scanHistory: SanitizedScanHistoryEntryDto[];
  historyLoading: boolean;
  notificationVersion: number;
  bumpNotifications: () => void;
  refreshHistory: () => Promise<SanitizedScanHistoryEntryDto[]>;
  loadClaimFromHistory: (entry: SanitizedScanHistoryEntryDto, docIdOverride?: string) => Promise<void>;
  resetScanSession: (keepClaimContext?: boolean) => void;
}

const ScanSessionContext = createContext<ScanSessionContextValue | null>(null);

function readActivePointer(): ActiveScanStoragePointer | null {
  try {
    const raw = window.sessionStorage.getItem(ACTIVE_SCAN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveScanStoragePointer>;
    if (!parsed.claimId || !parsed.docId) return null;
    return {
      claimId: parsed.claimId,
      docId: parsed.docId,
      insurerCode: parsed.insurerCode || 'STAR_HEALTH',
      claimType: parsed.claimType || 'REIMBURSEMENT',
      docType: parsed.docType || '',
      fileExt: parsed.fileExt || 'pdf',
      startedAt: parsed.startedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function writeActivePointer(pointer: ActiveScanStoragePointer | null): void {
  try {
    if (!pointer) {
      window.sessionStorage.removeItem(ACTIVE_SCAN_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(ACTIVE_SCAN_STORAGE_KEY, JSON.stringify(pointer));
    }
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

function readCachedSanitizedHistory(): SanitizedScanHistoryEntryDto[] {
  try {
    const raw = window.sessionStorage.getItem(SANITIZED_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SanitizedScanHistoryEntryDto[]) : [];
  } catch {
    return [];
  }
}

function writeCachedSanitizedHistory(entries: SanitizedScanHistoryEntryDto[]): void {
  try {
    window.sessionStorage.setItem(SANITIZED_HISTORY_STORAGE_KEY, JSON.stringify(entries.slice(0, 25)));
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

export const ScanSessionProvider: React.FC<{
  isAuthenticated: boolean;
  defaultInsurerName?: string;
  onRequireAuth?: () => void;
  children: React.ReactNode;
}> = ({ isAuthenticated, defaultInsurerName, onRequireAuth, children }) => {
  const [scannerTab, setScannerTab] = useState<ScannerTab>('upload');
  const [insurerCode, setInsurerCode] = useState<InsurerCode>(() =>
    mapInsurerNameToCode(defaultInsurerName)
  );
  const [claimType, setClaimType] = useState<ClaimTypeCode>('REIMBURSEMENT');
  const [docType, setDocType] = useState<string>('');

  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [originalUploadedFile, setOriginalUploadedFile] = useState<File | null>(null);
  const [autoCutFileRef, setAutoCutFileRef] = useState<File | null>(null);
  const [showingOriginalCrop, setShowingOriginalCrop] = useState<boolean>(false);
  const [autoCutMeta, setAutoCutMeta] = useState<AutoCutMeta | null>(null);
  const [usingSample, setUsingSample] = useState<boolean>(false);
  const [activeZoneId, setActiveZoneId] = useState<string | null>('pharmacy');

  const [scanHistory, setScanHistory] = useState<SanitizedScanHistoryEntryDto[]>(() =>
    isAuthenticated ? readCachedSanitizedHistory() : []
  );
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  const [notificationVersion, setNotificationVersion] = useState<number>(0);

  const hydratedResumeRef = useRef<boolean>(false);

  const bumpNotifications = useCallback(() => {
    setNotificationVersion((v) => v + 1);
  }, []);

  const refreshHistory = useCallback(async (): Promise<SanitizedScanHistoryEntryDto[]> => {
    if (!getAuthToken()) {
      setScanHistory([]);
      writeCachedSanitizedHistory([]);
      return [];
    }
    setHistoryLoading(true);
    try {
      const items = await fetchClaimScanHistory();
      setScanHistory(items);
      writeCachedSanitizedHistory(items);
      return items;
    } catch {
      return [];
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const live = useLiveClaimScan({
    onRequireAuth,
    onScanSettled: () => {
      writeActivePointer(null);
      bumpNotifications();
      void refreshHistory();
    },
  });

  // Persist anonymous scan pointer while a background scan is active
  useEffect(() => {
    if (live.scanPhase === 'scanning' && live.claimId && live.docId && !usingSample) {
      const extMatch = uploadedFile?.name.split('.').pop()?.toLowerCase() || 'pdf';
      writeActivePointer({
        claimId: live.claimId,
        docId: live.docId,
        insurerCode,
        claimType,
        docType,
        fileExt: extMatch,
        startedAt: new Date().toISOString(),
      });
    }
  }, [
    live.scanPhase,
    live.claimId,
    live.docId,
    usingSample,
    uploadedFile,
    insurerCode,
    claimType,
    docType,
  ]);

  const hydratePreviewIfMissing = useCallback(
    async (claimId: string, docId: string, docTypeHint: string, extHint: string) => {
      const sanitizedLabel = `scanned-${(docTypeHint || 'document').replace(/[^a-z0-9_-]/gi, '_')}.${extHint || 'pdf'}`;
      const restored = await fetchDocumentPreviewAsFile(claimId, docId, sanitizedLabel);
      if (restored) {
        setUploadedFile((prev) => prev || restored);
      }
    },
    []
  );

  // Sync default insurer if user signed in after mount and has no active scan
  useEffect(() => {
    if (defaultInsurerName && !live.claimId && !uploadedFile) {
      setInsurerCode(mapInsurerNameToCode(defaultInsurerName));
    }
  }, [defaultInsurerName, live.claimId, uploadedFile]);

  // Load history and resume any active backend scan on login or reload
  useEffect(() => {
    if (!isAuthenticated || !getAuthToken()) {
      hydratedResumeRef.current = false;
      live.resetLiveState(false);
      setUploadedFile(null);
      setOriginalUploadedFile(null);
      setAutoCutFileRef(null);
      setAutoCutMeta(null);
      setUsingSample(false);
      setScanHistory([]);
      writeActivePointer(null);
      writeCachedSanitizedHistory([]);
      return;
    }

    if (hydratedResumeRef.current) return;
    hydratedResumeRef.current = true;

    const bootstrap = async () => {
      const pointer = readActivePointer();
      if (pointer && !live.claimId) {
        setInsurerCode(pointer.insurerCode);
        setClaimType(pointer.claimType);
        setDocType(pointer.docType);
        setUsingSample(false);
        void hydratePreviewIfMissing(pointer.claimId, pointer.docId, pointer.docType, pointer.fileExt);
        await live.resumeExistingScan(
          pointer.claimId,
          pointer.docId,
          'Reconnected to active backend scan...'
        );
      }

      const items = await refreshHistory();
      if (!pointer && !live.claimId && items.length > 0) {
        const activeClaim = items.find((entry) =>
          entry.documents.some((d) => {
            const st = d.ocrStatus.toUpperCase();
            return st === 'PENDING' || st === 'PROCESSING';
          })
        );
        const activeDoc = activeClaim?.documents.find((d) => {
          const st = d.ocrStatus.toUpperCase();
          return st === 'PENDING' || st === 'PROCESSING';
        });
        if (activeClaim && activeDoc) {
          setInsurerCode((activeClaim.insurerCode as InsurerCode) || 'STAR_HEALTH');
          setClaimType((activeClaim.claimType as ClaimTypeCode) || 'REIMBURSEMENT');
          setDocType(activeDoc.docType || '');
          setUsingSample(false);
          void hydratePreviewIfMissing(
            activeClaim.claimId,
            activeDoc.docId,
            activeDoc.docType,
            activeDoc.fileExt
          );
          await live.resumeExistingScan(
            activeClaim.claimId,
            activeDoc.docId,
            'Continuing background OCR scan...'
          );
        }
      }
    };

    void bootstrap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  const loadClaimFromHistory = useCallback(
    async (entry: SanitizedScanHistoryEntryDto, docIdOverride?: string) => {
      const targetDoc =
        (docIdOverride
          ? entry.documents.find((d) => d.docId === docIdOverride)
          : entry.documents[entry.documents.length - 1]) || null;
      if (!targetDoc) return;

      setUsingSample(false);
      setInsurerCode((entry.insurerCode as InsurerCode) || 'STAR_HEALTH');
      setClaimType((entry.claimType as ClaimTypeCode) || 'REIMBURSEMENT');
      setDocType(targetDoc.docType || '');
      setOriginalUploadedFile(null);
      setAutoCutFileRef(null);
      setAutoCutMeta(null);
      setShowingOriginalCrop(false);
      setActiveZoneId(null);
      setScannerTab('upload');

      void (async () => {
        const sanitizedLabel = `scanned-${(targetDoc.docType || 'document').replace(/[^a-z0-9_-]/gi, '_')}.${targetDoc.fileExt || 'pdf'}`;
        const restored = await fetchDocumentPreviewAsFile(entry.claimId, targetDoc.docId, sanitizedLabel);
        if (restored) {
          setUploadedFile(restored);
        }
      })();

      await live.resumeExistingScan(
        entry.claimId,
        targetDoc.docId,
        'Restoring scan report from anonymized logs...'
      );
    },
    [live]
  );

  const resetScanSession = useCallback(
    (keepClaimContext = false) => {
      writeActivePointer(null);
      live.resetLiveState(keepClaimContext);
      setUploadedFile(null);
      setOriginalUploadedFile(null);
      setAutoCutFileRef(null);
      setAutoCutMeta(null);
      setShowingOriginalCrop(false);
      setUsingSample(false);
    },
    [live]
  );

  return (
    <ScanSessionContext.Provider
      value={{
        live,
        scannerTab,
        setScannerTab,
        insurerCode,
        setInsurerCode,
        claimType,
        setClaimType,
        docType,
        setDocType,
        uploadedFile,
        setUploadedFile,
        originalUploadedFile,
        setOriginalUploadedFile,
        autoCutFileRef,
        setAutoCutFileRef,
        showingOriginalCrop,
        setShowingOriginalCrop,
        autoCutMeta,
        setAutoCutMeta,
        usingSample,
        setUsingSample,
        activeZoneId,
        setActiveZoneId,
        scanHistory,
        historyLoading,
        notificationVersion,
        bumpNotifications,
        refreshHistory,
        loadClaimFromHistory,
        resetScanSession,
      }}
    >
      {children}
    </ScanSessionContext.Provider>
  );
};

export function useScanSession(): ScanSessionContextValue {
  const ctx = useContext(ScanSessionContext);
  if (!ctx) {
    throw new Error('useScanSession must be used inside a ScanSessionProvider');
  }
  return ctx;
}
