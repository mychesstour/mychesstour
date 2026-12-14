import { beforeEach, describe, expect, it, vi } from "vitest";

const { count, distribution } = vi.hoisted(() => ({
  count: vi.fn(),
  distribution: vi.fn(),
}));

vi.mock("@sentry/nextjs", () => ({ metrics: { count, distribution } }));
vi.unmock("@/services/sentry/metrics");

import { countMetric, recordDuration } from "../metrics";

describe("metrics", () => {
  beforeEach(() => {
    count.mockClear();
    distribution.mockClear();
  });

  it("counts one by default, with the attributes given", () => {
    countMetric("email.delivery", { outcome: "sent" });

    expect(count).toHaveBeenCalledWith("email.delivery", 1, {
      attributes: { outcome: "sent" },
    });
  });

  it("counts a larger value when asked", () => {
    countMetric("checkout.registrations_confirmed", {}, 3);

    expect(count).toHaveBeenCalledWith("checkout.registrations_confirmed", 3, {
      attributes: {},
    });
  });

  it("records durations in milliseconds", () => {
    recordDuration("api.action.duration", 42, { action: "org.update" });

    expect(distribution).toHaveBeenCalledWith("api.action.duration", 42, {
      unit: "millisecond",
      attributes: { action: "org.update" },
    });
  });
});
