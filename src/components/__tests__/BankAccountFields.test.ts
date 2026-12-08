import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import en from "@/i18n/messages/en.json";
import { malayTranslator } from "@/test/intl";
import { validateBankAccount } from "../BankAccountFields";

const VALID = {
  bankName: "",
  bankCode: "MBBEMYKL",
  accountHolder: "KL Chess Association",
  accountNumber: "5140 1234-5678",
};

describe("validateBankAccount", () => {
  it("accepts a number of the chosen bank's length", () => {
    expect(validateBankAccount(VALID, { requireBankCode: true })).toBeNull();
  });

  it("rejects a number of the wrong length for the chosen bank", () => {
    const problem = validateBankAccount(
      { ...VALID, accountNumber: "5140 1234-56" },
      { requireBankCode: true },
    );
    expect(problem).toEqual({
      key: "accountLengthExact",
      values: { bank: "Maybank", min: 12, max: 12 },
    });
    const english = createTranslator({
      locale: "en",
      messages: en,
      namespace: "BankAccount.errors",
    });
    expect(english(problem!.key, problem!.values)).toBe(
      "Maybank account numbers have 12 digits.",
    );
    expect(
      malayTranslator("BankAccount.errors")(problem!.key, problem!.values),
    ).toBe("Nombor akaun Maybank mempunyai 12 digit.");
  });

  it("names the range when the chosen bank allows several lengths", () => {
    expect(
      validateBankAccount(
        { ...VALID, bankCode: "CIBBMYKL", accountNumber: "800012345" },
        { requireBankCode: true },
      ),
    ).toEqual({
      key: "accountLengthRange",
      values: { bank: "CIMB Bank", min: 10, max: 14 },
    });
  });

  it("asks for the bank first", () => {
    expect(
      validateBankAccount(
        { ...VALID, bankCode: "" },
        { requireBankCode: true },
      ),
    ).toEqual({ key: "chooseBank" });
  });

  it("checks only the 5 to 20 digits when the bank is typed, not chosen", () => {
    expect(
      validateBankAccount(
        {
          ...VALID,
          bankName: "Maybank",
          bankCode: "",
          accountNumber: "51401234",
        },
        { requireBankCode: false },
      ),
    ).toBeNull();
  });
});
