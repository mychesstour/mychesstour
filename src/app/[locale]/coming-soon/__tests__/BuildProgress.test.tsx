import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const mockLoadIssueProgress = vi.hoisted(() => vi.fn());

vi.mock("@/services/github/issue-progress", () => ({
  loadIssueProgress: mockLoadIssueProgress,
}));

import BuildProgress from "../_components/BuildProgress";

describe("BuildProgress", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows the share of closed issues", async () => {
    mockLoadIssueProgress.mockResolvedValue(65);
    const html = renderToStaticMarkup(await BuildProgress());
    expect(html).toContain('aria-valuenow="65"');
    expect(html).toContain("65%");
    expect(html).toContain("width:65%");
  });

  it("renders nothing when GitHub couldn't be read", async () => {
    mockLoadIssueProgress.mockResolvedValue(null);
    expect(await BuildProgress()).toBeNull();
  });
});
