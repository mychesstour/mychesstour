import { describe, it, expect } from "vitest";
import {
  EDITABLE_FIELDS,
  canEditAnything,
  isChangeAllowed,
  isFieldEditable,
  isIncreaseOnly,
  lockedFields,
  needsPaymentCheck,
  refusalKey,
  resolveEditStage,
  type EditStage,
} from "../edit-policy";

const TODAY = "2026-11-15";

function stage(
  overrides: Partial<Parameters<typeof resolveEditStage>[0]> = {},
): EditStage {
  return resolveEditStage({
    status: "published",
    startDate: "2026-12-01",
    endDate: "2026-12-02",
    today: TODAY,
    hasPaidRegistration: false,
    ...overrides,
  });
}

describe("resolveEditStage", () => {
  it("keeps a draft a draft even with past placeholder dates", () => {
    expect(
      stage({
        status: "draft",
        startDate: "2020-01-01",
        endDate: "2020-01-02",
      }),
    ).toBe("draft");
  });

  it("is published before anyone pays", () => {
    expect(stage()).toBe("published");
  });

  it("is paid once a registration payment settles", () => {
    expect(stage({ hasPaidRegistration: true })).toBe("paid");
  });

  it("is ongoing from the start date, paid or not", () => {
    expect(stage({ startDate: TODAY, endDate: TODAY })).toBe("ongoing");
    expect(
      stage({ startDate: TODAY, endDate: TODAY, hasPaidRegistration: true }),
    ).toBe("ongoing");
  });

  it("is completed once the end date has passed", () => {
    expect(stage({ startDate: "2026-11-01", endDate: "2026-11-14" })).toBe(
      "completed",
    );
  });

  it("is cancelled regardless of dates", () => {
    expect(stage({ status: "cancelled" })).toBe("cancelled");
    expect(
      stage({
        status: "cancelled",
        startDate: "2020-01-01",
        endDate: "2020-01-02",
      }),
    ).toBe("cancelled");
  });
});

describe("isFieldEditable", () => {
  it("leaves everything editable on a draft", () => {
    expect(lockedFields("draft")).toEqual([]);
  });

  it("locks only the commission rate at publish", () => {
    expect(lockedFields("published")).toEqual(["commission_rate"]);
  });

  it("locks what the player paid for at the first payment", () => {
    expect(lockedFields("paid")).toEqual([
      "commission_rate",
      "entry_fees",
      "beneficiary",
      "start_date",
      "end_date",
      "venue_country",
      "venue_state",
      "format",
      "time_control",
      "is_fide_rated",
      "is_national_rated",
      "restrictions",
    ]);
  });

  it("keeps cosmetic fields and the deadline editable after payment", () => {
    for (const f of [
      "name",
      "description",
      "venue_name",
      "venue_city",
      "registration_deadline",
      "rounds",
    ] as const) {
      expect(isFieldEditable(f, "paid")).toBe(true);
    }
  });

  it("locks everything once started, ended or cancelled", () => {
    expect(lockedFields("ongoing")).toEqual(EDITABLE_FIELDS);
    expect(lockedFields("completed")).toEqual(EDITABLE_FIELDS);
    expect(lockedFields("cancelled")).toEqual(EDITABLE_FIELDS);
  });

  it("never unlocks a field as the tournament moves on", () => {
    const order: EditStage[] = [
      "draft",
      "published",
      "paid",
      "ongoing",
      "completed",
    ];
    for (const f of EDITABLE_FIELDS) {
      const editable = order.map((s) => isFieldEditable(f, s));
      const firstLocked = editable.indexOf(false);
      if (firstLocked === -1) continue;
      expect(editable.slice(firstLocked).every((e) => !e)).toBe(true);
    }
  });
});

describe("capacity", () => {
  it("can move either way until someone pays", () => {
    for (const s of ["draft", "published"] as const) {
      expect(isIncreaseOnly("max_participants", s)).toBe(false);
      expect(isChangeAllowed("max_participants", s, 32, 16)).toBe(true);
      expect(isChangeAllowed("max_participants", s, 32, 64)).toBe(true);
    }
  });

  it("can only go up after the first payment", () => {
    expect(isFieldEditable("max_participants", "paid")).toBe(true);
    expect(isIncreaseOnly("max_participants", "paid")).toBe(true);
    expect(isChangeAllowed("max_participants", "paid", 32, 64)).toBe(true);
    expect(isChangeAllowed("max_participants", "paid", 32, 16)).toBe(false);
    expect(isChangeAllowed("max_participants", "paid", 32, undefined)).toBe(
      false,
    );
  });

  it("treats null as no limit", () => {
    expect(isChangeAllowed("max_participants", "paid", 32, null)).toBe(true);
    expect(isChangeAllowed("max_participants", "paid", null, 64)).toBe(false);
    expect(isChangeAllowed("max_participants", "published", null, 64)).toBe(
      true,
    );
  });

  it("locks outright once the tournament starts", () => {
    for (const s of ["ongoing", "completed", "cancelled"] as const) {
      expect(isIncreaseOnly("max_participants", s)).toBe(false);
      expect(isChangeAllowed("max_participants", s, 32, 64)).toBe(false);
    }
  });

  it("shares increase-only with the deadline and the prizes", () => {
    const at = (s: EditStage) =>
      EDITABLE_FIELDS.filter((f) => isIncreaseOnly(f, s)).sort();
    expect(at("draft")).toEqual([]);
    expect(at("published")).toEqual(["registration_deadline"]);
    expect(at("paid")).toEqual([
      "max_participants",
      "prizes",
      "registration_deadline",
    ]);
  });
});

