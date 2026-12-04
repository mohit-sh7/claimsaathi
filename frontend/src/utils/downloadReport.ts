export interface GeneratedPdfAsset {
  blob: Blob;
  filename: string;
}

export function base64ToPdfBlob(base64: string): Blob {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: 'application/pdf' });
}

/**
 * Triggers a browser download from a Blob without revoking the object URL
 * synchronously (which can abort slow/deferred browser downloads).
 */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  if (blob.size <= 0) {
    throw new Error('Downloaded file was empty.');
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/**
 * Uses the native File System Access save dialog directly (bypassing browser
 * download extensions such as expired IDM hooks) when triggered inside a user
 * click gesture, falling back cleanly to a standard blob anchor download.
 */
export async function savePdfBlobDirect(blob: Blob, filename: string): Promise<'picker' | 'anchor'> {
  const pickerWin = window as unknown as {
    showSaveFilePicker?: (opts: {
      suggestedName: string;
      types: Array<{ description: string; accept: Record<string, string[]> }>;
    }) => Promise<{
      createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }>;
    }>;
  };

  if (typeof pickerWin.showSaveFilePicker === 'function') {
    try {
      const handle = await pickerWin.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: 'PDF Document', accept: { 'application/pdf': ['.pdf'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return 'picker';
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        throw err;
      }
      // Fall through to standard anchor download if gesture expired or unsupported
    }
  }

  triggerBlobDownload(blob, filename);
  return 'anchor';
}

/**
 * Triggers a browser download for a generated plain-text / markdown document.
 */
export function downloadTextReport(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  triggerBlobDownload(blob, filename);
}

function toAsciiPdfSafe(input: string): string {
  return String(input || '')
    .replace(/\u20B9/g, 'Rs. ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapLine(text: string, maxChars = 88): string[] {
  const clean = text.replace(/\r/g, '');
  if (!clean.trim()) return [''];
  const words = clean.split(/\s+/);
  const out: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) out.push(current);
      current = word;
    }
  }
  if (current) out.push(current);
  return out;
}

/**
 * Builds a valid multi-page A4 PDF report for offline / sample scans
 * without external PDF library dependencies in the browser bundle.
 */
export function buildSimplePdfReportBytes(title: string, rawLines: string[]): Uint8Array {
  const wrappedLines: Array<{ text: string; bold?: boolean }> = [
    { text: toAsciiPdfSafe(title), bold: true },
    { text: '='.repeat(Math.min(72, Math.max(24, title.length))) },
    { text: '' },
  ];

  for (const raw of rawLines) {
    const subLines = String(raw ?? '').split('\n');
    for (const sub of subLines) {
      for (const line of wrapLine(sub, 88)) {
        wrappedLines.push({ text: toAsciiPdfSafe(line) });
      }
    }
  }

  const linesPerPage = 48;
  const pageChunks: Array<Array<{ text: string; bold?: boolean }>> = [];
  for (let i = 0; i < wrappedLines.length; i += linesPerPage) {
    pageChunks.push(wrappedLines.slice(i, i + linesPerPage));
  }
  if (pageChunks.length === 0) pageChunks.push([{ text: toAsciiPdfSafe(title), bold: true }]);

  // Object layout:
  // 1: Catalog, 2: Pages, 3: Helvetica, 4: Helvetica-Bold, then pairs of (Page, Content)
  const objects: string[] = [];
  const pageObjIds: number[] = [];

  pageChunks.forEach((_, idx) => {
    const pageObjId = 5 + idx * 2;
    pageObjIds.push(pageObjId);
  });

  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>\nendobj\n`
  );
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');
  objects.push('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n');

  pageChunks.forEach((chunk, idx) => {
    const pageObjId = 5 + idx * 2;
    const contentObjId = pageObjId + 1;
    const ops: string[] = ['BT', '/F2 12 Tf', '48 790 Td', '15 TL'];

    chunk.forEach((entry, lineIdx) => {
      const fontCmd = entry.bold ? '/F2 12 Tf' : '/F1 10 Tf';
      ops.push(fontCmd);
      if (lineIdx === 0) {
        ops.push(`(${entry.text}) Tj`);
      } else {
        ops.push(`T* (${entry.text}) Tj`);
      }
    });
    ops.push('ET');
    const stream = ops.join('\n');

    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`
    );
  });

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

  return new TextEncoder().encode(pdf);
}

export function downloadPdfFromTextReport(
  filename: string,
  title: string,
  lines: string[]
): GeneratedPdfAsset {
  const bytes = buildSimplePdfReportBytes(title, lines);
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
  const finalName = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  triggerBlobDownload(blob, finalName);
  return { blob, filename: finalName };
}
