import crypto from "node:crypto";
import type { ChipSendList } from "./interfaces/send-common";
import type { ChipSendAccount } from "./interfaces/send-account";
import type {
  ChipSendLimit,
  ChipSendLimitRequest,
  ChipSendResendApprovalResponse,
} from "./interfaces/send-limit";
import type {
  ChipBankAccount,
  ChipBankAccountRequest,
} from "./interfaces/send-bank-account";
import type {
  ChipSendInstruction,
  ChipSendInstructionRequest,
} from "./interfaces/send-instruction";

function chipSendBaseUrl(): string {
  const url = process.env.CHIP_SEND_API_URL;
  if (!url) {
    throw new Error("CHIP_SEND_API_URL must be configured");
  }
  return url.replace(/\/+$/, "");
}

function chipSendDestination(url: string): {
  url: string;
  headers: Record<string, string>;
} {
  const proxyUrl = process.env.CHIP_SEND_PROXY_URL;
  if (!proxyUrl) return { url, headers: {} };
  const token = process.env.CHIP_SEND_PROXY_TOKEN;
  if (!token) {
    throw new Error(
      "CHIP_SEND_PROXY_TOKEN must be configured when CHIP_SEND_PROXY_URL is set",
    );
  }
  const { pathname, search } = new URL(url);
  return {
    url: `${new URL(proxyUrl).origin}${pathname}${search}`,
    headers: { "X-Proxy-Token": token },
  };
}

function chipSendCredentials(): { apiKey: string; apiSecret: string } {
  const apiKey = process.env.CHIP_SEND_API_KEY;
  const apiSecret = process.env.CHIP_SEND_API_SECRET;
  if (!apiKey || !apiSecret) {
    throw new Error(
      "CHIP_SEND_API_KEY and CHIP_SEND_API_SECRET must be configured",
    );
  }
  return { apiKey, apiSecret };
}

export interface ChipSendSignedRequest {
  method: string;
  pathAndQuery: string;
  body: string;
  epoch: string;
  nonce: string;
}

export function chipSendChecksum(
  request: ChipSendSignedRequest,
  apiKey: string,
  apiSecret: string,
): string {
  const bodyHash = crypto
    .createHash("sha256")
    .update(request.body)
    .digest("hex");
  const signingString = [
    "v2",
    request.method.toUpperCase(),
    request.pathAndQuery,
    bodyHash,
    request.epoch,
    request.nonce,
    apiKey,
  ].join("\n");
  return crypto
    .createHmac("sha512", apiSecret)
    .update(signingString)
    .digest("hex");
}

export function chipSendNonce(): string {
  return crypto.randomBytes(16).toString("hex");
}

export function chipSendHeaders(
  method: string,
  url: string,
  body: string,
): Record<string, string> {
  const { apiKey, apiSecret } = chipSendCredentials();
  const epoch = Math.floor(Date.now() / 1000).toString();
  const nonce = chipSendNonce();
  const { pathname, search } = new URL(url);
  return {
    Authorization: `Bearer ${apiKey}`,
    epoch,
    nonce,
    "checksum-version": "2",
    checksum: chipSendChecksum(
      { method, pathAndQuery: `${pathname}${search}`, body, epoch, nonce },
      apiKey,
      apiSecret,
    ),
    "Content-Type": "application/json",
  };
}

export class ChipSendError extends Error {
  readonly status: number;
  readonly body: string;
  readonly insufficientBalance: boolean;

  constructor(status: number, body: string, insufficientBalance = false) {
    super(
      insufficientBalance
        ? `CHIP Send insufficient balance (${status}): ${body}`
        : `CHIP Send API error ${status}: ${body}`,
    );
    this.name = "ChipSendError";
    this.status = status;
    this.body = body;
    this.insufficientBalance = insufficientBalance;
  }
}

function isInsufficientBalance(status: number, body: string): boolean {
  if (status === 400) return /balance not enough/i.test(body);
  return status === 403 && /balance/i.test(body);
}

async function chipSendRequest<T>(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<T> {
  const url = `${chipSendBaseUrl()}${path}`;
  const payload = body === undefined ? "" : JSON.stringify(body);
  const destination = chipSendDestination(url);
  const res = await fetch(destination.url, {
    method,
    headers: {
      ...chipSendHeaders(method, url, payload),
      ...destination.headers,
    },
    body: payload === "" ? undefined : payload,
    cache: "no-store",
  });

  if (!res.ok) {
    const text = await res.text();
    throw new ChipSendError(
      res.status,
      text,
      isInsufficientBalance(res.status, text),
    );
  }

  return res.json() as Promise<T>;
}

function assertCents(amountCents: number): void {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new RangeError(
      `CHIP Send amount must be a positive integer number of cents, got ${amountCents}`,
    );
  }
}

