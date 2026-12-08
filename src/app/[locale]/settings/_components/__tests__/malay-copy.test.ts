import { describe, expect, it } from "vitest";
import { malayTranslator } from "@/test/intl";

describe("player area in Bahasa Malaysia", () => {
  it("names the dependent in their OKU card copy", () => {
    const t = malayTranslator("Oku.dependent");
    expect(t("chooseFile", { name: "Aina" })).toBe(
      "Sila pilih kad OKU Aina dahulu.",
    );
  });

  it("words the invitation by role", () => {
    const t = malayTranslator("InvitationsPanel");
    expect(
      t.markup("invited", {
        inviter: "Siti",
        org: "KL Chess",
        role: "admin",
        strong: (chunks) => chunks,
      }),
    ).toBe("Siti menjemput anda menyertai KL Chess sebagai pentadbir.");
    expect(t("expiresIn", { days: 3 })).toBe("Tamat dalam 3 hari");
  });

  it("limits the length of a dependent's name", () => {
    const t = malayTranslator("Dependents.add.errors");
    expect(t("firstNameTooLong", { max: 100 })).toBe(
      "Nama pertamanya mestilah 100 aksara atau kurang.",
    );
  });
});
