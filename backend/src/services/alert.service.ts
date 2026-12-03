import { prisma } from "../db/prisma";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { maskPii } from "./piiMasker.service";

export interface CreateAlertInput {
  userId: string;
  claimId: string;
  claimDocumentId?: string | null;
  documentVersion?: number;
  alertKey: string;
  severity?: "INFO" | "WARNING" | "ACTION_REQUIRED";
  title: string;
  message: string;
  userPhone?: string | null;
}

/**
 * W8: Alert deduplication — send at most once per (claimDocumentId, documentVersion, alertKey).
 * Always stores an IN_APP alert and optionally dispatches Webhook / Twilio / MSG91.
 */
export async function dispatchSmsText(
  phone: string,
  message: string,
  templateVars: Record<string, string> = {},
  fetchImpl: typeof fetch = fetch
): Promise<{ sent: boolean; provider?: "twilio" | "msg91"; error?: string }> {
  if (!phone) return { sent: false };

  if (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM_NUMBER) {
    const auth = Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString("base64");
    const body = new URLSearchParams({
      To: phone,
      From: env.TWILIO_FROM_NUMBER.trim(),
      Body: message,
    });
    try {
      const res = await fetchImpl(
        `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID.trim()}/Messages.json`,
        {
          method: "POST",
          headers: {
            Authorization: `Basic ${auth}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: body.toString(),
          signal: AbortSignal.timeout(8000),
        }
      );
      if (res.ok) return { sent: true, provider: "twilio" };
      const errBody = await res.json().catch(() => null) as { message?: string; code?: number } | null;
      const errMsg = errBody?.message
        ? `Twilio error${errBody.code ? ` ${errBody.code}` : ""}: ${errBody.message}`
        : `Twilio HTTP ${res.status}`;
      logger.warn({ status: res.status, code: errBody?.code, err: errMsg }, "twilio_sms_failed");
      return { sent: false, provider: "twilio", error: errMsg };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.warn({ err: errMsg }, "twilio_sms_failed");
      return { sent: false, provider: "twilio", error: errMsg };
    }
  }

  if (env.MSG91_AUTH_KEY && env.MSG91_TEMPLATE_ID) {
    const normalizedMobile = phone.replace(/[^\d]/g, "");
    const recipient = normalizedMobile.length === 10 ? `91${normalizedMobile}` : normalizedMobile;
    try {
      const res = await fetchImpl("https://control.msg91.com/api/v5/flow/", {
        method: "POST",
        headers: {
          authkey: env.MSG91_AUTH_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          template_id: env.MSG91_TEMPLATE_ID,
          short_url: "0",
          recipients: [{ mobiles: recipient, message, ...templateVars }],
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) return { sent: true, provider: "msg91" };
      const errMsg = `MSG91 HTTP ${res.status}`;
      logger.warn({ status: res.status }, "msg91_sms_failed");
      return { sent: false, provider: "msg91", error: errMsg };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.warn({ err: errMsg }, "msg91_sms_failed");
      return { sent: false, provider: "msg91", error: errMsg };
    }
  }

  return { sent: false };
}

export async function createDeduplicatedAlert(input: CreateAlertInput): Promise<{ created: boolean }> {
  const version = input.documentVersion ?? 1;

  try {
    if (input.claimDocumentId) {
      const existing = await prisma.alert.findUnique({
        where: {
          claimDocumentId_documentVersion_alertKey: {
            claimDocumentId: input.claimDocumentId,
            documentVersion: version,
            alertKey: input.alertKey,
          },
        },
      });
      if (existing) {
        return { created: false };
      }
    }

    const safeTitle = maskPii(input.title).maskedText;
    const safeMessage = maskPii(input.message).maskedText;

    await prisma.alert.create({
      data: {
        userId: input.userId,
        claimId: input.claimId,
        claimDocumentId: input.claimDocumentId ?? null,
        documentVersion: version,
        alertKey: input.alertKey,
        channel: "IN_APP",
        severity: input.severity ?? "ACTION_REQUIRED",
        title: safeTitle,
        message: safeMessage,
      },
    });
  } catch (err: unknown) {
    // Handle race-condition unique constraint cleanly
    if (typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "P2002") {
      return { created: false };
    }
    throw err;
  }

  // Optional external alert dispatch (non-blocking best-effort)
  if (env.ALERT_WEBHOOK_URL) {
    fetch(env.ALERT_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        claim_id: input.claimId,
        doc_id: input.claimDocumentId,
        alert_key: input.alertKey,
        severity: input.severity ?? "ACTION_REQUIRED",
        title: input.title,
        message: input.message,
      }),
      signal: AbortSignal.timeout(5000),
    }).catch((err) => {
      logger.warn({ claim_id: input.claimId, err: String(err) }, "alert_webhook_failed");
    });
  }

  if (input.userPhone) {
    await dispatchSmsText(
      input.userPhone,
      `ClaimSaathi Alert: ${input.title} - ${input.message}`,
      { title: input.title, claimId: input.claimId }
    );
  }

  return { created: true };
}