describe("registration deadline", () => {
  const before = "2099-08-25T23:59:00+00:00";
  const allowed = (stage: EditStage, after: string) =>
    isChangeAllowed("registration_deadline", stage, before, after);

  it("moves either way on a draft, and only later once published", () => {
    expect(allowed("draft", "2099-08-20T00:00:00Z")).toBe(true);
    for (const s of ["published", "paid"] as const) {
      expect(allowed(s, "2099-08-25T23:58:00Z")).toBe(false);
      expect(allowed(s, "2099-08-26T00:00:00Z")).toBe(true);
    }
    expect(allowed("ongoing", "2099-08-26T00:00:00Z")).toBe(false);
  });
});

describe("prizes", () => {
  const prize = {
    placement: 1,
    cash_cents: 30000,
    items: ["trophy" as const],
    description: "Rotating trophy",
  };
  const before = [{ name: "Open", is_oku: false, prizes: [prize] }];
  const allowed = (after: unknown, stage: EditStage = "paid") =>
    isChangeAllowed("prizes", stage, before, after);

  it("change freely until someone pays", () => {
    expect(allowed([], "published")).toBe(true);
  });

  it.each([
    ["more cash", [{ ...prize, cash_cents: 40000 }]],
    ["another item", [{ ...prize, items: ["medal", "trophy"] }]],
    [
      "a longer description",
      [{ ...prize, description: "Rotating trophy and a clock" }],
    ],
    ["another placement", [prize, { ...prize, placement: 2, cash_cents: 1 }]],
  ])("allow %s after a payment", (_what, prizes) => {
    expect(allowed([{ ...before[0], name: "open", prizes }])).toBe(true);
  });

  it("allow a new category after a payment", () => {
    expect(allowed([{ ...before[0], name: "U12" }, ...before])).toBe(true);
  });

  it.each([
    ["less cash", [{ ...prize, cash_cents: 29999 }]],
    ["no cash", [{ ...prize, cash_cents: null }]],
    ["a lost item", [{ ...prize, items: ["medal"] }]],
    ["another description", [{ ...prize, description: "Cup" }]],
    ["another placement instead", [{ ...prize, placement: 2 }]],
    ["no prizes", []],
  ])("refuse %s after a payment", (_what, prizes) => {
    expect(allowed([{ ...before[0], prizes }])).toBe(false);
  });

  it("refuse a renamed category after a payment", () => {
    expect(allowed([{ ...before[0], name: "Main" }])).toBe(false);
  });

  it("refuse marking a category as an OKU prize after a payment", () => {
    expect(allowed([{ ...before[0], is_oku: true }])).toBe(false);
    expect(allowed([{ ...before[0], is_oku: true }], "published")).toBe(true);
  });
});

describe("refusalKey", () => {
  it("names the rule when only that field was refused", () => {
    expect(refusalKey("published", ["registration_deadline"])).toBe(
      "deadlineOnlyLater",
    );
    expect(refusalKey("paid", ["prizes"])).toBe("prizesOnlyImprove");
    expect(refusalKey("paid", ["prizes", "start_date"])).toBe("lockPaid");
    expect(refusalKey("ongoing", ["prizes"])).toBe("lockOngoing");
  });
});

describe("isChangeAllowed", () => {
  it("follows isFieldEditable for every other field", () => {
    const stages: EditStage[] = [
      "draft",
      "published",
      "paid",
      "ongoing",
      "completed",
      "cancelled",
    ];
    for (const s of stages) {
      for (const f of EDITABLE_FIELDS) {
        if (isIncreaseOnly(f, s)) continue;
        expect(isChangeAllowed(f, s, "a", "b")).toBe(isFieldEditable(f, s));
      }
    }
  });
});

describe("canEditAnything", () => {
  it("is false once started, ended or cancelled", () => {
    expect(canEditAnything("draft")).toBe(true);
    expect(canEditAnything("published")).toBe(true);
    expect(canEditAnything("paid")).toBe(true);
    expect(canEditAnything("ongoing")).toBe(false);
    expect(canEditAnything("completed")).toBe(false);
    expect(canEditAnything("cancelled")).toBe(false);
  });
});

describe("needsPaymentCheck", () => {
  it("only asks about payments when the dates haven't already decided", () => {
    expect(needsPaymentCheck("published")).toBe(true);
    for (const s of [
      "draft",
      "paid",
      "ongoing",
      "completed",
      "cancelled",
    ] as const) {
      expect(needsPaymentCheck(s)).toBe(false);
    }
  });
});
