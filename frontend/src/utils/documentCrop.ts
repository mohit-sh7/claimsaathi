export interface NormalizedRect {
  /** Left coordinate normalized 0..1 */
  x: number;
  /** Top coordinate normalized 0..1 */
  y: number;
  /** Width normalized 0..1 */
  width: number;
  /** Height normalized 0..1 */
  height: number;
}

export interface DocumentDetectionResult {
  detected: boolean;
  needsCrop: boolean;
  confidence: number;
  rect: NormalizedRect;
  rejectionReason?: 'no_paper' | 'no_text' | 'too_small';
}

export interface AutoCutResult {
  file: File;
  originalFile: File;
  wasAutoCut: boolean;
  wasResized: boolean;
  documentDetected: boolean;
  confidence: number;
  cropRect: NormalizedRect | null;
  originalWidth?: number;
  originalHeight?: number;
  resizedWidth?: number;
  resizedHeight?: number;
}

export interface AutoProcessOptions {
  autoCrop?: boolean;
  autoResize?: boolean;
}

const FULL_FRAME_RECT: NormalizedRect = { x: 0, y: 0, width: 1, height: 1 };
const TARGET_MAX_LONG_SIDE = 1600;
const TARGET_MIN_LONG_SIDE = 1000;

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function smoothArray(arr: Float32Array, radius: number): Float32Array {
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    let sum = 0;
    let count = 0;
    const start = Math.max(0, i - radius);
    const end = Math.min(arr.length - 1, i + radius);
    for (let j = start; j <= end; j++) {
      sum += arr[j];
      count++;
    }
    out[i] = count > 0 ? sum / count : 0;
  }
  return out;
}

function findBestContiguousSpan(
  scores: Float32Array,
  threshold: number,
  minSpanLength: number
): { start: number; end: number; peak: number } | null {
  let maxScore = 0;
  for (let i = 0; i < scores.length; i++) {
    if (scores[i] > maxScore) maxScore = scores[i];
  }
  if (maxScore <= 0.02) return null;

  const activeThreshold = Math.max(threshold, maxScore * 0.28);
  const maxGap = Math.max(2, Math.floor(scores.length * 0.03));

  let bestStart = -1;
  let bestEnd = -1;
  let bestMass = 0;

  let curStart = -1;
  let curEnd = -1;
  let curMass = 0;
  let gap = 0;

  for (let i = 0; i < scores.length; i++) {
    if (scores[i] >= activeThreshold) {
      if (curStart === -1) {
        curStart = i;
        curMass = scores[i];
      } else {
        curMass += scores[i];
      }
      curEnd = i;
      gap = 0;
    } else if (curStart !== -1) {
      gap++;
      if (gap > maxGap) {
        if (curEnd - curStart + 1 >= minSpanLength && curMass > bestMass) {
          bestStart = curStart;
          bestEnd = curEnd;
          bestMass = curMass;
        }
        curStart = -1;
        curEnd = -1;
        curMass = 0;
        gap = 0;
      }
    }
  }

  if (curStart !== -1 && curEnd - curStart + 1 >= minSpanLength && curMass > bestMass) {
    bestStart = curStart;
    bestEnd = curEnd;
  }

  if (bestStart === -1 || bestEnd <= bestStart) return null;
  return { start: bestStart, end: bestEnd, peak: maxScore };
}

/**
 * Verifies whether a frame/image actually contains a readable rectangular paper document
 * (rejecting empty desks, blank walls, dark rooms, or random photos) and computes its bounds.
 */
