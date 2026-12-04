import type { PDFFont } from "pdf-lib";

/**
 * StandardFonts.Helvetica uses WinAnsiEncoding (Windows-1252).
 * Replace Indian Rupee symbols, curly quotes/dashes, and strip unsupported glyphs
 * so pdf-lib never throws WinAnsi encoding errors on OCR-extracted text.
 */
export function sanitizePdfText(input: string | null | undefined): string {
  if (!input) return "";
  return String(input)
    .replace(/\u20B9/g, "Rs. ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u00A0/g, " ")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatRupeesAscii(paise: bigint | number | null | undefined): string {
  const numPaise = typeof paise === "bigint" ? Number(paise) : Number(paise ?? 0);
  const safePaise = Number.isFinite(numPaise) ? numPaise : 0;
  const rupees = Math.round(safePaise / 100);
  return `Rs. ${rupees.toLocaleString("en-IN")}`;
}

export function wrapText(
  rawText: string,
  maxWidth: number,
  font: PDFFont,
  fontSize: number
): string[] {
  const clean = sanitizePdfText(rawText);
  if (!clean) return [""];

  const words = clean.split(" ");
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
      continue;
    }

    if (current) {
      lines.push(current);
      current = "";
    }

    // Break oversized single tokens cleanly so long filenames or URLs don't overflow margins
    if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
      let chunk = "";
      for (const ch of word) {
        const nextChunk = chunk + ch;
        if (font.widthOfTextAtSize(nextChunk, fontSize) > maxWidth && chunk) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk = nextChunk;
        }
      }
      current = chunk;
    } else {
      current = word;
    }
  }

  if (current) {
    lines.push(current);
  }
  return lines;
}