export function toChipSendLimitAmount(amountCents: number): number {
  assertCents(amountCents);
  return amountCents / 100;
}

export function toChipSendInstructionAmount(amountCents: number): string {
  assertCents(amountCents);
  const ringgit = Math.floor(amountCents / 100);
  const sen = (amountCents % 100).toString().padStart(2, "0");
  return `${ringgit}.${sen}`;
}

export function chipSendFeeToCents(fee: unknown): number | null {
  const text = typeof fee === "number" ? String(fee) : fee;
  if (typeof text !== "string") return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

export function chipSendAmountToCents(amount: unknown): number | null {
  const cents = chipSendFeeToCents(amount);
  return cents !== null && cents > 0 ? cents : null;
}

export async function getChipSendAccounts(): Promise<
  ChipSendList<ChipSendAccount>
> {
  return chipSendRequest("GET", "/send/accounts");
}

export async function increaseChipSendLimit(
  amountCents: number,
): Promise<ChipSendLimit> {
  const body: ChipSendLimitRequest = {
    amount: toChipSendLimitAmount(amountCents),
  };
  return chipSendRequest("POST", "/send/send_limits", body);
}

export async function listChipSendLimits(
  page: number,
): Promise<ChipSendList<ChipSendLimit>> {
  return chipSendRequest("GET", `/send/send_limits?page=${page}`);
}

export async function getChipSendLimit(id: number): Promise<ChipSendLimit> {
  return chipSendRequest(
    "GET",
    `/send/send_limits/${encodeURIComponent(String(id))}`,
  );
}

export async function resendChipSendLimitApproval(
  id: number,
): Promise<ChipSendResendApprovalResponse> {
  return chipSendRequest(
    "POST",
    `/send/send_limits/${encodeURIComponent(String(id))}/resend_approval_requests`,
  );
}

export async function registerChipBankAccount(
  request: ChipBankAccountRequest,
): Promise<ChipBankAccount> {
  return chipSendRequest("POST", "/send/bank_accounts", request);
}

export async function getChipBankAccount(id: number): Promise<ChipBankAccount> {
  return chipSendRequest(
    "GET",
    `/send/bank_accounts/${encodeURIComponent(String(id))}`,
  );
}

const DESCRIPTION_DISALLOWED = /[^A-Za-z0-9 ._\-/@()]+/g;
const DESCRIPTION_MAX_LENGTH = 140;

export function toChipSendDescription(text: string, fallback = "Payout"): string {
  const cleaned = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['\u2018\u2019]/g, "")
    .replace(DESCRIPTION_DISALLOWED, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, DESCRIPTION_MAX_LENGTH)
    .trim();
  return cleaned || fallback;
}

export interface CreateChipSendInstructionInput
  extends Omit<ChipSendInstructionRequest, "amount"> {
  amountCents: number;
}

export async function createChipSendInstruction(
  input: CreateChipSendInstructionInput,
): Promise<ChipSendInstruction> {
  const { amountCents, ...rest } = input;
  const body: ChipSendInstructionRequest = {
    ...rest,
    amount: toChipSendInstructionAmount(amountCents),
  };
  return chipSendRequest("POST", "/send/send_instructions", body);
}

export async function getChipSendInstruction(
  id: number,
): Promise<ChipSendInstruction> {
  return chipSendRequest(
    "GET",
    `/send/send_instructions/${encodeURIComponent(String(id))}`,
  );
}

export type ChipSendOutcome = "completed" | "failed" | "pending";

const SEND_FAILED = new Set(["rejected", "deleted"]);

export function chipSendOutcome(state?: string): ChipSendOutcome {
  const s = (state ?? "").toLowerCase();
  if (s === "completed") return "completed";
  if (SEND_FAILED.has(s)) return "failed";
  return "pending";
}

export function chipSendFailureReason(state?: string): string {
  return `send_instruction_${(state ?? "failed").toLowerCase()}`;
}

export type ChipBankAccountOutcome = "verified" | "rejected" | "pending";

export function chipBankAccountOutcome(
  status?: string,
): ChipBankAccountOutcome {
  const s = (status ?? "").toLowerCase();
  if (s === "verified") return "verified";
  if (s === "rejected") return "rejected";
  return "pending";
}
