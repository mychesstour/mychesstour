import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChipSendError,
  chipBankAccountOutcome,
  chipSendAmountToCents,
  chipSendChecksum,
  chipSendFeeToCents,
  chipSendHeaders,
  chipSendNonce,
  chipSendOutcome,
  createChipSendInstruction,
  getChipSendAccounts,
  getChipSendInstruction,
  getChipSendLimit,
  increaseChipSendLimit,
  listChipSendLimits,
  getChipBankAccount,
  registerChipBankAccount,
  resendChipSendLimitApproval,
  toChipSendDescription,
  toChipSendInstructionAmount,
  toChipSendLimitAmount,
} from "../send";

const API_KEY = "mct-test-key-0001";
const API_SECRET = "mct-test-secret-0001";
const STAGING_URL = "https://staging-api.chip-in.asia/api";

const EMPTY_BODY_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function independentChecksum(lines: string[], secret = API_SECRET): string {
  return crypto
    .createHmac("sha512", secret)
    .update(lines.join("\n"))
    .digest("hex");
}

describe("chipSendChecksum", () => {
  it("reproduces the vendor's version 2 worked example", () => {
    expect(
      chipSendChecksum(
        {
          method: "POST",
          pathAndQuery: "/api/send/send_instructions",
          body: '{"amount":10,"reference":"INV-001"}',
          epoch: "1796223638",
          nonce: "abcdefghijklmnop1234",
        },
        "e0645c9e-fcf2-4f29-a327-202f7ed3d969",
        "a118729e-4243-4145-83b3-0b8cb213fe8e",
      ),
    ).toBe(
      "1f0a633e903160a1c50b277a7f6cdcabcda0286dfbe2be19c71fc0b1a108cb3cc7d286f89d043c34d270763b5e75c52370d2b1c26e438f73358eeb94d8dc07f3",
    );
  });

  it("signs an empty body as the SHA-256 of no bytes", () => {
    expect(
      chipSendChecksum(
        {
          method: "GET",
          pathAndQuery: "/api/send/accounts",
          body: "",
          epoch: "1700000000",
          nonce: "abcdefghijklmnop1234",
        },
        API_KEY,
        API_SECRET,
      ),
    ).toBe(
      independentChecksum([
        "v2",
        "GET",
        "/api/send/accounts",
        EMPTY_BODY_SHA256,
        "1700000000",
        "abcdefghijklmnop1234",
        API_KEY,
      ]),
    );
  });

  it("upper-cases the method", () => {
    const request = {
      pathAndQuery: "/api/send/accounts",
      body: "",
      epoch: "1700000000",
      nonce: "abcdefghijklmnop1234",
    };
    expect(
      chipSendChecksum({ ...request, method: "get" }, API_KEY, API_SECRET),
    ).toBe(chipSendChecksum({ ...request, method: "GET" }, API_KEY, API_SECRET));
  });

  it("changes when any signed field changes", () => {
    const request = {
      method: "POST",
      pathAndQuery: "/api/send/send_limits",
      body: '{"amount":500}',
      epoch: "1700000000",
      nonce: "abcdefghijklmnop1234",
    };
    const base = chipSendChecksum(request, API_KEY, API_SECRET);
    for (const changed of [
      { ...request, method: "GET" },
      { ...request, pathAndQuery: "/api/send/send_limits?limit=10" },
      { ...request, body: '{"amount": 500}' },
      { ...request, epoch: "1700000001" },
      { ...request, nonce: "abcdefghijklmnop1235" },
    ]) {
      expect(chipSendChecksum(changed, API_KEY, API_SECRET)).not.toBe(base);
    }
    expect(chipSendChecksum(request, `${API_KEY}x`, API_SECRET)).not.toBe(base);
    expect(chipSendChecksum(request, API_KEY, `${API_SECRET}x`)).not.toBe(base);
  });

  it("is lowercase hex SHA-512", () => {
    expect(
      chipSendChecksum(
        {
          method: "GET",
          pathAndQuery: "/api/send/accounts",
          body: "",
          epoch: "1700000000",
          nonce: "abcdefghijklmnop1234",
        },
        API_KEY,
        API_SECRET,
      ),
    ).toMatch(/^[0-9a-f]{128}$/);
  });
});

describe("chipSendNonce", () => {
  it("is 16 to 64 characters from the allowed set", () => {
    expect(chipSendNonce()).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  });

  it("is new on every call", () => {
    const nonces = new Set(Array.from({ length: 50 }, () => chipSendNonce()));
    expect(nonces.size).toBe(50);
  });
});

