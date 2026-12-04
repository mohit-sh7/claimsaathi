import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { HighlightBoxDto } from '../lib/api';
import { loadPdfWithWorkerFallback, pdfjsLib } from '../utils/pdfLoader';

export interface HighlightZone {
  id: string;
  checkKey?: string;
  label: string;
  status: 'pass' | 'warning' | 'error' | 'info';
  top: string;
  left: string;
  width: string;
  height: string;
  colorHex?: string;
  page?: number;
  reason?: string;
  isDetection?: boolean;
}

const normalizeZoneStatus = (
  status?: string,
  colorHex?: string
): 'pass' | 'warning' | 'error' | 'info' => {
  const s = (status || '').toLowerCase();
  const hex = (colorHex || '').toUpperCase();
  if (s === 'error' || s === 'missing' || s === 'failed' || hex === '#EF4444') return 'error';
  if (s === 'warning' || s === 'action_required' || hex === '#F59E0B') return 'warning';
  if (s === 'pass' || s === 'passed' || s === 'verified' || hex === '#22C55E') return 'pass';
  if (s === 'info') return 'info';
  return 'info';
};

const toClampedPercent = (raw: number): number => {
  if (!Number.isFinite(raw)) return 0;
  const pct = raw > 1 ? raw : raw * 100;
  return Math.min(100, Math.max(0, pct));
};

export function mapHighlightBoxesToZones(boxes: HighlightBoxDto[]): HighlightZone[] {
  return boxes.map((box, index) => {
    const leftPct = toClampedPercent(box.x);
    const topPct = toClampedPercent(box.y);
    const widthPct = Math.min(100 - leftPct, Math.max(0.5, toClampedPercent(box.w)));
    const heightPct = Math.min(100 - topPct, Math.max(0.5, toClampedPercent(box.h)));

    return {
      id: box.id || `box-${index}`,
      checkKey: box.checkKey,
      label: box.label || box.title || `Check #${index + 1}`,
      status: normalizeZoneStatus(box.severity || box.status, box.colorHex),
      colorHex: box.colorHex,
      page: box.page,
      reason: box.reason || box.detail,
      isDetection: box.isDetection,
      top: `${topPct}%`,
      left: `${leftPct}%`,
      width: `${widthPct}%`,
      height: `${heightPct}%`,
    };
  });
}

interface DocumentScanCanvasProps {
  file: File | null;
  fileName: string;
  scanPhase: 'ready' | 'scanning' | 'done';
  zones: HighlightZone[];
  activeZoneId?: string | null;
  onSelectZone?: (id: string) => void;
  onPrimaryAction: () => void;
  onReplaceFile: () => void;
  compact?: boolean;
}

