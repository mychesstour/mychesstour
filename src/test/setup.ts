import { beforeEach, vi } from "vitest";
import { resetAfterCallbacks } from "./after";
import { appIdFor, playerIdFor } from "./identity";

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (await import("./after")).after,
}));

beforeEach(() => {
  resetAfterCallbacks();
});

if (typeof Element !== "undefined") {
  Element.prototype.scrollIntoView = () => undefined;
}

vi.mock("@/services/supabase/identity", () => ({
  lookupAppUserId: vi.fn(async (authUserId: string) => appIdFor(authUserId)),
  lookupAppPlayerId: vi.fn(async (appUserId: string) => playerIdFor(appUserId)),
}));

vi.mock("@/services/sentry/metrics", () => ({
  countMetric: vi.fn(),
  recordDuration: vi.fn(),
}));

vi.mock("@/services/rate-limit/window", () => ({
  hitWindow: vi.fn(async () => 0),
  countHit: vi.fn(async () => ({ count: 1, ttl: 60 })),
  peekCount: vi.fn(async () => 0),
  resetCount: vi.fn(async () => undefined),
}));

vi.mock("next-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next-intl")>();
  const messages = (await import("@/i18n/messages/en.json")).default;
  const translator = (namespace?: string) =>
    actual.createTranslator({
      locale: "en",
      messages,
      namespace: namespace as never,
    });
  return {
    ...actual,
    useTranslations: translator,
    useLocale: vi.fn(() => "en"),
    useMessages: () => messages,
    useFormatter: () => actual.createFormatter({ locale: "en" }),
    NextIntlClientProvider: ({ children }: { children: React.ReactNode }) =>
      children,
  };
});

vi.mock("next-intl/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next-intl/server")>();
  const intl = await vi.importActual<typeof import("next-intl")>("next-intl");
  const messages = (await import("@/i18n/messages/en.json")).default;
  const translator = (namespace?: string) =>
    intl.createTranslator({
      locale: "en",
      messages,
      namespace: namespace as never,
    });
  return {
    ...actual,
    getTranslations: async (
      arg?: string | { locale?: string; namespace?: string },
    ) => translator(typeof arg === "string" ? arg : arg?.namespace),
    getFormatter: async () => intl.createFormatter({ locale: "en" }),
    getLocale: async () => "en",
    getMessages: async () => messages,
    setRequestLocale: () => undefined,
  };
});

vi.mock("@/i18n/navigation", async () => {
  const NextLink = (await import("next/link")).default;
  const navigation = await import("next/navigation");
  return {
    Link: NextLink,
    useRouter: () => navigation.useRouter(),
    usePathname: () => navigation.usePathname(),
    getPathname: ({ href }: { href: string }) => href,
  };
});

vi.mock("@/i18n/server", () => ({
  currentLocale: async () => "en",
  localePath: async (path: string) => path,
}));
