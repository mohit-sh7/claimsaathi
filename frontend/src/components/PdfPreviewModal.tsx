import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, ExternalLink, Loader2, X } from 'lucide-react';
import { GeneratedPdfAsset, savePdfBlobDirect } from '../utils/downloadReport';
import { loadPdfWithWorkerFallback, pdfjsLib } from '../utils/pdfLoader';

interface PdfPreviewModalProps {
  asset: GeneratedPdfAsset | null;
  onClose: () => void;
}

export const PdfPreviewModal: React.FC<PdfPreviewModalProps> = ({ asset, onClose }) => {
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pageNumber, setPageNumber] = useState<number>(1);
  const [pageCount, setPageCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!asset) {
      setPdfDoc(null);
      setPageCount(0);
      setPageNumber(1);
      setError(null);
      setSaveMessage(null);
      return;
    }

    let cancelled = false;
    let activeTask: pdfjsLib.PDFDocumentLoadingTask | null = null;

    const load = async () => {
      setLoading(true);
      setError(null);
      setSaveMessage(null);
      try {
        const buffer = await asset.blob.arrayBuffer();
        if (cancelled) return;
        const { task, doc } = await loadPdfWithWorkerFallback(new Uint8Array(buffer));
        activeTask = task;
        if (cancelled) {
          await task.destroy();
          return;
        }
        setPdfDoc(doc);
        setPageCount(doc.numPages);
        setPageNumber(1);
      } catch {
        if (!cancelled) {
          setError('Could not render PDF pages in preview.');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
      if (activeTask) {
        activeTask.destroy().catch(() => {});
      }
    };
  }, [asset]);

  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    const render = async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled || !canvasRef.current) return;
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = Math.min(2.2, Math.max(1.25, 760 / baseViewport.width));
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        renderTask = page.render({ canvasContext: ctx, canvas, viewport });
        await renderTask.promise;
      } catch {
        // Ignore cancelled renders
      }
    };

    void render();
    return () => {
      cancelled = true;
      if (renderTask) renderTask.cancel();
    };
  }, [pdfDoc, pageNumber]);

  if (!asset) return null;

  const handleDirectSave = async () => {
    setSaveMessage(null);
    try {
      const mode = await savePdfBlobDirect(asset.blob, asset.filename);
      setSaveMessage(
        mode === 'picker'
          ? `Saved ${asset.filename} directly to your chosen folder.`
          : `Download started for ${asset.filename}.`
      );
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        setSaveMessage('Could not save file. Try opening it in a new tab to print/save.');
      }
    }
  };

  const handleOpenTab = () => {
    const url = URL.createObjectURL(asset.blob);
    window.open(url, '_blank', 'noopener,noreferrer');
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="PDF Report Preview"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-900 truncate">{asset.filename}</h3>
            <p className="text-[11px] text-slate-500">
              Verified PDF Report ({Math.max(1, Math.round(asset.blob.size / 1024))} KB)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleDirectSave()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Save PDF</span>
            </button>
            <button
              type="button"
              onClick={handleOpenTab}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 text-xs font-semibold cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Open in Tab</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close PDF preview"
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/60 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {saveMessage && (
          <div className="px-4 py-2 bg-emerald-50 border-b border-emerald-200 text-xs text-emerald-900 font-medium">
            {saveMessage}
          </div>
        )}

        <div className="flex-1 overflow-auto bg-slate-100 p-4 flex flex-col items-center justify-start">
          {loading ? (
            <div className="py-16 flex flex-col items-center gap-2 text-slate-600 text-xs">
              <Loader2 className="w-6 h-6 animate-spin text-emerald-700" />
              <span>Rendering PDF report...</span>
            </div>
          ) : error ? (
            <div className="py-12 text-center space-y-2 text-xs text-slate-600">
              <p>{error}</p>
              <button
                type="button"
                onClick={handleOpenTab}
                className="underline text-emerald-700 font-semibold cursor-pointer"
              >
                Open PDF directly in browser tab
              </button>
            </div>
          ) : (
            <canvas
              ref={canvasRef}
              className="max-w-full h-auto rounded-lg shadow-md border border-slate-200 bg-white"
            />
          )}
        </div>

        {pageCount > 1 && (
          <div className="px-4 py-2.5 border-t border-slate-200 bg-white flex items-center justify-center gap-3 text-xs font-semibold text-slate-700">
            <button
              type="button"
              disabled={pageNumber <= 1}
              onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Prev</span>
            </button>
            <span className="tabular-nums">
              Page {pageNumber} of {pageCount}
            </span>
            <button
              type="button"
              disabled={pageNumber >= pageCount}
              onClick={() => setPageNumber((p) => Math.min(pageCount, p + 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
