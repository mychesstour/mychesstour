import { describe, expect, it, vi } from "vitest";
import { malayTranslator } from "@/test/intl";
import { useCommissionTerms } from "../useCommissionTerms";

vi.mock("next-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next-intl")>();
  const messages = (await import("@/i18n/messages/ms.json")).default;
  return {
    ...actual,
    useTranslations: (namespace: string) =>
      actual.createTranslator({
        locale: "ms",
        messages,
        namespace: namespace as never,
      }),
    useLocale: () => "ms",
  };
});

describe("organizer tournament wizard in Bahasa Malaysia", () => {
  it("describes a scheduled commission change with a Malay date", () => {
    const describeTerms = useCommissionTerms();
    expect(
      describeTerms({
        rate: 8,
        fixed: false,
        next: { rate: 10, effectiveAt: "2027-03-01T00:00:00+08:00" },
      }),
    ).toEqual([
      "8% sekarang. 10% untuk kejohanan yang diterbitkan mulai 1 Mac 2027.",
      "Kadar ditetapkan semasa anda menerbitkan. Kejohanan yang telah diterbitkan mengekalkan kadarnya.",
    ]);
  });

  it("explains why the wizard is locked", () => {
    const t = malayTranslator("Wizard.lockReason");
    expect(t("ongoing")).toBe(
      "Kejohanan ini telah bermula. Hanya penerangan masih boleh disunting.",
    );
  });

  it("names fee tiers and restriction kinds", () => {
    const t = malayTranslator("Wizard");
    expect(t("tierTypes.early_bird")).toBe("Awal");
    expect(t("restrictionKinds.max_rating")).toBe("Rating Maksimum");
  });

  it("counts payment links sent to sponsors", () => {
    const t = malayTranslator("OrgPrizePool");
    expect(t("sent", { count: 2 })).toBe("2 pautan pembayaran dihantar.");
  });

  it("states the capacity floor once a player has paid", () => {
    const t = malayTranslator("Wizard.format.errors");
    expect(t("maxFloor", { floor: 12 })).toBe(
      "Seorang pemain telah membayar, jadi kapasiti tidak boleh kurang daripada 12.",
    );
  });
});
