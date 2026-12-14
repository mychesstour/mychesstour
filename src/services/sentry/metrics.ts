import { metrics } from "@sentry/nextjs";

type MetricAttributes = Readonly<Record<string, string | number | boolean>>;

export type CounterName =
  | "api.action"
  | "checkout.settlement"
  | "checkout.registrations_confirmed"
  | "email.delivery"
  | "rate_limit.rejected";

export type DistributionName = "api.action.duration";

export function countMetric(
  name: CounterName,
  attributes: MetricAttributes = {},
  value = 1,
): void {
  metrics.count(name, value, { attributes: { ...attributes } });
}

export function recordDuration(
  name: DistributionName,
  milliseconds: number,
  attributes: MetricAttributes = {},
): void {
  metrics.distribution(name, milliseconds, {
    unit: "millisecond",
    attributes: { ...attributes },
  });
}