export function detectDocumentFromCanvas(canvas: HTMLCanvasElement): DocumentDetectionResult {
  const srcW = canvas.width;
  const srcH = canvas.height;
  if (srcW < 24 || srcH < 24) {
    return {
      detected: false,
      needsCrop: false,
      confidence: 0,
      rect: FULL_FRAME_RECT,
      rejectionReason: 'too_small',
    };
  }

  const maxDim = 180;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(24, Math.round(srcW * scale));
  const h = Math.max(24, Math.round(srcH * scale));

  const work = document.createElement('canvas');
  work.width = w;
  work.height = h;
  const ctx = work.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return {
      detected: false,
      needsCrop: false,
      confidence: 0,
      rect: FULL_FRAME_RECT,
      rejectionReason: 'no_paper',
    };
  }

  ctx.drawImage(canvas, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  const lum = new Float32Array(w * h);
  const sat = new Float32Array(w * h);

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    lum[p] = 0.299 * r + 0.587 * g + 0.114 * b;
    sat[p] = Math.max(r, g, b) - Math.min(r, g, b);
  }

  // Sample border margins for background baseline
  const borderLums: number[] = [];
  const borderR: number[] = [];
  const borderG: number[] = [];
  const borderB: number[] = [];
  const marginX = Math.max(2, Math.floor(w * 0.05));
  const marginY = Math.max(2, Math.floor(h * 0.05));

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x < marginX || x >= w - marginX || y < marginY || y >= h - marginY) {
        const idx = y * w + x;
        const di = idx * 4;
        borderLums.push(lum[idx]);
        borderR.push(data[di]);
        borderG.push(data[di + 1]);
        borderB.push(data[di + 2]);
      }
    }
  }

  const bgLum = medianOf(borderLums);
  const bgMedR = medianOf(borderR);
  const bgMedG = medianOf(borderG);
  const bgMedB = medianOf(borderB);

  // Sample interior brightness
  const allCenterLums: number[] = [];
  const cxStart = Math.floor(w * 0.2);
  const cxEnd = Math.ceil(w * 0.8);
  const cyStart = Math.floor(h * 0.2);
  const cyEnd = Math.ceil(h * 0.8);
  for (let y = cyStart; y < cyEnd; y++) {
    for (let x = cxStart; x < cxEnd; x++) {
      allCenterLums.push(lum[y * w + x]);
    }
  }
  const centerSorted = [...allCenterLums].sort((a, b) => a - b);
  const paperLum = centerSorted[Math.floor(centerSorted.length * 0.78)] ?? 180;

  // Reject uniformly dark images outright (dark desk, covered lens, empty room)
  if (paperLum < 105) {
    return {
      detected: false,
      needsCrop: false,
      confidence: 10,
      rect: FULL_FRAME_RECT,
      rejectionReason: 'no_paper',
    };
  }

  const hasClearBrightnessStep = paperLum - bgLum >= 20;
  const adaptivePaperThresh = hasClearBrightnessStep
    ? Math.max(118, bgLum + (paperLum - bgLum) * 0.42)
    : Math.max(145, paperLum * 0.78);

  const docMap = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const di = idx * 4;
      const l = lum[idx];
      const s = sat[idx];

      const gx = Math.abs(lum[idx + 1] - lum[idx - 1]);
      const gy = Math.abs(lum[idx + w] - lum[idx - w]);
      const edge = Math.min(1, (gx + gy) / 56);

      const dr = data[di] - bgMedR;
      const dg = data[di + 1] - bgMedG;
      const db = data[di + 2] - bgMedB;
      const colorShift = Math.sqrt(dr * dr + dg * dg + db * db);

      const isPaperTone = l >= adaptivePaperThresh && s < 64 ? 1 : 0;
      const distinctForeground =
        hasClearBrightnessStep && colorShift > 26 && l > bgLum + 14 ? 0.85 : 0;
      const textOnPaper = l >= adaptivePaperThresh * 0.82 && edge > 0.34 ? 0.65 : 0;

      docMap[idx] = Math.max(isPaperTone, distinctForeground, textOnPaper);
    }
  }

  // Row and column projection to locate paper region
  const rowDensity = new Float32Array(h);
  const colDensity = new Float32Array(w);

  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = 0; x < w; x++) {
      sum += docMap[y * w + x];
    }
    rowDensity[y] = sum / w;
  }

  const smoothRow = smoothArray(rowDensity, Math.max(1, Math.floor(h * 0.015)));
  const rowSpan = findBestContiguousSpan(smoothRow, 0.16, Math.floor(h * 0.22));
  if (!rowSpan) {
    return {
      detected: false,
      needsCrop: false,
      confidence: 15,
      rect: FULL_FRAME_RECT,
      rejectionReason: 'no_paper',
    };
  }

  const rowHeight = Math.max(1, rowSpan.end - rowSpan.start + 1);
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = rowSpan.start; y <= rowSpan.end; y++) {
      sum += docMap[y * w + x];
    }
    colDensity[x] = sum / rowHeight;
  }

  const smoothCol = smoothArray(colDensity, Math.max(1, Math.floor(w * 0.015)));
  const colSpan = findBestContiguousSpan(smoothCol, 0.16, Math.floor(w * 0.22));
  if (!colSpan) {
    return {
      detected: false,
      needsCrop: false,
      confidence: 18,
      rect: FULL_FRAME_RECT,
      rejectionReason: 'no_paper',
    };
  }

  // Refine row span within selected column band
  const refinedRowDensity = new Float32Array(h);
  const colWidth = Math.max(1, colSpan.end - colSpan.start + 1);
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = colSpan.start; x <= colSpan.end; x++) {
      sum += docMap[y * w + x];
    }
    refinedRowDensity[y] = sum / colWidth;
  }
  const refinedRow = smoothArray(refinedRowDensity, Math.max(1, Math.floor(h * 0.015)));
  const finalRowSpan = findBestContiguousSpan(refinedRow, 0.18, Math.floor(h * 0.22)) ?? rowSpan;

  // Verify interior content of candidate box actually looks like a document (paper tone + printed/written strokes)
  const boxLeft = colSpan.start;
  const boxRight = colSpan.end;
  const boxTop = finalRowSpan.start;
  const boxBottom = finalRowSpan.end;

  const insetX = Math.max(1, Math.floor((boxRight - boxLeft) * 0.06));
  const insetY = Math.max(1, Math.floor((boxBottom - boxTop) * 0.06));
  const inLeft = Math.min(boxRight, boxLeft + insetX);
  const inRight = Math.max(inLeft + 1, boxRight - insetX);
  const inTop = Math.min(boxBottom, boxTop + insetY);
  const inBottom = Math.max(inTop + 1, boxBottom - insetY);

  let boxPixels = 0;
  let paperPixels = 0;
  let satSum = 0;
  let textEdgePixels = 0;
  let boxLums: number[] = [];

  for (let y = boxTop; y <= boxBottom; y++) {
    for (let x = boxLeft; x <= boxRight; x++) {
      const idx = y * w + x;
      boxPixels++;
      satSum += sat[idx];
      boxLums.push(lum[idx]);
      if (lum[idx] >= 120 && sat[idx] < 68) {
        paperPixels++;
      }

      if (x >= inLeft && x <= inRight && y >= inTop && y <= inBottom && x > 0 && x < w - 1 && y > 0 && y < h - 1) {
        const gx = Math.abs(lum[idx + 1] - lum[idx - 1]);
        const gy = Math.abs(lum[idx + w] - lum[idx - w]);
        if (gx + gy >= 26) {
          textEdgePixels++;
        }
      }
    }
  }

  const interiorPixels = Math.max(1, (inRight - inLeft + 1) * (inBottom - inTop + 1));
  const paperFraction = paperPixels / Math.max(1, boxPixels);
  const meanSat = satSum / Math.max(1, boxPixels);
  const strokeFraction = textEdgePixels / interiorPixels;
  boxLums.sort((a, b) => a - b);
  const p90BoxLum = boxLums[Math.floor(boxLums.length * 0.9)] ?? 0;

  // Check if region truly represents a bright, low-saturation paper sheet with actual text/linework
  if (paperFraction < 0.36 || meanSat > 62 || p90BoxLum < 125) {
    return {
      detected: false,
      needsCrop: false,
      confidence: 22,
      rect: FULL_FRAME_RECT,
      rejectionReason: 'no_paper',
    };
  }

  if (strokeFraction < 0.012) {
    return {
      detected: false,
      needsCrop: false,
      confidence: 35,
      rect: FULL_FRAME_RECT,
      rejectionReason: 'no_text',
    };
  }

  // Gentle 2.2% safety margin padding so document borders/seals remain intact
  const padX = 0.022;
  const padY = 0.022;

  const normX = Math.max(0, boxLeft / w - padX);
  const normY = Math.max(0, boxTop / h - padY);
  const normRight = Math.min(1, (boxRight + 1) / w + padX);
  const normBottom = Math.min(1, (boxBottom + 1) / h + padY);

  const normW = Math.max(0, normRight - normX);
  const normH = Math.max(0, normBottom - normY);
  const area = normW * normH;

  if (normW < 0.24 || normH < 0.24 || area < 0.14) {
    return {
      detected: false,
      needsCrop: false,
      confidence: 25,
      rect: FULL_FRAME_RECT,
      rejectionReason: 'too_small',
    };
  }

  const needsCrop = normW < 0.94 || normH < 0.94;
  const confidence = Math.min(
    99,
    Math.max(
      62,
      Math.round(
        56 +
          (hasClearBrightnessStep ? 20 : 10) +
          Math.min(12, paperFraction * 14) +
          Math.min(11, strokeFraction * 90)
      )
    )
  );

  return {
    detected: true,
    needsCrop,
    confidence,
    rect: {
      x: Number(normX.toFixed(4)),
      y: Number(normY.toFixed(4)),
      width: Number(normW.toFixed(4)),
      height: Number(normH.toFixed(4)),
    },
  };
}

