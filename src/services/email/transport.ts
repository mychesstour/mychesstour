import { countMetric } from "@/services/sentry/metrics";

const CLOUDFLARE_API_URL = "https://api.cloudflare.com/client/v4";
const SENDER_NAME = "MY Chess Tour";
const SEND_TIMEOUT_MS = 10000;

export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
}

export interface DeliveryResult {
  error: { message: string } | null;
}

interface CloudflareApiError {
  code?: unknown;
  message?: unknown;
}

interface CloudflareSendBody {
  success?: unknown;
  errors?: unknown;
  result?: {
    permanent_bounces?: unknown;
    suppressed_recipients?: unknown;
  } | null;
}

type DeliveryOutcome =
  | "sent"
  | "not_configured"
  | "request_failed"
  | "refused"
  | "bounced"
  | "suppressed";

interface Attempt {
  outcome: DeliveryOutcome;
  result: DeliveryResult;
}

function failure(outcome: DeliveryOutcome, message: string): Attempt {
  return { outcome, result: { error: { message } } };
}

function describeApiErrors(errors: unknown): string | null {
  if (!Array.isArray(errors) || errors.length === 0) return null;
  return errors
    .map((e: CloudflareApiError) =>
      typeof e?.code === "number" || typeof e?.code === "string"
        ? `${String(e.message)} (${e.code})`
        : String(e?.message),
    )
    .join("; ");
}

function listed(addresses: unknown, recipient: string): boolean {
  if (!Array.isArray(addresses)) return false;
  const wanted = recipient.trim().toLowerCase();
  return addresses.some(
    (a) => typeof a === "string" && a.trim().toLowerCase() === wanted,
  );
}

export async function deliverEmail(
  message: OutgoingEmail,
): Promise<DeliveryResult> {
  const { outcome, result } = await send(message);
  countMetric("email.delivery", { outcome });
  return result;
}

async function send(message: OutgoingEmail): Promise<Attempt> {
  const accountId = process.env.CLOUDFLARE_EMAIL_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_EMAIL_API_TOKEN;
  const fromAddress = process.env.EMAIL_FROM_ADDRESS;
  if (!accountId || !token || !fromAddress) {
    return failure(
      "not_configured",
      "Email sending isn't configured: set CLOUDFLARE_EMAIL_ACCOUNT_ID, CLOUDFLARE_EMAIL_API_TOKEN and EMAIL_FROM_ADDRESS",
    );
  }

  let response: Response;
  try {
    response = await fetch(
      `${CLOUDFLARE_API_URL}/accounts/${encodeURIComponent(accountId)}/email/sending/send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: { address: fromAddress, name: SENDER_NAME },
          to: message.to,
          subject: message.subject,
          html: message.html,
        }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      },
    );
  } catch (error) {
    return failure(
      "request_failed",
      `Cloudflare Email Service request failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const body = (await response
    .json()
    .catch(() => null)) as CloudflareSendBody | null;

  if (!response.ok || body?.success !== true) {
    return failure(
      "refused",
      `Cloudflare Email Service refused the email (HTTP ${response.status}): ${
        describeApiErrors(body?.errors) ?? "no error details"
      }`,
    );
  }

  if (listed(body.result?.permanent_bounces, message.to)) {
    return failure(
      "bounced",
      "The recipient's mail server permanently rejected the email",
    );
  }
  if (listed(body.result?.suppressed_recipients, message.to)) {
    return failure(
      "suppressed",
      "The recipient is on the suppression list, so nothing was sent",
    );
  }

  return { outcome: "sent", result: { error: null } };
}
