import { OcrBbox, OcrLine, OcrResponse } from "./ocr.client";

export interface TableRow {
  page: number;
  columns: string[];
  rowText: string;
  minConfidence: number;
}

export interface ParsedBillItem {
  page: number;
  description: string;
  qty: number | null;
  ratePaise: number | null;
  amountPaise: number;
  minConfidence: number;
  rowText: string;
}

export interface ParsedDocumentFields {
  hospitalName: string | null;
  admissionDate: string | null;
  dischargeDate: string | null;
  stayDays: number | null;
  diagnosis: string | null;
  printedTotalPaise: number | null;
  computedItemsSumPaise: number;
  billTotalMismatch: boolean;
  billedRoomRatePerDayPaise: number | null;
  tableRows: TableRow[];
  lineItems: ParsedBillItem[];
}

/**
 * Integration Guide Section 5.3:
 * Group OCR lines on the same page whose vertical centers overlap within 55% of line height,
 * then sort left-to-right by x0 to reconstruct Item | Qty | Rate | Amount rows cleanly.
 */
export function groupLinesIntoTableRows(lines: OcrLine[], page = 1): TableRow[] {
  const withBox = lines
    .filter((l): l is OcrLine & { bbox: OcrBbox } => Boolean(l.bbox))
    .map((l) => ({
      ...l,
      yMid: (l.bbox.y0 + l.bbox.y1) / 2,
      height: Math.max(8, l.bbox.y1 - l.bbox.y0),
    }))
    .sort((a, b) => a.yMid - b.yMid || a.bbox.x0 - b.bbox.x0);

  const rows: Array<{ yMid: number; height: number; cells: typeof withBox }> = [];

  for (const item of withBox) {
    const lastRow = rows.at(-1);
    if (
      lastRow &&
      Math.abs(item.yMid - lastRow.yMid) <= Math.max(lastRow.height, item.height) * 0.55
    ) {
      lastRow.cells.push(item);
      lastRow.yMid = lastRow.cells.reduce((s, c) => s + c.yMid, 0) / lastRow.cells.length;
    } else {
      rows.push({ yMid: item.yMid, height: item.height, cells: [item] });
    }
  }

  return rows.map((row) => {
    row.cells.sort((a, b) => a.bbox.x0 - b.bbox.x0);
    return {
      page,
      columns: row.cells.map((c) => c.text.trim()),
      rowText: row.cells.map((c) => c.text.trim()).join(" | "),
      minConfidence: Math.min(...row.cells.map((c) => c.confidence ?? 1)),
    };
  });
}

