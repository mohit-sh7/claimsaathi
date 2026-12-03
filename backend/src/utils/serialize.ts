/**
 * Recursively converts BigInt fields to numbers (when safe) or strings,
 * and Prisma Decimal objects to numbers for clean JSON responses.
 */
export function serializeJson<T>(data: T): unknown {
  if (data === null || data === undefined) return data;
  if (typeof data === "bigint") {
    return Number.isSafeInteger(Number(data)) ? Number(data) : data.toString();
  }
  if (data instanceof Date) {
    return data.toISOString();
  }
  if (
    typeof data === "object" &&
    "toNumber" in (data as Record<string, unknown>) &&
    typeof (data as unknown as { toNumber: unknown }).toNumber === "function"
  ) {
    return (data as unknown as { toNumber: () => number }).toNumber();
  }
  if (Array.isArray(data)) {
    return data.map((item) => serializeJson(item));
  }
  if (typeof data === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
      out[k] = serializeJson(v);
    }
    return out;
  }
  return data;
}
