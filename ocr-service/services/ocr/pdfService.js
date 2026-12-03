import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import posPath from "node:path/posix";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { pdf } from "pdf-to-img";

const pdfjsDir = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));

/** Rasterize every PDF page to PNG while enforcing the configured page limit. */
export async function convertPdfToImages(
  pdfPath,
  outputDir,
  maxPages = Number(process.env.OCR_MAX_PDF_PAGES ?? 100),
) {
  const scale = Number(process.env.OCR_PDF_SCALE ?? 2);
  const document = await pdf(pdfPath, { scale });

  try {
    const limit = Number.isFinite(maxPages) && maxPages > 0 ? maxPages : Infinity;
    if (document.length > limit) {
      throw new Error(`PDF exceeds the maximum limit of ${limit} pages (${document.length} pages).`);
    }
    if (document.length === 0) return [];

    await fs.mkdir(outputDir, { recursive: true });
    const imagePaths = [];
    let pageNumber = 1;

    for await (const image of document) {
      if (pageNumber > limit) {
        throw new Error(`PDF exceeds the maximum limit of ${limit} pages.`);
      }
      const outputPath = path.join(outputDir, `page-${pageNumber}.png`);
      await fs.writeFile(outputPath, image);
      imagePaths.push(outputPath);
      pageNumber++;
    }

    return imagePaths;
  } finally {
    await document.destroy().catch(() => {});
  }
}

/**
 * Inspect PDF pages: extract embedded native text (with optional bbox) when sufficient,
 * and rasterize only scanned/image pages to PNG for OCR.
 */
export async function preparePdfPages(pdfPath, outputDir, options = {}) {
  const maxPages = options.maxPdfPages ?? Number(process.env.OCR_MAX_PDF_PAGES ?? 100);
  const scale = options.scale ?? Number(process.env.OCR_PDF_SCALE ?? 2);
  const useNativeText = options.useNativeText ?? process.env.OCR_PDF_NATIVE_TEXT !== "false";
  const nativeMinChars = options.nativeMinCharacters ?? Number(process.env.OCR_PDF_NATIVE_MIN_CHARS ?? 40);
  const includeBbox = Boolean(options.includeBbox);

  const bytes = new Uint8Array(await fs.readFile(pdfPath));
  const loadingTask = pdfjs.getDocument({
    data: bytes,
    standardFontDataUrl: posPath.join(pdfjsDir.replaceAll("\\", "/"), "standard_fonts/"),
    cMapUrl: posPath.join(pdfjsDir.replaceAll("\\", "/"), "cmaps/"),
    cMapPacked: true,
    isEvalSupported: false,
  });

  let pdfDoc = null;
  let rasterDoc = null;

  try {
    pdfDoc = await loadingTask.promise;
    const limit = Number.isFinite(maxPages) && maxPages > 0 ? maxPages : Infinity;
    if (pdfDoc.numPages > limit) {
      throw new Error(`PDF exceeds the maximum limit of ${limit} pages (${pdfDoc.numPages} pages).`);
    }
    if (pdfDoc.numPages === 0) return [];

    const startPage = Math.max(1, Number(options.startPage ?? 1));
    const endPage = options.endPage ? Math.min(pdfDoc.numPages, Number(options.endPage)) : pdfDoc.numPages;

    const pages = [];
    for (let pageNumber = startPage; pageNumber <= endPage; pageNumber++) {
      if (useNativeText) {
        const page = await pdfDoc.getPage(pageNumber);
        const nativeResult = await extractNativePageText(page, scale, includeBbox);
        const usefulChars = (nativeResult.text.match(/[\p{L}\p{N}]/gu) ?? []).length;
        if (usefulChars >= nativeMinChars) {
          pages.push({ page: pageNumber, kind: "native", result: nativeResult });
          continue;
        }
      }

      if (!rasterDoc) {
        await fs.mkdir(outputDir, { recursive: true });
        rasterDoc = await pdf(pdfPath, { scale });
      }
      const imageBuffer = await rasterDoc.getPage(pageNumber);
      const imagePath = path.join(outputDir, `page-${pageNumber}.png`);
      await fs.writeFile(imagePath, imageBuffer);
      pages.push({ page: pageNumber, kind: "image", imagePath });
    }

    Object.defineProperty(pages, "totalPages", { value: pdfDoc.numPages, enumerable: false });
    return pages;
  } finally {
    await rasterDoc?.destroy().catch(() => {});
    await loadingTask.destroy().catch(() => {});
  }
}