function computeScanTargetDimensions(cropWidth: number, cropHeight: number): {
  outW: number;
  outH: number;
  wasResized: boolean;
} {
  const longSide = Math.max(cropWidth, cropHeight);
  let scale = 1;

  if (longSide > TARGET_MAX_LONG_SIDE) {
    scale = TARGET_MAX_LONG_SIDE / longSide;
  } else if (longSide < TARGET_MIN_LONG_SIDE) {
    scale = Math.min(2.5, TARGET_MIN_LONG_SIDE / Math.max(1, longSide));
  }

  const outW = Math.max(1, Math.round(cropWidth * scale));
  const outH = Math.max(1, Math.round(cropHeight * scale));
  return {
    outW,
    outH,
    wasResized: outW !== cropWidth || outH !== cropHeight,
  };
}

function cropAndResizeSourceToFile(
  source: HTMLImageElement | HTMLVideoElement,
  sourceWidth: number,
  sourceHeight: number,
  rect: NormalizedRect,
  fileName: string,
  allowResize: boolean
): Promise<{ file: File; outW: number; outH: number; wasResized: boolean } | null> {
  return new Promise((resolve) => {
    const sx = Math.max(0, Math.round(rect.x * sourceWidth));
    const sy = Math.max(0, Math.round(rect.y * sourceHeight));
    const sw = Math.max(1, Math.min(sourceWidth - sx, Math.round(rect.width * sourceWidth)));
    const sh = Math.max(1, Math.min(sourceHeight - sy, Math.round(rect.height * sourceHeight)));

    const sized = allowResize
      ? computeScanTargetDimensions(sw, sh)
      : { outW: sw, outH: sh, wasResized: false };

    const outCanvas = document.createElement('canvas');
    outCanvas.width = sized.outW;
    outCanvas.height = sized.outH;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) {
      resolve(null);
      return;
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, sized.outW, sized.outH);

    outCanvas.toBlob(
      (blob) => {
        if (!blob) {
          resolve(null);
          return;
        }
        resolve({
          file: new File([blob], fileName, { type: 'image/jpeg' }),
          outW: sized.outW,
          outH: sized.outH,
          wasResized: sized.wasResized,
        });
      },
      'image/jpeg',
      0.92
    );
  });
}

