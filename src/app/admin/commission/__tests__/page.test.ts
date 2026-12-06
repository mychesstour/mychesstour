import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRedirect, mockGetClaims, mockRpc, mockLoad } = vi.hoisted(() => ({
  mockRedirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
  mockGetClaims: vi.fn(),
  mockRpc: vi.fn(),
  mockLoad: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: mockRedirect }));
vi.mock("@/components/NavBar", () => ({
  default: vi.fn().mockReturnValue(null),
}));
vi.mock("../_components/CommissionClient", () => ({
  default: vi.fn().mockReturnValue(null),
}));
vi.mock("@/services/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: { getClaims: mockGetClaims },
    rpc: mockRpc,
  }),
}));
vi.mock("@/services/supabase/admin", () => ({ supabaseAdmin: {} }));
vi.mock("@/services/commission/schedule", () => ({
  loadCommissionSchedule: mockLoad,
}));

import AdminCommissionPage from "../page";
import CommissionClient from "../_components/CommissionClient";

const SCHEDULE = { current: null, pending: null, history: [] };

beforeEach(() => {
  vi.clearAllMocks();
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: "admin-1" } },
    error: null,
  });
  mockRpc.mockResolvedValue({ data: true, error: null });
  mockLoad.mockResolvedValue({ data: SCHEDULE, error: null });
});

function clientProps(element: unknown) {
  const page = element as {
    props: { children: { type: unknown; props: unknown }[] };
  };
  return page.props.children.find((child) => child.type === CommissionClient)
    ?.props as Record<string, unknown> | undefined;
}

describe("AdminCommissionPage", () => {
  it("sends a signed-out visitor to log in", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: null }, error: null });
    await expect(AdminCommissionPage()).rejects.toThrow(
      "NEXT_REDIRECT /auth/login",
    );
    expect(mockLoad).not.toHaveBeenCalled();
  });

  it("isn't shown to a non-admin", async () => {
    mockRpc.mockResolvedValue({ data: false, error: null });
    await expect(AdminCommissionPage()).rejects.toThrow("NEXT_REDIRECT /");
    expect(mockLoad).not.toHaveBeenCalled();
  });

  it("isn't shown when the permission check fails", async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: "db down" } });
    await expect(AdminCommissionPage()).rejects.toThrow("NEXT_REDIRECT /");
  });

  it("gives an admin the schedule", async () => {
    const props = clientProps(await AdminCommissionPage());
    expect(props).toMatchObject({ schedule: SCHEDULE, loadFailed: false });
    expect(props?.earliestIncrease).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("says so when the schedule can't be read", async () => {
    mockLoad.mockResolvedValue({ data: null, error: { message: "db down" } });
    expect(clientProps(await AdminCommissionPage())).toMatchObject({
      schedule: null,
      loadFailed: true,
    });
  });
});
