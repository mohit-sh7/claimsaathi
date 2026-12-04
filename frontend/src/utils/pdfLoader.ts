import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

/**
 * Loads a PDF byte buffer via pdfjs-dist Web Worker and transparently falls back
 * to the bundled main-thread worker module if an extension, proxy, or strict MIME
 * header interferes with external .mjs worker loading.
 */
export async function loadPdfWithWorkerFallback(
  bytes: Uint8Array
): Promise<{
  task: pdfjsLib.PDFDocumentLoadingTask;
  doc: pdfjsLib.PDFDocumentProxy;
}> {
  let task = pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice()) });
  try {
    const doc = await task.promise;
    return { task, doc };
  } catch {
    await task.destroy().catch(() => {});
    const g = globalThis as { pdfjsWorker?: unknown };
    if (!g.pdfjsWorker) {
      g.pdfjsWorker = await import('pdfjs-dist/build/pdf.worker.min.mjs');
    }
    task = pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice()) });
    const doc = await task.promise;
    return { task, doc };
  }
}

export { pdfjsLib };
