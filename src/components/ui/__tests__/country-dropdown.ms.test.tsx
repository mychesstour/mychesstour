// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { malayTranslator } from "@/test/intl";

vi.mock("next-intl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl")>()),
  useTranslations: (namespace: string) => malayTranslator(namespace as never),
  useLocale: () => "ms",
}));

import { CountryDropdown } from "../country-dropdown";

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(cleanup);

it("lists and searches Malay names, and passes on the country code", () => {
  const onChange = vi.fn();
  render(<CountryDropdown onChange={onChange} />);
  fireEvent.click(screen.getByRole("combobox"));
  fireEvent.change(screen.getByPlaceholderText("Cari negara…"), {
    target: { value: "Amerika Syarikat" },
  });
  expect(screen.queryByText("Singapura")).toBeNull();
  fireEvent.click(screen.getByText("Amerika Syarikat"));
  expect(onChange.mock.calls[0][0].alpha2).toBe("US");
  expect(screen.getByRole("combobox").textContent).toContain(
    "Amerika Syarikat",
  );
});

it("shows a saved country in Malay", () => {
  render(<CountryDropdown defaultValue="SG" />);
  expect(screen.getByRole("combobox").textContent).toContain("Singapura");
});

it("loads a flag in the list only when it scrolls into view", () => {
  render(<CountryDropdown defaultValue="SG" />);
  const trigger = screen.getByRole("combobox");
  expect(trigger.querySelector("img")?.getAttribute("loading")).toBeNull();
  fireEvent.click(trigger);
  const flags = [
    ...document.querySelectorAll<HTMLImageElement>("[cmdk-item] img"),
  ];
  expect(flags.length).toBeGreaterThan(200);
  expect(flags.every((f) => f.getAttribute("loading") === "lazy")).toBe(true);
});
