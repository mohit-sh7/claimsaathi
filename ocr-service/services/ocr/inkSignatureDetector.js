import sharp from "sharp";

const SIG_LABEL_REGEX =
  /(?:doctor(?:'s)?\s*signature|authorised\s*signatory|authorized\s*signatory|hospital\s*(?:stamp|seal)|treating\s*doctor\s*sign|cashier\s*signature|pharmacist\s*signature|patient\s*signature|signature\s*(?:of|&|\/)?|signatory)/i;
const PLACEHOLDER_TEXT_REGEX = /\[\s*[^\]]*placeholder[^\]]*\]|intentionally\s+left/i;

function isInsidePrintedLine(px, py, scaledBoxes) {
  for (const b of scaledBoxes) {
    if (px >= b.x0 && px <= b.x1 && py >= b.y0 && py <= b.y1) return true;
  }
  return false;
}

function buildCandidateRois(imgW, imgH, lines, srcWidth, srcHeight) {
  const sx = srcWidth && srcWidth > 0 ? imgW / srcWidth : 1;
  const sy = srcHeight && srcHeight > 0 ? imgH / srcHeight : 1;
  const rois = [];
  const printedBoxes = [];

  for (const line of lines ?? []) {
    const b = line?.bbox;
    if (!b) continue;
    const x0 = Math.max(0, Math.floor(b.x0 * sx) - 2);
    const y0 = Math.max(0, Math.floor(b.y0 * sy) - 2);
    const x1 = Math.min(imgW, Math.ceil(b.x1 * sx) + 2);
    const y1 = Math.min(imgH, Math.ceil(b.y1 * sy) + 2);
    if (x1 > x0 && y1 > y0) printedBoxes.push({ x0, y0, x1, y1 });

    if (SIG_LABEL_REGEX.test(line.text ?? "") && !PLACEHOLDER_TEXT_REGEX.test(line.text ?? "")) {
      const lineH = Math.max(12, y1 - y0);
      // Inspect space immediately above the printed label and immediately to its right
      rois.push({
        x0: Math.max(0, x0 - Math.round(imgW * 0.04)),
        y0: Math.max(0, y0 - Math.round(Math.max(imgH * 0.08, lineH * 4))),
        x1: Math.min(imgW, Math.max(x1 + Math.round(imgW * 0.14), x0 + Math.round(imgW * 0.34))),
        y1: Math.min(imgH, y1 + Math.round(lineH * 0.5)),
      });
    }
  }

  // Always include standard bottom-right and bottom-left hospital attestation zones
  rois.push(
    {
      x0: Math.floor(imgW * 0.48),
      y0: Math.floor(imgH * 0.72),
      x1: Math.floor(imgW * 0.96),
      y1: Math.floor(imgH * 0.96),
    },
    {
      x0: Math.floor(imgW * 0.04),
      y0: Math.floor(imgH * 0.74),
      x1: Math.floor(imgW * 0.46),
      y1: Math.floor(imgH * 0.96),
    },
  );

  return { rois, printedBoxes };
}

/**
 * Lightweight pure-Node ink/stamp contour detector using Sharp raw pixels (~20 MB RAM).
 * Used when 236 MB YOLOS ONNX weights exceed container RAM (e.g. 512 MB free instances).
 */
export async function detectSignaturesWithSharpInk(input, options = {}) {
  const minConfidence = Number(options.minConfidence ?? 0.5);
  const targetWidth = 800;
  const baseImage = Buffer.isBuffer(input) || typeof input === "string" ? sharp(input) : sharp(input);
  const origMeta = await baseImage.metadata();
  const origW = origMeta.width || 1000;
  const origH = origMeta.height || 1400;
  const scale = origW > targetWidth ? targetWidth / origW : 1;
  const procW = Math.max(64, Math.round(origW * scale));
  const procH = Math.max(64, Math.round(origH * scale));

  const { data } = await baseImage
    .resize(procW, procH, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { rois, printedBoxes } = buildCandidateRois(
    procW,
    procH,
    options.lines,
    options.pageWidth ?? origW,
    options.pageHeight ?? origH,
  );

  const detections = [];
  for (const roi of rois) {
    const rw = roi.x1 - roi.x0;
    const rh = roi.y1 - roi.y0;
    if (rw < 30 || rh < 18) continue;

    let inkPixels = 0;
    let coloredInkPixels = 0;
    let minX = procW;
    let minY = procH;
    let maxX = 0;
    let maxY = 0;
    const activeRows = new Set();

    for (let y = roi.y0; y < roi.y1; y++) {
      for (let x = roi.x0; x < roi.x1; x++) {
        if (isInsidePrintedLine(x, y, printedBoxes)) continue;
        const idx = (y * procW + x) * 3;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;

        const isColoredInk = maxC - minC >= 28 && minC < 205 && lum < 215;
        const isDarkInk = lum < 145;
        if (!isColoredInk && !isDarkInk) continue;

        inkPixels++;
        if (isColoredInk) coloredInkPixels++;
        activeRows.add(y);
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }

    if (inkPixels < 40) continue;
    const boxW = maxX - minX + 1;
    const boxH = maxY - minY + 1;
    // Reject flat single-line horizontal rules (e.g., blank `____` underline)
    if (boxW < 24 || boxH < 12 || activeRows.size < 9) continue;

    const roiArea = rw * rh;
    const density = inkPixels / roiArea;
    if (density < 0.005 || density > 0.45) continue;

    const colorRatio = coloredInkPixels / inkPixels;
    const rawConf = Math.min(0.94, 0.52 + density * 2.2 + colorRatio * 0.25);
    const confidence = Math.round(rawConf * 10000) / 10000;
    if (confidence < minConfidence) continue;

    detections.push({
      bbox: {
        x0: Math.round((minX / scale) * 100) / 100,
        y0: Math.round((minY / scale) * 100) / 100,
        x1: Math.round(((maxX + 1) / scale) * 100) / 100,
        y1: Math.round(((maxY + 1) / scale) * 100) / 100,
      },
      confidence,
    });
  }

  // Deduplicate overlapping detections keeping highest confidence
  detections.sort((a, b) => b.confidence - a.confidence);
  const kept = [];
  for (const det of detections) {
    const overlaps = kept.some((k) => {
      const ix0 = Math.max(k.bbox.x0, det.bbox.x0);
      const iy0 = Math.max(k.bbox.y0, det.bbox.y0);
      const ix1 = Math.min(k.bbox.x1, det.bbox.x1);
      const iy1 = Math.min(k.bbox.y1, det.bbox.y1);
      if (ix1 <= ix0 || iy1 <= iy0) return false;
      const inter = (ix1 - ix0) * (iy1 - iy0);
      const area = (det.bbox.x1 - det.bbox.x0) * (det.bbox.y1 - det.bbox.y0);
      return inter / Math.max(1, area) > 0.3;
    });
    if (!overlaps) kept.push(det);
  }

  return {
    signatures: kept,
    imageWidth: origW,
    imageHeight: origH,
    signatureModel: "sharp-ink-contour-v1",
  };
}