async function extractNativePageText(page, scale, includeBbox) {
  const viewport = page.getViewport({ scale });
  const content = await page.getTextContent();
  const spans = [];

  for (const item of content.items ?? []) {
    const str = String(item?.str ?? "");
    if (!str.trim()) continue;
    const tx = pdfjs.Util.transform(viewport.transform, item.transform);
    const x0 = tx[4];
    const baselineY = tx[5];
    const fontHeight = Math.max(Math.hypot(tx[2], tx[3]), item.height ? item.height * scale : 10);
    const width = Math.max((item.width ?? 0) * scale, 1);
    spans.push({
      text: str,
      x0,
      y0: baselineY - fontHeight,
      x1: x0 + width,
      y1: baselineY,
      baselineY,
      fontHeight,
      tolerance: Math.max(4, fontHeight * 0.45),
    });
  }

  spans.sort((a, b) => a.baselineY - b.baselineY || a.x0 - b.x0);

  const grouped = [];
  for (const span of spans) {
    const lastGroup = grouped.at(-1);
    if (lastGroup && Math.abs(span.baselineY - lastGroup.baselineY) <= Math.max(span.tolerance, lastGroup.tolerance)) {
      lastGroup.items.push(span);
    } else {
      grouped.push({ baselineY: span.baselineY, tolerance: span.tolerance, items: [span] });
    }
  }

  const lines = [];
  for (const group of grouped) {
    group.items.sort((a, b) => a.x0 - b.x0);
    for (const cellItems of splitLineIntoCells(group.items)) {
      const text = joinLineSpans(cellItems).trim();
      if (!text) continue;
      const entry = { text, confidence: 1 };
      if (includeBbox) {
        entry.bbox = {
          x0: Math.round(Math.min(...cellItems.map((i) => i.x0))),
          y0: Math.round(Math.min(...cellItems.map((i) => i.y0))),
          x1: Math.round(Math.max(...cellItems.map((i) => i.x1))),
          y1: Math.round(Math.max(...cellItems.map((i) => i.y1))),
        };
      }
      lines.push(entry);
    }
  }

  return {
    text: lines.map((l) => l.text).join("\n"),
    lines,
    confidence: lines.length ? 1 : null,
    source: "pdf-text",
    pageWidth: Math.round(viewport.width),
    pageHeight: Math.round(viewport.height),
  };
}

/**
 * Lazy in-memory PDF page rasterizer (default ~120 DPI) for native pages when signature
 * detection is requested. Call `destroy()` in a `finally` block to release pdfjs handles.
 */
export function createPdfRasterizer(pdfPath, scale = 120 / 72) {
  let rasterDoc = null;
  return {
    async getPageBuffer(pageNumber) {
      if (!rasterDoc) {
        rasterDoc = await pdf(pdfPath, { scale });
      }
      return rasterDoc.getPage(pageNumber);
    },
    async destroy() {
      await rasterDoc?.destroy().catch(() => {});
      rasterDoc = null;
    },
  };
}

function splitLineIntoCells(items) {
  if (!items.length) return [];
  const cells = [[items[0]]];
  for (let i = 1; i < items.length; i++) {
    const prev = items[i - 1];
    const cur = items[i];
    const fontHeight = Math.max(prev.fontHeight, cur.fontHeight);
    const columnGap = Math.max(24, fontHeight * 1.4);
    if (cur.x0 - prev.x1 > columnGap) {
      cells.push([cur]);
    } else {
      cells.at(-1).push(cur);
    }
  }
  return cells;
}

function joinLineSpans(items) {
  let out = "";
  let prevX1 = null;
  for (const item of items) {
    const cleanText = String(item.text ?? "").replace(/\u0000/g, "");
    if (!cleanText) continue;
    if (prevX1 !== null && item.x0 - prevX1 > 0.8 && !out.endsWith(" ") && !cleanText.startsWith(" ")) {
      out += " ";
    }
    out += cleanText;
    prevX1 = item.x1;
  }
  return out;
}

/**
 * Strip identical running headers/footers (e.g. "Page 1 of 5") across 3+ page PDFs
 * while preserving lines containing financial or clinical claim keywords.
 */
export function stripRepeatedHeadersFooters(pages) {
  if (!Array.isArray(pages) || pages.length < 3) return pages;

  const normalizeHeader = (text) => text.trim().replace(/\d+/g, "#").toLowerCase();
  const protectedPattern = /\b(?:policy|claim|total|amount|bill|patient|admission|discharge|diagnosis|inr|rs\.?)\b|₹/i;
  const minCount = Math.ceil(pages.length * 0.6);

  const firstCounts = new Map();
  const lastCounts = new Map();

  for (const page of pages) {
    if (!page.lines?.length) continue;
    const headCount = Math.min(2, page.lines.length);
    for (let i = 0; i < headCount; i++) {
      const candidate = page.lines[i].text;
      if (candidate.length <= 80 && !protectedPattern.test(candidate)) {
        const key = normalizeHeader(candidate);
        firstCounts.set(key, (firstCounts.get(key) ?? 0) + 1);
      }
    }
    if (page.lines.length > 2) {
      const tailStart = Math.max(headCount, page.lines.length - 2);
      for (let i = tailStart; i < page.lines.length; i++) {
        const candidate = page.lines[i].text;
        if (candidate.length <= 80 && !protectedPattern.test(candidate)) {
          const key = normalizeHeader(candidate);
          lastCounts.set(key, (lastCounts.get(key) ?? 0) + 1);
        }
      }
    }
  }

  const repeatedFirst = new Set([...firstCounts].filter(([, count]) => count >= minCount).map(([k]) => k));
  const repeatedLast = new Set([...lastCounts].filter(([, count]) => count >= minCount).map(([k]) => k));
  if (!repeatedFirst.size && !repeatedLast.size) return pages;

  return pages.map((page) => {
    if (!page.lines?.length) return page;
    let lines = [...page.lines];
    let removedHead = 0;
    while (lines.length > 1 && removedHead < 2 && repeatedFirst.has(normalizeHeader(lines[0].text))) {
      lines = lines.slice(1);
      removedHead++;
    }
    let removedTail = 0;
    while (lines.length > 1 && removedTail < 2 && repeatedLast.has(normalizeHeader(lines.at(-1).text))) {
      lines = lines.slice(0, -1);
      removedTail++;
    }
    if (lines.length === page.lines.length) return page;
    return {
      ...page,
      lines,
      text: lines.map((l) => l.text).join("\n"),
    };
  });
}