/**
 * Validates that an uploaded image contains a document, automatically trims desk margins
 * when present, and resizes it to uniform scan-ready dimensions before audit.
 * PDF files pass through directly as already-formatted documents.
 */
export async function autoCutDocumentFile(
  file: File,
  optionsOrEnabled: boolean | AutoProcessOptions = true
): Promise<AutoCutResult> {
  const options: AutoProcessOptions =
    typeof optionsOrEnabled === 'boolean'
      ? { autoCrop: optionsOrEnabled, autoResize: true }
      : { autoCrop: optionsOrEnabled.autoCrop ?? true, autoResize: optionsOrEnabled.autoResize ?? true };

  const isImage =
    file.type.startsWith('image/') ||
    /\.(png|jpe?g|webp)$/i.test(file.name);

  if (!isImage) {
    return {
      file,
      originalFile: file,
      wasAutoCut: false,
      wasResized: false,
      documentDetected: true,
      confidence: 100,
      cropRect: null,
    };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = objectUrl;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to decode image'));
    });

    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (!natW || !natH) {
      return {
        file,
        originalFile: file,
        wasAutoCut: false,
        wasResized: false,
        documentDetected: false,
        confidence: 0,
        cropRect: null,
      };
    }

    const analysisCanvas = document.createElement('canvas');
    const maxSide = 220;
    const scale = Math.min(1, maxSide / Math.max(natW, natH));
    analysisCanvas.width = Math.max(24, Math.round(natW * scale));
    analysisCanvas.height = Math.max(24, Math.round(natH * scale));
    const actx = analysisCanvas.getContext('2d');
    if (!actx) {
      return {
        file,
        originalFile: file,
        wasAutoCut: false,
        wasResized: false,
        documentDetected: false,
        confidence: 0,
        cropRect: null,
        originalWidth: natW,
        originalHeight: natH,
      };
    }
    actx.drawImage(img, 0, 0, analysisCanvas.width, analysisCanvas.height);

    const detection = detectDocumentFromCanvas(analysisCanvas);
    if (!detection.detected) {
      return {
        file,
        originalFile: file,
        wasAutoCut: false,
        wasResized: false,
        documentDetected: false,
        confidence: detection.confidence,
        cropRect: null,
        originalWidth: natW,
        originalHeight: natH,
      };
    }

    const shouldCrop = Boolean(options.autoCrop && detection.needsCrop);
    const activeRect = shouldCrop ? detection.rect : FULL_FRAME_RECT;

    const cropW = Math.round(activeRect.width * natW);
    const cropH = Math.round(activeRect.height * natH);
    const resizePlan = options.autoResize
      ? computeScanTargetDimensions(cropW, cropH)
      : { outW: cropW, outH: cropH, wasResized: false };

    if (!shouldCrop && !resizePlan.wasResized) {
      return {
        file,
        originalFile: file,
        wasAutoCut: false,
        wasResized: false,
        documentDetected: true,
        confidence: detection.confidence,
        cropRect: detection.rect,
        originalWidth: natW,
        originalHeight: natH,
        resizedWidth: natW,
        resizedHeight: natH,
      };
    }

    const baseName = file.name.replace(/\.[^/.]+$/, '');
    const suffix = shouldCrop ? '_autocut_scan.jpg' : '_resized_scan.jpg';
    const processed = await cropAndResizeSourceToFile(
      img,
      natW,
      natH,
      activeRect,
      `${baseName}${suffix}`,
      Boolean(options.autoResize)
    );

    if (!processed) {
      return {
        file,
        originalFile: file,
        wasAutoCut: false,
        wasResized: false,
        documentDetected: true,
        confidence: detection.confidence,
        cropRect: detection.rect,
        originalWidth: natW,
        originalHeight: natH,
      };
    }

    return {
      file: processed.file,
      originalFile: file,
      wasAutoCut: shouldCrop,
      wasResized: processed.wasResized || processed.outW !== natW || processed.outH !== natH,
      documentDetected: true,
      confidence: detection.confidence,
      cropRect: detection.rect,
      originalWidth: natW,
      originalHeight: natH,
      resizedWidth: processed.outW,
      resizedHeight: processed.outH,
    };
  } catch {
    return {
      file,
      originalFile: file,
      wasAutoCut: false,
      wasResized: false,
      documentDetected: false,
      confidence: 0,
      cropRect: null,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Validates that a live camera video frame contains a document, crops its detected bounds
 * when autoCutEnabled is true, and auto-resizes it to scan-ready dimensions.
 */
export async function captureAndAutoCutVideoFrame(
  video: HTMLVideoElement,
  autoCutEnabled: boolean
): Promise<AutoCutResult | null> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;

  const analysisCanvas = document.createElement('canvas');
  const maxSide = 220;
  const scale = Math.min(1, maxSide / Math.max(vw, vh));
  analysisCanvas.width = Math.max(24, Math.round(vw * scale));
  analysisCanvas.height = Math.max(24, Math.round(vh * scale));
  const actx = analysisCanvas.getContext('2d');
  if (!actx) return null;

  actx.drawImage(video, 0, 0, analysisCanvas.width, analysisCanvas.height);
  const detection = detectDocumentFromCanvas(analysisCanvas);

  const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '');
  const fullCapture = await cropAndResizeSourceToFile(
    video,
    vw,
    vh,
    FULL_FRAME_RECT,
    `Bill_Scan_${stamp}.jpg`,
    false
  );
  if (!fullCapture) return null;

  if (!detection.detected) {
    return {
      file: fullCapture.file,
      originalFile: fullCapture.file,
      wasAutoCut: false,
      wasResized: false,
      documentDetected: false,
      confidence: detection.confidence,
      cropRect: null,
      originalWidth: vw,
      originalHeight: vh,
    };
  }

  const shouldCrop = autoCutEnabled && detection.needsCrop;
  const targetRect = shouldCrop ? detection.rect : FULL_FRAME_RECT;
  const processed = await cropAndResizeSourceToFile(
    video,
    vw,
    vh,
    targetRect,
    shouldCrop ? `Bill_Scan_${stamp}_autocut.jpg` : `Bill_Scan_${stamp}_resized.jpg`,
    true
  );

  if (!processed) {
    return {
      file: fullCapture.file,
      originalFile: fullCapture.file,
      wasAutoCut: false,
      wasResized: false,
      documentDetected: true,
      confidence: detection.confidence,
      cropRect: detection.rect,
      originalWidth: vw,
      originalHeight: vh,
      resizedWidth: vw,
      resizedHeight: vh,
    };
  }

  return {
    file: processed.file,
    originalFile: fullCapture.file,
    wasAutoCut: shouldCrop,
    wasResized: processed.wasResized || processed.outW !== vw || processed.outH !== vh,
    documentDetected: true,
    confidence: detection.confidence,
    cropRect: detection.rect,
    originalWidth: vw,
    originalHeight: vh,
    resizedWidth: processed.outW,
    resizedHeight: processed.outH,
  };
}
