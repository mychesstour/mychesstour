import { describe, expect, it } from "vitest";
import { describePaymentMethod } from "../payment-method-label";

describe("describePaymentMethod", () => {
  it.each([
    ["fpx", "FPX online banking"],
    ["visa", "your Visa card"],
    ["mastercard", "your Mastercard"],
    ["razer_tng", "Touch 'n Go eWallet"],
    ["duitnow_qr", "DuitNow QR"],
  ])("names %s", (raw, label) => {
    expect(describePaymentMethod(raw)).toBe(label);
  });

  it.each([
    ["fpx", "perbankan dalam talian FPX"],
    ["visa", "kad Visa anda"],
    ["duitnow_qr", "DuitNow QR"],
  ])("names %s in Bahasa Malaysia", (raw, label) => {
    expect(describePaymentMethod(raw, "ms")).toBe(label);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["empty", ""],
    ["a channel we don't know", "some_new_wallet"],
    ["an inherited property name", "toString"],
  ])("falls back for %s", (_label, raw) => {
    expect(describePaymentMethod(raw)).toBe("your original payment method");
  });

  it("falls back in Bahasa Malaysia", () => {
    expect(describePaymentMethod(null, "ms")).toBe(
      "kaedah pembayaran asal anda",
    );
  });
});