describe("chipSendHeaders", () => {
  const URL_WITH_QUERY = `${STAGING_URL}/send/send_instructions?limit=10`;

  beforeEach(() => {
    vi.stubEnv("CHIP_SEND_API_KEY", API_KEY);
    vi.stubEnv("CHIP_SEND_API_SECRET", API_SECRET);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("sends the version 2 auth headers over the current epoch", () => {
    vi.setSystemTime(new Date(1_700_000_000_500));
    const h = chipSendHeaders("GET", URL_WITH_QUERY, "");
    expect(h.Authorization).toBe(`Bearer ${API_KEY}`);
    expect(h.epoch).toBe("1700000000");
    expect(h["checksum-version"]).toBe("2");
    expect(h.nonce).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(h["Content-Type"]).toBe("application/json");
  });

  it("signs the path and query after the host, including /api", () => {
    vi.setSystemTime(new Date(1_700_000_000_000));
    const body = '{"amount":"1.00"}';
    const h = chipSendHeaders("POST", URL_WITH_QUERY, body);
    expect(h.checksum).toBe(
      chipSendChecksum(
        {
          method: "POST",
          pathAndQuery: "/api/send/send_instructions?limit=10",
          body,
          epoch: h.epoch,
          nonce: h.nonce,
        },
        API_KEY,
        API_SECRET,
      ),
    );
  });

  it("uses a fresh nonce and checksum on every call, even in the same second", () => {
    vi.setSystemTime(new Date(1_700_000_000_000));
    const first = chipSendHeaders("GET", URL_WITH_QUERY, "");
    const second = chipSendHeaders("GET", URL_WITH_QUERY, "");
    expect(second.epoch).toBe(first.epoch);
    expect(second.nonce).not.toBe(first.nonce);
    expect(second.checksum).not.toBe(first.checksum);
  });

  it("never puts the secret in a header", () => {
    const h = chipSendHeaders("GET", URL_WITH_QUERY, "");
    for (const value of Object.values(h)) {
      expect(value).not.toContain(API_SECRET);
    }
  });

  it("throws without credentials", () => {
    vi.stubEnv("CHIP_SEND_API_SECRET", "");
    expect(() => chipSendHeaders("GET", URL_WITH_QUERY, "")).toThrow(
      /CHIP_SEND_API_SECRET/,
    );
  });
});

describe("amount conversion", () => {
  it("send limit amount is a JSON number", () => {
    expect(toChipSendLimitAmount(12345)).toBe(123.45);
    expect(typeof toChipSendLimitAmount(100)).toBe("number");
  });

  it("send instruction amount is a 2dp string", () => {
    expect(toChipSendInstructionAmount(12345)).toBe("123.45");
    expect(toChipSendInstructionAmount(100)).toBe("1.00");
    expect(toChipSendInstructionAmount(5)).toBe("0.05");
    expect(toChipSendInstructionAmount(1_000_000_07)).toBe("1000000.07");
    expect(typeof toChipSendInstructionAmount(100)).toBe("string");
  });

  it("rejects non-integer, zero and negative cents", () => {
    for (const bad of [0, -100, 1.5, Number.NaN]) {
      expect(() => toChipSendLimitAmount(bad)).toThrow(RangeError);
      expect(() => toChipSendInstructionAmount(bad)).toThrow(RangeError);
    }
  });
});

describe("CHIP Send HTTP calls", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubEnv("CHIP_SEND_API_KEY", API_KEY);
    vi.stubEnv("CHIP_SEND_API_SECRET", API_SECRET);
    vi.stubEnv("CHIP_SEND_API_URL", STAGING_URL);
    vi.stubEnv("CHIP_SEND_PROXY_URL", "");
    vi.stubEnv("CHIP_SEND_PROXY_TOKEN", "");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ id: 1 }), { status: 200 })),
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  function lastCall(): { url: string; init: RequestInit; body: unknown } {
    const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    return {
      url,
      init,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    };
  }

  function sentHeaders(index = -1): Record<string, string> {
    const [, init] = fetchMock.mock.calls.at(index) as [string, RequestInit];
    return init.headers as Record<string, string>;
  }

  function checksumFor(
    method: string,
    pathAndQuery: string,
    body: string,
    headers: Record<string, string>,
  ): string {
    return chipSendChecksum(
      { method, pathAndQuery, body, epoch: headers.epoch, nonce: headers.nonce },
      API_KEY,
      API_SECRET,
    );
  }

  it("calls the configured host with the version 2 auth headers", async () => {
    await getChipSendAccounts();
    const { url, init } = lastCall();
    expect(url).toBe(`${STAGING_URL}/send/accounts`);
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    const headers = sentHeaders();
    expect(headers.Authorization).toBe(`Bearer ${API_KEY}`);
    expect(headers.epoch).toMatch(/^\d+$/);
    expect(headers["checksum-version"]).toBe("2");
    expect(headers.checksum).toBe(
      checksumFor("GET", "/api/send/accounts", "", headers),
    );
  });

  it("sends byte for byte the body it signed", async () => {
    await createChipSendInstruction({
      amountCents: 1000,
      bank_account_id: 7,
      description: "Payout",
      reference: "INV-001",
      email: "organizer@example.com",
    });
    const { init } = lastCall();
    expect(typeof init.body).toBe("string");
    const headers = sentHeaders();
    expect(headers.checksum).toBe(
      checksumFor(
        "POST",
        "/api/send/send_instructions",
        init.body as string,
        headers,
      ),
    );
  });

  it("honours CHIP_SEND_API_URL (trailing slash tolerated)", async () => {
    vi.stubEnv("CHIP_SEND_API_URL", "https://api.chip-in.asia/api/");
    await getChipSendAccounts();
    expect(lastCall().url).toBe("https://api.chip-in.asia/api/send/accounts");
  });

  it("throws before any request when CHIP_SEND_API_URL is unset", async () => {
    vi.stubEnv("CHIP_SEND_API_URL", "");
    await expect(getChipSendAccounts()).rejects.toThrow(
      "CHIP_SEND_API_URL must be configured",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe("through the proxy", () => {
    const PROXY_URL = "https://proxy.example";

    beforeEach(() => {
      vi.stubEnv("CHIP_SEND_PROXY_URL", PROXY_URL);
      vi.stubEnv("CHIP_SEND_PROXY_TOKEN", "proxy-token");
    });

    it("keeps CHIP's path and query, and adds the proxy token", async () => {
      vi.stubEnv("CHIP_SEND_PROXY_URL", `${PROXY_URL}/`);
      await getChipSendInstruction(8);
      expect(lastCall().url).toBe(`${PROXY_URL}/api/send/send_instructions/8`);
      expect(sentHeaders()["X-Proxy-Token"]).toBe("proxy-token");
    });

    it("signs the request as CHIP receives it", async () => {
      await increaseChipSendLimit(50_000);
      const headers = sentHeaders();
      expect(headers.Authorization).toBe(`Bearer ${API_KEY}`);
      expect(headers.checksum).toBe(
        checksumFor(
          "POST",
          "/api/send/send_limits",
          lastCall().init.body as string,
          headers,
        ),
      );
    });

    it("throws before any request when the token is unset", async () => {
      vi.stubEnv("CHIP_SEND_PROXY_TOKEN", "");
      await expect(getChipSendAccounts()).rejects.toThrow(
        "CHIP_SEND_PROXY_TOKEN must be configured",
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("calls CHIP directly, with no proxy token, when no proxy is set", async () => {
    vi.stubEnv("CHIP_SEND_PROXY_TOKEN", "proxy-token");
    await getChipSendAccounts();
    expect(lastCall().url).toBe(`${STAGING_URL}/send/accounts`);
    expect(sentHeaders()).not.toHaveProperty("X-Proxy-Token");
  });

  it("signs each request independently", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(1_700_000_000_000));
      await getChipSendAccounts();
      await getChipSendAccounts();
      const h1 = sentHeaders(0);
      const h2 = sentHeaders(1);
      expect(h1.nonce).not.toBe(h2.nonce);
      expect(h1.checksum).not.toBe(h2.checksum);
    } finally {
      vi.useRealTimers();
    }
  });

  it("increaseChipSendLimit sends amount as a NUMBER", async () => {
    await increaseChipSendLimit(50_000);
    const { url, init, body } = lastCall();
    expect(url).toBe(`${STAGING_URL}/send/send_limits`);
    expect(init.method).toBe("POST");
    expect(body).toEqual({ amount: 500 });
    expect(typeof (body as { amount: unknown }).amount).toBe("number");
  });

  it("resendChipSendLimitApproval hits the resend path", async () => {
    await resendChipSendLimitApproval(42);
    const { url, init } = lastCall();
    expect(url).toBe(`${STAGING_URL}/send/send_limits/42/resend_approval_requests`);
    expect(init.method).toBe("POST");
  });

  it("registerChipBankAccount posts the recipient", async () => {
    const req = {
      account_number: "157380112229",
      bank_code: "MBBEMYKL",
      name: "Ahmad Razali",
      reference: "c0ffee00-0000-4000-8000-000000000000",
    };
    await registerChipBankAccount(req);
    const { url, body } = lastCall();
    expect(url).toBe(`${STAGING_URL}/send/bank_accounts`);
    expect(body).toEqual(req);
  });

  it("createChipSendInstruction sends amount as a STRING", async () => {
    await createChipSendInstruction({
      bank_account_id: 84,
      amountCents: 15_000,
      email: "org@example.com",
      description: "Prize payout",
      reference: "payout-1",
      send_recipient_receipt: true,
    });
    const { url, body } = lastCall();
    expect(url).toBe(`${STAGING_URL}/send/send_instructions`);
    expect(body).toEqual({
      bank_account_id: 84,
      amount: "150.00",
      email: "org@example.com",
      description: "Prize payout",
      reference: "payout-1",
      send_recipient_receipt: true,
    });
    expect(typeof (body as { amount: unknown }).amount).toBe("string");
    expect(body).not.toHaveProperty("amountCents");
  });

  it("getChipSendInstruction fetches by id", async () => {
    await getChipSendInstruction(8);
    const { url, init } = lastCall();
    expect(url).toBe(`${STAGING_URL}/send/send_instructions/8`);
    expect(init.method).toBe("GET");
  });

  it("a 403 that mentions the balance is insufficient balance", async () => {
    fetchMock.mockResolvedValue(
      new Response('{"message":"Insufficient balance"}', { status: 403 }),
    );
    const err = await createChipSendInstruction({
      bank_account_id: 1,
      amountCents: 100,
      email: "a@b.c",
      description: "d",
      reference: "r",
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChipSendError);
    expect((err as ChipSendError).status).toBe(403);
    expect((err as ChipSendError).insufficientBalance).toBe(true);
    expect((err as ChipSendError).message).toMatch(/insufficient balance/i);
  });

  it("the sandbox's 400 'Balance not enough' is insufficient balance", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        '{"message":"Balance not enough. Please increase your Send Limit","code":400,"data":{}}',
        { status: 400 },
      ),
    );
    const err = (await createChipSendInstruction({
      bank_account_id: 1,
      amountCents: 100,
      email: "a@b.c",
      description: "d",
      reference: "r",
    }).catch((e: unknown) => e)) as ChipSendError;
    expect(err).toBeInstanceOf(ChipSendError);
    expect(err.status).toBe(400);
    expect(err.insufficientBalance).toBe(true);
    expect(err.message).toMatch(/insufficient balance \(400\)/i);
  });

  it("any other 400 is NOT flagged as insufficient balance", async () => {
    fetchMock.mockResolvedValue(
      new Response('{"message":"Invalid bank account"}', { status: 400 }),
    );
    const err = (await createChipSendInstruction({
      bank_account_id: 1,
      amountCents: 100,
      email: "a@b.c",
      description: "d",
      reference: "r",
    }).catch((e: unknown) => e)) as ChipSendError;
    expect(err.insufficientBalance).toBe(false);
  });

  it("getChipBankAccount fetches by id (#553)", async () => {
    await getChipBankAccount(84);
    const { url, init } = lastCall();
    expect(url).toBe(`${STAGING_URL}/send/bank_accounts/84`);
    expect(init.method).toBe("GET");
  });

  it("listChipSendLimits fetches a page", async () => {
    await listChipSendLimits(3);
    const { url, init } = lastCall();
    expect(url).toBe(`${STAGING_URL}/send/send_limits?page=3`);
    expect(init.method).toBe("GET");
  });

  it("getChipSendLimit fetches by id", async () => {
    await getChipSendLimit(5);
    const { url, init } = lastCall();
    expect(url).toBe(`${STAGING_URL}/send/send_limits/5`);
    expect(init.method).toBe("GET");
  });

  it.each([
    ["an empty body, as CHIP sends for an IP it doesn't allow", ""],
    ["a message about something else", '{"message":"IP not allowed"}'],
  ])("a 403 with %s is NOT insufficient balance", async (_label, body) => {
    fetchMock.mockResolvedValue(new Response(body, { status: 403 }));
    const err = (await createChipSendInstruction({
      bank_account_id: 1,
      amountCents: 100,
      email: "a@b.c",
      description: "d",
      reference: "r",
    }).catch((e: unknown) => e)) as ChipSendError;
    expect(err.status).toBe(403);
    expect(err.insufficientBalance).toBe(false);
  });

  it("ChipSendError carries status + body but never the credentials", async () => {
    fetchMock.mockResolvedValue(
      new Response('{"message":"Unauthorized"}', { status: 401 }),
    );
    const err = (await getChipSendAccounts().catch(
      (e: unknown) => e,
    )) as ChipSendError;
    expect(err.status).toBe(401);
    expect(err.body).toBe('{"message":"Unauthorized"}');
    const serialized = JSON.stringify(err) + err.message + String(err.stack);
    expect(serialized).not.toContain(API_SECRET);
    expect(serialized).not.toContain(API_KEY);
    expect(serialized).not.toMatch(/[0-9a-f]{128}/);
  });
});

describe("chipBankAccountOutcome", () => {
  it("maps verified and rejected", () => {
    expect(chipBankAccountOutcome("verified")).toBe("verified");
    expect(chipBankAccountOutcome("VERIFIED")).toBe("verified");
    expect(chipBankAccountOutcome("rejected")).toBe("rejected");
  });

  it("treats every other documented status as pending", () => {
    for (const s of ["received", "pending", "reviewing", undefined]) {
      expect(chipBankAccountOutcome(s)).toBe("pending");
    }
  });

  it("treats an unknown status as pending", () => {
    expect(chipBankAccountOutcome("unverified")).toBe("pending");
    expect(chipBankAccountOutcome("completed")).toBe("pending");
  });
});

describe("chipSendAmountToCents", () => {
  it("converts ringgit strings and numbers to integer cents", () => {
    expect(chipSendAmountToCents("12.44")).toBe(1244);
    expect(chipSendAmountToCents("100")).toBe(10000);
    expect(chipSendAmountToCents("100.5")).toBe(10050);
    expect(chipSendAmountToCents(10)).toBe(1000);
  });

  it("does not lose a sen to float rounding", () => {
    expect(chipSendAmountToCents("19.99")).toBe(1999);
    expect(chipSendAmountToCents(19.99)).toBe(1999);
  });

  it("returns null for anything that isn't a positive amount", () => {
    for (const bad of [undefined, null, "", "abc", "-5", "1.234", "0", 0, {}]) {
      expect(chipSendAmountToCents(bad)).toBeNull();
    }
  });
});

describe("chipSendFeeToCents", () => {
  it("allows a fee of 0, unlike an amount", () => {
    expect(chipSendFeeToCents(0)).toBe(0);
    expect(chipSendFeeToCents(1)).toBe(100);
    expect(chipSendFeeToCents("0.50")).toBe(50);
    expect(chipSendFeeToCents(null)).toBeNull();
    expect(chipSendFeeToCents(-1)).toBeNull();
  });
});

describe("chipSendOutcome", () => {
  it("only completed is success", () => {
    expect(chipSendOutcome("completed")).toBe("completed");
    expect(chipSendOutcome("COMPLETED")).toBe("completed");
  });

  it("rejected and the legacy deleted are terminal failures", () => {
    expect(chipSendOutcome("rejected")).toBe("failed");
    expect(chipSendOutcome("deleted")).toBe("failed");
  });

  it("in-flight states (incl. accepted) are pending", () => {
    for (const s of [
      "received",
      "enquiring",
      "executing",
      "reviewing",
      "accepted",
      undefined,
    ]) {
      expect(chipSendOutcome(s)).toBe("pending");
    }
  });

  it("treats an unknown state as pending", () => {
    expect(chipSendOutcome("failed")).toBe("pending");
    expect(chipSendOutcome("verified")).toBe("pending");
  });
});

describe("toChipSendDescription", () => {
  it("replaces the colon that made CHIP 422 every payout on staging", () => {
    expect(toChipSendDescription("MY Chess Tour payout: Selangor Rapid")).toBe(
      "MY Chess Tour payout Selangor Rapid",
    );
  });

  it("keeps everything CHIP allows", () => {
    const allowed = "Open 2026 (U-12) a_b c.d e/f g@h";
    expect(toChipSendDescription(allowed)).toBe(allowed);
  });

  it("folds accents, drops apostrophes, and collapses the rest into single spaces", () => {
    expect(toChipSendDescription("Penang\u2019s Café  &  Blitz!!")).toBe("Penangs Cafe Blitz");
  });

  it("caps the length at 140", () => {
    expect(toChipSendDescription("x".repeat(300))).toHaveLength(140);
  });

  it("never returns an empty description", () => {
    expect(toChipSendDescription("象棋 :: ★")).toBe("Payout");
    expect(toChipSendDescription("", "Tournament payout")).toBe("Tournament payout");
  });
});
