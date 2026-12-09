import { describe, expect, it } from "vitest";
import { validateBankAccountRequest } from "../validators";

async function messageFor(body: unknown) {
  const result = validateBankAccountRequest(body);
  if (!("error" in result)) throw new Error("expected a validation error");
  const json = await result.error.json();
  return json.error.message as string;
}

describe("validateBankAccountRequest account-number length", () => {
  it("names the one length a fixed-length bank expects", async () => {
    expect(
      await messageFor({
        bank_code: "MBBEMYKL",
        account_holder: "Siti",
        account_number: "5140123456",
      }),
    ).toBe("Maybank account numbers have 12 digits");
  });

  it("names the range a variable-length bank expects", async () => {
    expect(
      await messageFor({
        bank_code: "CIBBMYKL",
        account_holder: "Siti",
        account_number: "800012345",
      }),
    ).toBe("CIMB Bank account numbers have 10 to 14 digits");
  });
});
