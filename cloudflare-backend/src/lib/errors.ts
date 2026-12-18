export class HttpError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function serializeJson<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, val) => (typeof val === "bigint" ? Number(val) : val))
  ) as T;
}

export function logStructured(level: "info" | "warn" | "error", msg: string, data?: Record<string, unknown>) {
  const entry = JSON.stringify({
    level,
    time: new Date().toISOString(),
    msg,
    ...(data ?? {}),
  });
  if (level === "error") console.error(entry);
  else if (level === "warn") console.warn(entry);
  else console.log(entry);
}
