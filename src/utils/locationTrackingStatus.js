// Shared "is location being collected right now" flag (QA Gate B F-6).
//
// More than one useLocationTracking hook is mounted (the tabs layout, which tracks while clocked in and feeds the
// "GPS On" badge, and the Settings screen's manual hook). Only the layout's hook actually tracks during a shift, so
// Settings' own isTracking stayed false and its status card said "Stopped". Every hook publishes its isTracking
// here; any true means tracking is on. Same source as the badge: the hook's isTracking.
import { create } from "zustand";

let nextId = 0;
export function nextLocationTrackingId() {
  nextId += 1;
  return "hook-" + nextId;
}

const useStatusStore = create(() => ({ active: {} }));

export function setLocationTrackingActive(token, isActive) {
  useStatusStore.setState((s) => {
    const had = !!s.active[token];
    if (had === !!isActive) return s;
    const active = { ...s.active };
    if (isActive) active[token] = true;
    else delete active[token];
    return { active };
  });
}

export function clearLocationTrackingActive(token) {
  setLocationTrackingActive(token, false);
}

export function isAnyLocationTracking() {
  return Object.keys(useStatusStore.getState().active).length > 0;
}

export function useAnyLocationTracking() {
  return useStatusStore((s) => Object.keys(s.active).length > 0);
}

export function __resetLocationTrackingStatusForTests() {
  useStatusStore.setState({ active: {} });
}
