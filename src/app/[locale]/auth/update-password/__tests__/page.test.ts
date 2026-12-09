import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/NavBar", () => ({
  default: vi.fn().mockReturnValue(null),
}));

vi.mock("../_components/UpdatePasswordForm", () => ({
  default: vi.fn().mockReturnValue(null),
}));

import UpdatePasswordPage from "../page";

describe("UpdatePasswordPage", () => {
  it("returns a non-null React element", () => {
    const result = UpdatePasswordPage();
    expect(result).not.toBeNull();
    expect(result).toBeDefined();
  });

  it("fills the space above the footer", () => {
    const result = UpdatePasswordPage() as unknown as Record<string, unknown>;
    const props = result.props as Record<string, unknown>;
    expect(props.className).toContain("flex-1");
  });

  it("exports metadata titled 'New Password', which the layout template brands", async () => {
    const mod = await import("../page");
    const metadata = await mod.generateMetadata();
    expect(metadata.title).toBe("New Password");
  });
});