export const DocumentScanCanvas: React.FC<DocumentScanCanvasProps> = ({
  file,
  fileName,
  scanPhase,
  zones,
  activeZoneId,
  onSelectZone,
  onPrimaryAction,
  onReplaceFile,
  compact = false,
}) => {
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState<number>(0);
  const [pdfPageNumber, setPdfPageNumber] = useState<number>(1);
  const [pdfLoading, setPdfLoading] = useState<boolean>(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfFallbackUrl, setPdfFallbackUrl] = useState<string | null>(null);
  const pdfCanvasRef = useRef<HTMLCanvasElement>(null);

  const isPdfFile = Boolean(
    file && (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'))
  );
  const isImageFile = Boolean(file && file.type.startsWith('image/'));

  // Handle image object URL
  useEffect(() => {
    if (!file || !isImageFile) {
      setImagePreviewUrl(null);
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    setImagePreviewUrl(objectUrl);

    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [file, isImageFile]);

  // Load PDF document when a PDF File is provided
  useEffect(() => {
    if (!file || !isPdfFile) {
      setPdfDoc(null);
      setPdfPageCount(0);
      setPdfPageNumber(1);
      setPdfError(null);
      setPdfFallbackUrl(null);
      setPdfLoading(false);
      return;
    }

    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    const fallbackObjectUrl = URL.createObjectURL(file);

    const loadPdf = async () => {
      setPdfLoading(true);
      setPdfError(null);
      setPdfFallbackUrl(null);
      try {
        const buffer = await file.arrayBuffer();
        if (cancelled) return;

        const loaded = await loadPdfWithWorkerFallback(new Uint8Array(buffer));
        loadingTask = loaded.task;
        const doc = loaded.doc;

        if (cancelled) {
          await loadingTask.destroy();
          return;
        }
        setPdfDoc(doc);
        setPdfPageCount(doc.numPages);
        setPdfPageNumber(1);
      } catch {
        if (!cancelled) {
          setPdfError('Could not render PDF canvas preview. Showing native PDF fallback below.');
          setPdfFallbackUrl(fallbackObjectUrl);
          setPdfDoc(null);
          setPdfPageCount(0);
        }
      } finally {
        if (!cancelled) {
          setPdfLoading(false);
        }
      }
    };

    loadPdf();

    return () => {
      cancelled = true;
      URL.revokeObjectURL(fallbackObjectUrl);
      if (loadingTask) {
        loadingTask.destroy().catch(() => {});
      }
    };
  }, [file, isPdfFile]);

  // Render the active PDF page to canvas
  useEffect(() => {
    if (!pdfDoc || !pdfCanvasRef.current) return;

    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    const renderPage = async () => {
      try {
        const page = await pdfDoc.getPage(pdfPageNumber);
        if (cancelled || !pdfCanvasRef.current) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const targetWidth = compact ? 640 : 880;
        const scale = Math.min(2.5, Math.max(1.2, targetWidth / baseViewport.width));
        const viewport = page.getViewport({ scale });

        const canvas = pdfCanvasRef.current;
        const context = canvas.getContext('2d');
        if (!context) return;

        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);

        renderTask = page.render({
          canvasContext: context,
          canvas,
          viewport,
        });

        await renderTask.promise;
      } catch {
        // Ignore cancelled render tasks
      }
    };

    renderPage();

    return () => {
      cancelled = true;
      if (renderTask) {
        renderTask.cancel();
      }
    };
  }, [pdfDoc, pdfPageNumber, compact]);

  // Auto-switch PDF page when selecting a finding/highlight on another page
  useEffect(() => {
    if (!activeZoneId || !isPdfFile || pdfPageCount <= 1) return;
    const targetZone = zones.find((z) => z.id === activeZoneId);
    if (
      targetZone?.page &&
      targetZone.page >= 1 &&
      targetZone.page <= pdfPageCount &&
      targetZone.page !== pdfPageNumber
    ) {
      setPdfPageNumber(targetZone.page);
    }
  }, [activeZoneId, zones, isPdfFile, pdfPageCount, pdfPageNumber]);

  const ctaLabel =
    scanPhase === 'ready'
      ? 'Start Now'
      : scanPhase === 'scanning'
      ? 'Scanning...'
      : 'Download Report';

  const renderHighlightOverlay = () => {
    const visibleZones = zones.filter(
      (zone) => !isPdfFile || !zone.page || zone.page === pdfPageNumber
    );
    if (visibleZones.length === 0) return null;

    return (
      <div className="absolute inset-0 pointer-events-none">
        {visibleZones.map((zone) => {
          const isActive = activeZoneId === zone.id;
          const resolvedStatus = normalizeZoneStatus(zone.status, zone.colorHex);
          const dashedExpected = zone.isDetection === false ? 'border-dashed border-2' : '';

          let boxStyle = '';
          let badgeBg = 'bg-slate-900 text-white';

          if (resolvedStatus === 'error') {
            boxStyle = isActive
              ? 'bg-red-500/35 border-2 border-red-600 ring-2 ring-red-500/50'
              : 'bg-red-500/20 border-2 border-red-500';
            badgeBg = 'bg-red-600 text-white';
          } else if (resolvedStatus === 'warning') {
            boxStyle = isActive
              ? 'bg-yellow-300/45 border-2 border-amber-500 ring-2 ring-amber-400/60'
              : 'bg-yellow-300/30 border-2 border-amber-400';
            badgeBg = 'bg-amber-400 text-slate-950';
          } else if (resolvedStatus === 'info') {
            boxStyle = isActive
              ? 'bg-slate-400/35 border-2 border-slate-600 ring-2 ring-slate-500/40'
              : 'bg-slate-300/25 border-2 border-slate-500/75';
            badgeBg = 'bg-slate-800 text-white';
          } else {
            boxStyle = isActive
              ? 'bg-emerald-300/45 border-2 border-emerald-600 ring-2 ring-emerald-500/40'
              : 'bg-emerald-200/35 border-2 border-emerald-500/80';
            badgeBg = 'bg-emerald-800 text-white';
          }

          const customHexStyle: React.CSSProperties =
            zone.colorHex &&
            !['#EF4444', '#F59E0B', '#22C55E'].includes(zone.colorHex.toUpperCase())
              ? {
                  borderColor: zone.colorHex,
                  backgroundColor: `${zone.colorHex}26`,
                }
              : {};

          const leftNum = parseFloat(zone.left) || 0;
          const topNum = parseFloat(zone.top) || 0;
          const alignRightClass = leftNum > 52 ? 'right-0' : 'left-0';
          const verticalBadgeClass = topNum < 10 ? 'top-full mt-1' : '-top-6';

          return (
            <motion.button
              key={zone.id}
              type="button"
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{
                opacity: 1,
                scale: isActive ? 1.01 : 1,
              }}
              transition={{ duration: 0.22, delay: Math.min(0.25, visibleZones.indexOf(zone) * 0.04) }}
              whileHover={{ scale: 1.015 }}
              onClick={() => onSelectZone?.(zone.id)}
              style={{
                top: zone.top,
                left: zone.left,
                width: zone.width,
                height: zone.height,
                minHeight: '6px',
                ...customHexStyle,
              }}
              title={zone.reason ? `${zone.label}: ${zone.reason}` : zone.label}
              aria-label={zone.reason ? `${zone.label} — ${zone.reason}` : zone.label}
              className={`absolute pointer-events-auto rounded-[4px] border transition-colors cursor-pointer group ${dashedExpected} ${boxStyle}`}
            >
              <span
                className={`absolute ${verticalBadgeClass} ${alignRightClass} px-1.5 py-0.5 rounded text-[9px] font-semibold max-w-[190px] truncate shadow-xs transition-opacity z-30 ${
                  isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                } ${badgeBg}`}
              >
                {zone.label}
              </span>
            </motion.button>
          );
        })}
      </div>
    );
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, ease: 'easeOut' }}
      className={`relative w-full rounded-[26px] overflow-hidden border border-slate-200 bg-white shadow-[0_14px_40px_-14px_rgba(15,23,42,0.18)] select-none ${
        compact ? 'min-h-[380px] sm:min-h-[440px]' : 'min-h-[460px] sm:min-h-[540px] lg:min-h-[600px] xl:min-h-[640px]'
      } flex flex-col`}
    >
      {/* Top Floating File & PDF Page Controls */}
      <div className="absolute top-3 inset-x-3 z-20 flex items-center justify-between gap-2 pointer-events-none">
        <div className="inline-flex items-center gap-2 bg-slate-950/80 backdrop-blur-md text-white text-[11px] font-medium px-3 py-1.5 rounded-full max-w-[56%] pointer-events-auto shadow-sm">
          <FileText className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span className="truncate">{fileName}</span>
        </div>

        <div className="flex items-center gap-1.5 pointer-events-auto">
          {isPdfFile && pdfPageCount > 1 && (
            <div className="inline-flex items-center gap-1 bg-white/95 border border-slate-200 rounded-full px-2 py-1 text-[11px] font-semibold text-slate-800 shadow-sm tabular-nums">
              <button
                type="button"
                onClick={() => setPdfPageNumber((p) => Math.max(1, p - 1))}
                disabled={pdfPageNumber <= 1}
                aria-label="Previous PDF page"
                className="p-0.5 rounded-full hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="px-1">
                {pdfPageNumber}/{pdfPageCount}
              </span>
              <button
                type="button"
                onClick={() => setPdfPageNumber((p) => Math.min(pdfPageCount, p + 1))}
                disabled={pdfPageNumber >= pdfPageCount}
                aria-label="Next PDF page"
                className="p-0.5 rounded-full hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onReplaceFile}
            className="inline-flex items-center gap-1 bg-white/95 hover:bg-white text-slate-800 border border-slate-200 text-[11px] font-semibold px-3 py-1.5 rounded-full shadow-sm cursor-pointer transition-colors"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Change</span>
          </button>
        </div>
      </div>

      {/* Document Surface + Pin-Exact Highlight Wrapper */}
      <div className="relative flex-1 bg-[#F1F3F5] flex items-center justify-center overflow-hidden">
        {imagePreviewUrl ? (
          <div className="w-full h-full flex items-center justify-center p-3 pt-14 pb-20">
            <motion.div
              key={imagePreviewUrl}
              initial={{ opacity: 0, scale: 0.985 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.25 }}
              className="relative inline-block max-w-full rounded-lg shadow-sm bg-white"
            >
              <img
                src={imagePreviewUrl}
                alt={`Uploaded document ${fileName}`}
                className="block max-w-full max-h-[480px] lg:max-h-[540px] w-auto h-auto rounded-lg"
              />
              {renderHighlightOverlay()}
            </motion.div>
          </div>
        ) : isPdfFile ? (
          <div className="w-full h-full flex items-center justify-center p-3 pt-14 pb-20 bg-[#F1F3F5]">
            {pdfLoading ? (
              <div className="flex flex-col items-center gap-2 text-slate-500 text-xs">
                <Loader2 className="w-6 h-6 animate-spin text-emerald-700" />
                <span>Rendering PDF preview...</span>
              </div>
            ) : pdfError ? (
              pdfFallbackUrl ? (
                <div className="w-full h-full flex flex-col items-center justify-center gap-2">
                  <object
                    data={pdfFallbackUrl}
                    type="application/pdf"
                    aria-label={fileName}
                    className="w-full h-[460px] lg:h-[520px] rounded-lg border border-slate-200 bg-white"
                  >
                    <div className="max-w-xs mx-auto text-center space-y-2 p-4 bg-white rounded-xl border border-slate-200 text-xs text-slate-600">
                      <FileText className="w-6 h-6 text-slate-400 mx-auto" />
                      <p>Could not preview this PDF (it may be password-protected). You can still run the scan.</p>
                    </div>
                  </object>
                </div>
              ) : (
                <div className="max-w-xs text-center space-y-2 p-4 bg-white rounded-xl border border-slate-200 text-xs text-slate-600">
                  <FileText className="w-6 h-6 text-slate-400 mx-auto" />
                  <p>{pdfError}</p>
                </div>
              )
            ) : (
              <motion.div
                key={pdfPageNumber}
                initial={{ opacity: 0.6, scale: 0.99 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.2 }}
                className="relative inline-block max-w-full rounded-lg shadow-sm bg-white"
              >
                <canvas
                  ref={pdfCanvasRef}
                  className="block max-w-full max-h-[480px] lg:max-h-[540px] w-auto h-auto rounded-lg bg-white"
                />
                {renderHighlightOverlay()}
              </motion.div>
            )}
          </div>
        ) : (
          /* Sample Document Paper Preview */
          <div className="relative w-full h-full px-6 sm:px-8 pt-14 pb-24 bg-white text-slate-800 font-mono text-[11px] sm:text-xs space-y-4">
            <div className="border-b-2 border-slate-900 pb-2 flex items-center justify-between">
              <span className="font-bold tracking-wider uppercase text-slate-900">
                Hospital Discharge &amp; Bill Summary
              </span>
              <span className="text-[10px] text-slate-500">IRDAI-DOCKET</span>
            </div>

            <div className="grid grid-cols-2 gap-2 border-b border-slate-300 pb-2 text-[11px]">
              <div>
                <p className="text-slate-400 text-[10px]">PATIENT / REG NO.</p>
                <p className="font-semibold">Case #CS-2026-418</p>
              </div>
              <div>
                <p className="text-slate-400 text-[10px]">DIAGNOSIS CODE</p>
                <p className="font-semibold">ICD-10 Verified</p>
              </div>
            </div>

            <div className="space-y-2.5 pt-1">
              <p className="font-bold text-slate-900">(Pharmacy &amp; Medication)</p>
              <div className="pl-3 space-y-1.5 text-slate-700">
                <p>Pharmacy Tax Invoice — DL No. check</p>
                <p>Consultation Prescription Link</p>
              </div>

              <p className="font-bold text-slate-900 pt-1">(Consumables &amp; Implants)</p>
              <div className="pl-3 space-y-1.5 text-slate-700">
                <p>OT Consumables &amp; PPE — ₹12,400</p>
                <p>Implant Barcode / Sticker Attachment</p>
              </div>

              <p className="font-bold text-slate-900 pt-1">(Hospital Attestation)</p>
              <div className="pl-3 space-y-1 text-slate-700">
                <p>Treating Doctor Signature &amp; Hospital Seal</p>
              </div>
            </div>

            {renderHighlightOverlay()}
          </div>
        )}

        {/* Scanning Laser Sweep Animation */}
        {scanPhase === 'scanning' && (
          <motion.div
            aria-hidden="true"
            initial={{ top: '6%' }}
            animate={{ top: ['6%', '88%', '6%'] }}
            transition={{ duration: 1.5, repeat: Infinity, ease: 'easeInOut' }}
            className="absolute inset-x-4 h-0.5 bg-emerald-500 shadow-[0_0_14px_3px_rgba(16,185,129,0.65)] z-20 pointer-events-none"
          />
        )}

        {/* Subtle Bottom Gradient Vignette for Floating CTA Legibility */}
        <div
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-slate-950/35 via-slate-950/10 to-transparent pointer-events-none z-10"
        />
      </div>

      {/* Bottom Floating Highlight Color Legend + Dark Pill CTA */}
      <div className="absolute bottom-4 inset-x-0 z-20 flex flex-col items-center gap-2 px-4 pointer-events-none">
        {scanPhase === 'done' && zones.length > 0 && (
          <div className="pointer-events-auto inline-flex flex-wrap items-center justify-center gap-3 bg-white/95 backdrop-blur-sm border border-slate-200 rounded-full px-3 py-1 text-[10px] font-semibold text-slate-700 shadow-xs">
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-red-500/30 border-2 border-red-500" />
              Missing Sig / Error
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-yellow-300/45 border-2 border-amber-400" />
              Empty Field / Warning
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-emerald-300/40 border-2 border-emerald-500" />
              Verified
            </span>
          </div>
        )}
        <motion.button
          type="button"
          onClick={onPrimaryAction}
          disabled={scanPhase === 'scanning'}
          whileHover={{ scale: scanPhase === 'scanning' ? 1 : 1.03 }}
          whileTap={{ scale: scanPhase === 'scanning' ? 1 : 0.96 }}
          className="pointer-events-auto inline-flex items-center justify-between gap-5 bg-emerald-950 hover:bg-emerald-900 disabled:opacity-90 text-white rounded-full pl-6 pr-2 py-2 shadow-[0_12px_30px_rgba(6,78,59,0.35)] cursor-pointer transition-colors min-w-[200px]"
        >
          <span className="text-sm font-semibold tracking-tight">{ctaLabel}</span>
          <span className="w-9 h-9 rounded-full bg-white text-emerald-950 flex items-center justify-center shrink-0">
            {scanPhase === 'scanning' ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : scanPhase === 'done' ? (
              <Download className="w-4 h-4" />
            ) : (
              <ArrowRight className="w-4 h-4" />
            )}
          </span>
        </motion.button>
      </div>
    </motion.div>
  );
};
