import { GatewayError } from "@/services/gateway/errors";

export function redactDigits(text: string): string {
  return text.replace(/\d{6,}/g, "[redacted]");
}

export function describeSendError(err: unknown): string {
  if (err instanceof GatewayError) {
    return `Gateway error ${err.status}: ${redactDigits(err.body)}`;
  }
  return err instanceof Error ? redactDigits(err.message) : String(err);
}

export function describeDbError(error: { code?: string; message: string }): string {
  return error.code ? `${error.code}: ${error.message}` : error.message;
}
