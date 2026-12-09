import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/NavBar", () => ({
  default: vi.fn().mockReturnValue(null),
}));

vi.mock("../_components/VerifyForm", () => ({
  default: vi.fn().mockReturnValue(null),
}));

vi.mock("../_components/AuthCardSkeleton", () => ({
  default: vi.fn().mockReturnValue(null),
}));

import SignUpVerifyPage from "../verify/page";

describe("SignUpVerifyPage", () => {
  it("returns a non-null React element", () => {
    const result = SignUpVerifyPage();
    expect(result).not.toBeNull();
    expect(result).toBeDefined();
  });

  it("fills the space above the footer", () => {
    const result = SignUpVerifyPage() as unknown as Record<string, unknown>;
    const props = result.props as Record<string, unknown>;
    expect(props.className).toContain("flex-1");
  });

  it("exports metadata titled 'Verify Email', which the layout template brands", async () => {
    const mod = await import("../verify/page");
    const metadata = await mod.generateMetadata();
    expect(metadata.title).toBe("Verify Email");
  });
});