export function parseRupeeToPaise(raw: string): number | null {
  const cleaned = raw.replace(/[,₹\s]/g, "").replace(/^(rs\.?|inr)/i, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return null;
  return Math.round(num * 100);
}

function normalizeDateToIso(raw: string): string | null {
  // Supports DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD
  const dmy = raw.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})\b/);
  if (dmy) {
    const [, dd, mm, yyyy] = dmy;
    const day = Number(dd);
    const month = Number(mm);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${yyyy}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  const ymd = raw.match(/\b(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})\b/);
  if (ymd) {
    const [, yyyy, mm, dd] = ymd;
    return `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
  }
  return null;
}

const SUMMARY_OR_HEADER_ROW = /^(total|grand\s*total|net\s*payable|sub\s*total|subtotal|amount\s*payable|balance|discount|gst|cgst|sgst|item|particulars|description)\b/i;

const INSURER_OR_TPA_LINE =
  /\b(star\s*health|hdfc\s*ergo|icici\s*lombard|niva\s*bupa|new\s*india\s*assurance|bajaj\s*allianz|care\s*health|tata\s*aig|oriental\s*insurance|national\s*insurance|united\s*india|medi\s*assist|vidal\s*health|paramount|raksha|fhpl|mdindia|health\s*india|tpa\b|insurer|insurance\s*co)/i;

const HOSPITAL_FACILITY_SUFFIX =
  /\b(hospital|hospitals|nursing\s*home|medical\s*cent(?:re|er)|medicity|heart\s*institute|cancer\s*institute|institute\s*of\s*medical|health\s*city|healthcare|multi[\s-]*speciali?ty|super[\s-]*speciali?ty|polyclinic|clinic|maternity\s*home|infirmary|sanatorium|diagnostics?|netralaya|nethralaya|aiims|pgimer|nimhans|jipmer|medanta|fortis|max\s*healthcare|narayana|manipal|kokilaben|lilavati|breach\s*candy|hinduja|ganga\s*ram|apollo|sahyadri|aster|kims)\b/i;

export function extractHospitalName(text: string): string | null {
  if (!text) return null;

  // 1. Explicit labeled lines on Claim Forms (Part B), discharge summaries, or bills
  const labeledPatterns = [
    /(?:name\s*of\s*(?:the\s*)?(?:hospital|nursing\s*home|provider|facility|centre|center)|hospital\s*name|treating\s*hospital|admitted\s*at|provider\s*name)\s*[:\-]\s*([^\n\r]{3,90})/i,
  ];
  for (const rx of labeledPatterns) {
    const match = text.match(rx);
    if (match) {
      const candidate = match[1].replace(/\s{2,}/g, " ").replace(/[|,;:\-]+$/, "").trim();
      if (candidate.length >= 3 && !INSURER_OR_TPA_LINE.test(candidate)) {
        return candidate;
      }
    }
  }

  // 2. Facility letterhead / standalone lines containing Indian hospital/clinic/institute keywords
  const lines = text.split(/\r?\n/);
  for (const rawLine of lines.slice(0, 25)) {
    const line = rawLine.replace(/\s{2,}/g, " ").trim();
    if (line.length < 4 || line.length > 90) continue;
    if (INSURER_OR_TPA_LINE.test(line)) continue;
    if (/^(patient|insured|policy|claim|uhid|date|bill\s*no|invoice|total|diagnosis|address|phone|email|gst)/i.test(line)) {
      continue;
    }
    if (HOSPITAL_FACILITY_SUFFIX.test(line)) {
      return line.replace(/[|,;:\-]+$/, "").trim();
    }
  }

  return null;
}

export function parseDocumentFields(ocr: OcrResponse): ParsedDocumentFields {
  const tableRows: TableRow[] = [];

  if (Array.isArray(ocr.pages) && ocr.pages.length > 0) {
    for (const p of ocr.pages) {
      tableRows.push(...groupLinesIntoTableRows(p.lines, p.page));
    }
  } else {
    tableRows.push(...groupLinesIntoTableRows(ocr.lines, 1));
  }

  // Fallback for text-only lines without bbox
  if (tableRows.length === 0 && ocr.text) {
    for (const line of ocr.text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) {
        tableRows.push({
          page: 1,
          columns: [trimmed],
          rowText: trimmed,
          minConfidence: ocr.confidence ?? 1,
        });
      }
    }
  }

  const lineItems: ParsedBillItem[] = [];
  let printedTotalPaise: number | null = null;
  let billedRoomRatePerDayPaise: number | null = null;

  for (const row of tableRows) {
    const rowLower = row.rowText.toLowerCase();

    // Detect grand/total row
    if (/(grand\s*total|total\s*amount|net\s*amount|net\s*payable|bill\s*total)/i.test(rowLower)) {
      const moneyMatches = row.rowText.match(/(?:rs\.?|inr|₹)?\s*[\d,]+(?:\.\d{1,2})?/gi);
      if (moneyMatches && moneyMatches.length > 0) {
        const lastMoney = parseRupeeToPaise(moneyMatches[moneyMatches.length - 1]);
        if (lastMoney !== null && lastMoney > 0) {
          printedTotalPaise = lastMoney;
        }
      }
      continue;
    }

    if (SUMMARY_OR_HEADER_ROW.test(row.columns[0] ?? "")) {
      continue;
    }

    // Parse multi-column or single-line "Description ... Amount"
    let amountPaise: number | null = null;
    let qty: number | null = null;
    let ratePaise: number | null = null;
    let description = "";

    if (row.columns.length >= 2) {
      const lastCol = row.columns[row.columns.length - 1];
      amountPaise = parseRupeeToPaise(lastCol);
      if (amountPaise !== null) {
        description = row.columns[0];
        if (row.columns.length >= 4) {
          const maybeQty = Number(row.columns[1]);
          if (Number.isFinite(maybeQty) && maybeQty > 0) qty = maybeQty;
          ratePaise = parseRupeeToPaise(row.columns[2]);
        }
      }
    }

    if (amountPaise === null) {
      // Single-column match: "Room charges: INR 12000" or "Syringe 500.00"
      const m = row.rowText.match(/^(.+?)\s*(?::|-|\s)\s*(?:rs\.?|inr|₹)?\s*([\d,]+(?:\.\d{1,2})?)$/i);
      if (m) {
        const candidateAmt = parseRupeeToPaise(m[2]);
        if (candidateAmt !== null && candidateAmt > 0) {
          description = m[1].trim();
          amountPaise = candidateAmt;
        }
      }
    }

    if (amountPaise !== null && amountPaise > 0 && description.length >= 2) {
      lineItems.push({
        page: row.page,
        description,
        qty,
        ratePaise,
        amountPaise,
        minConfidence: row.minConfidence,
        rowText: row.rowText,
      });

      if (/room\s*(rent|charge)/i.test(description)) {
        if (ratePaise && ratePaise > 0) {
          billedRoomRatePerDayPaise = ratePaise;
        } else if (qty && qty > 0) {
          billedRoomRatePerDayPaise = Math.round(amountPaise / qty);
        }
      }
    }
  }

  const computedItemsSumPaise = lineItems.reduce((acc, item) => acc + item.amountPaise, 0);

  // Extract metadata from full text
  const text = ocr.text || "";
  const hospitalName = extractHospitalName(text);

  const admMatch = text.match(/(?:date\s*of\s*admission|admission\s*date|doa)\s*[:\-]?\s*([0-9\/\-]{8,10})/i);
  const disMatch = text.match(/(?:date\s*of\s*discharge|discharge\s*date|dod)\s*[:\-]?\s*([0-9\/\-]{8,10})/i);
  const admissionDate = admMatch ? normalizeDateToIso(admMatch[1]) : null;
  const dischargeDate = disMatch ? normalizeDateToIso(disMatch[1]) : null;

  let stayDays: number | null = null;
  if (admissionDate && dischargeDate) {
    const diffMs = new Date(dischargeDate).getTime() - new Date(admissionDate).getTime();
    if (diffMs >= 0) {
      stayDays = Math.max(1, Math.round(diffMs / (1000 * 60 * 60 * 24)));
    }
  }

  if (billedRoomRatePerDayPaise === null && stayDays && stayDays > 0) {
    const roomItem = lineItems.find((i) => /room\s*(rent|charge)/i.test(i.description));
    if (roomItem) {
      billedRoomRatePerDayPaise = Math.round(roomItem.amountPaise / stayDays);
    }
  }

  const diagMatch = text.match(/(?:diagnosis|final\s*diagnosis|provisional\s*diagnosis)\s*[:\-]\s*([^\n\r]{3,120})/i);
  const diagnosis = diagMatch ? diagMatch[1].trim() : null;

  const billTotalMismatch =
    printedTotalPaise !== null &&
    lineItems.length > 0 &&
    Math.abs(printedTotalPaise - computedItemsSumPaise) > 100; // > ₹1 delta (100 paise)

  return {
    hospitalName,
    admissionDate,
    dischargeDate,
    stayDays,
    diagnosis,
    printedTotalPaise,
    computedItemsSumPaise,
    billTotalMismatch,
    billedRoomRatePerDayPaise,
    tableRows,
    lineItems,
  };
}
