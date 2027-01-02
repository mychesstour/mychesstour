import { create } from "zustand";

type SidebarState = { open: boolean; toggle: () => void };

export const useSidebarStore = create<SidebarState>()((set) => ({
  open: true,
  toggle: () => set((state) => ({ open: !state.open })),
}));
