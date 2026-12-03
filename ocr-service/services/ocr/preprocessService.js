import sharp from "sharp";
import fs from "node:fs/promises";
import path from "node:path";

function parsePadding(value, fallback = 16) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : fallback;
}

function buildPreprocessPipeline(inputPath, options = {}) {
  const limitInputPixels = options.limitInputPixels ?? Number(process.env.OCR_MAX_INPUT_PIXELS ?? 40_000_000);
  const width = options.width ?? Number(process.env.OCR_PREPROCESS_WIDTH ?? 1800);
  const padding = parsePadding(options.padding ?? process.env.OCR_PREPROCESS_PADDING, 16);
  const variant = options.variant ?? "default";
  const color = Boolean(options.color);

  let pipeline = sharp(inputPath, { limitInputPixels })
    .rotate()
    .resize({
      width,
      withoutEnlargement: true,
    });

  if (!color) {
    pipeline = pipeline.grayscale();
    if (variant === "clahe") {
      pipeline = pipeline.clahe({ width: 64, height: 64, maxSlope: 3 }).normalize();
    } else {
      pipeline = pipeline.normalize();
    }
  }

  if (padding > 0) {
    pipeline = pipeline.extend({
      top: padding,
      bottom: padding,
      left: padding,
      right: padding,
      background: "#ffffff",
    });
  }

  return pipeline.png();
}

/**
 * Preprocess a document image for OCR: pixel-limit check, EXIF auto-rotation,
 * grayscale, resize, contrast normalization (or CLAHE retry), and white border padding.
 */
export async function preprocessImage(inputPath, outputPath, options = {}) {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await buildPreprocessPipeline(inputPath, options).toFile(outputPath);
  return outputPath;
}

/**
 * Preprocess an image into an in-memory PNG Buffer (e.g. RGB coordinate-matched buffer for
 * signature detection without writing extra files to disk).
 */
export async function preprocessImageToBuffer(inputPath, options = {}) {
  return buildPreprocessPipeline(inputPath, options).toBuffer();
}

/**
 * Crop a single line bounding box from a preprocessed image and add white padding
 * (SimpleHTR-style dynamic padded strip) for focused handwriting/degraded-line fallback.
 */
export async function cropLineRegion(imagePath, bbox, outputPath, options = {}) {
  if (!bbox) throw new Error("Line bounding box is required for cropping.");
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  const margin = parsePadding(options.margin, 4);
  const padding = parsePadding(options.padding, 16);
  const meta = await sharp(imagePath).metadata();
  const imgWidth = meta.width ?? 0;
  const imgHeight = meta.height ?? 0;
  if (!imgWidth || !imgHeight) {
    throw new Error("Unable to read image dimensions for line crop.");
  }

  const left = Math.max(0, Math.floor(Math.min(bbox.x0, bbox.x1)) - margin);
  const top = Math.max(0, Math.floor(Math.min(bbox.y0, bbox.y1)) - margin);
  const right = Math.min(imgWidth, Math.ceil(Math.max(bbox.x0, bbox.x1)) + margin);
  const bottom = Math.min(imgHeight, Math.ceil(Math.max(bbox.y0, bbox.y1)) + margin);
  const width = right - left;
  const height = bottom - top;
  if (width < 2 || height < 2) {
    throw new Error("Line bounding box is too small to crop.");
  }

  let pipeline = sharp(imagePath).extract({ left, top, width, height });
  if (padding > 0) {
    pipeline = pipeline.extend({
      top: padding,
      bottom: padding,
      left: padding,
      right: padding,
      background: "#ffffff",
    });
  }
  await pipeline.png().toFile(outputPath);
  return outputPath;
}
