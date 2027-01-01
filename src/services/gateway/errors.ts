import { ChipSendError } from "@/services/chip/send";

export type GatewayErrorKind =
  | "insufficient_balance"
  | "refused"
  | "not_sent"
  | "unclear";

export class GatewayError extends Error {
  readonly kind: GatewayErrorKind;
  readonly status: number;
  readonly body: string;

  constructor(kind: GatewayErrorKind, status: number, body: string) {
    super(`Payment gateway error ${status}: ${body}`);
    this.name = "GatewayError";
    this.kind = kind;
    this.status = status;
    this.body = body;
  }
}

function kindOf(err: ChipSendError): GatewayErrorKind {
  if (err.insufficientBalance) return "insufficient_balance";
  if ([401, 403, 429].includes(err.status)) return "not_sent";
  return err.status === 408 || err.status >= 500 ? "unclear" : "refused";
}

export async function withGatewayErrors<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (err) {
    if (err instanceof ChipSendError) {
      throw new GatewayError(kindOf(err), err.status, err.body);
    }
    throw err;
  }
}
