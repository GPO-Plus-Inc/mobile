import { create } from "zustand";

// Simple global view mode store for admin demo switching
export const useViewMode = create((set) => ({
  role: "technician", // 'technician' | 'dsd' | 'sales' | 'customer'
  setRole: (role) => set({ role }),
}));
