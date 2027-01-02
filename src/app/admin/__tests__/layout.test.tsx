import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";

vi.mock("next/font/google", () => ({
  Cinzel: () => ({ variable: "--font-cinzel" }),
  Lato: () => ({ variable: "--font-lato" }),
}));

vi.mock("@/services/supabase/permission", () => ({
  getNavUser: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/components/AuthProvider", () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@/components/OrgSwitcher", () => ({ default: () => null }));

import AdminLayout, { metadata } from "../layout";

describe("AdminLayout", () => {
  async function renderLayout(children: React.ReactNode) {
    const shell = AdminLayout({ children });
    return renderToStaticMarkup(await shell.type(shell.props));
  }

  it("is always English", async () => {
    const html = await renderLayout("test");
    expect(html).toContain('lang="en"');
  });

  it("leaves the site footer out of the admin console", async () => {
    const html = await renderLayout(<span id="child">hello</span>);
    expect(html).toContain('<span id="child">hello</span>');
    expect(html).not.toContain("<footer");
  });

  it("keeps the admin console out of search engines", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});
