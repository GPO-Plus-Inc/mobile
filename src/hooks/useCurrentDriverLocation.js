// vc21: the driver's current position for the Jobs tab "Nearest" pin.
//
// PRIVACY / Google Play disclosure: this hook NEVER asks the OS for location permission. It only reads
// Location.getForegroundPermissionsAsync() and, when that is already "granted", reads the position.
// Not granted / denied / undetermined, or any read failure or timeout: null (normal order, no badge).
//
// Security PR #92 L-1: the position is read ONLY while every condition of the existing location
// disclosure holds (src/constants/locationDisclosure.js: "Location is collected only between clock-in
// and clock-out"), using the same sources as the tracking code:
//   - clocked in: GET /v1/work-sessions via useWorkStatus + queryClockStatus === CLOCK_IN (unknown = no)
//   - role may report GPS: useRoleCapabilities().gpsTracking (never view-only roles)
//   - privacy mode off: AsyncStorage "locationSettings".privacyModeEnabled (same key as useLocationTracking)
//   - THIS user acknowledged the disclosure: hasLocationDisclosureAck(auth store user id)
// Any gate closed, unreadable, or not loaded yet: no read, driverLocation null.
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { NavigationContext } from "@react-navigation/core";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { normalizeUserCoordinates } from "@/utils/nearestJob";
import { useAuthStore } from "@/utils/auth/store";
import { useRoleCapabilities } from "@/utils/useRoleCapabilities";
import { useWorkStatus } from "@/hooks/useWorkStatus";
import { hasLocationDisclosureAck } from "@/utils/locationDisclosureAck";
import { LOCATION_SETTINGS_KEY } from "@/utils/locationBattery";

export const CURRENT_POSITION_TIMEOUT_MS = 10000;
// Security PR #92 L-2: never use an OS-cached fix older than one minute.
export const LAST_KNOWN_MAX_AGE_MS = 60000;

async function hasForegroundGrant() {
  try {
    const res = await Location.getForegroundPermissionsAsync?.();
    return res?.status === "granted";
  } catch {
    return false;
  }
}

// Privacy mode as saved by useLocationTracking. Missing settings = off (the tracking default).
// Unreadable or malformed settings = on (fail closed: no location read).
export async function readPrivacyModeEnabled() {
  try {
    const raw = await AsyncStorage.getItem(LOCATION_SETTINGS_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return true;
    return parsed.privacyModeEnabled === true;
  } catch {
    return true;
  }
}

function idOf(userId) {
  return userId === null || userId === undefined || userId === "" ? null : String(userId);
}

// Security PR #92 L-3: the timeout timer is always cleared (finally) and tracked so unmount can clear it.
function withTimeout(promise, ms, timers) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
    timers?.add(timer);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) {
      clearTimeout(timer);
      timers?.delete(timer);
    }
  });
}

// Reads the position only if foreground permission is already granted. Never prompts.
// `shouldContinue` is checked between steps so an unmounted screen, a superseded read, or a gate that
// closed meanwhile never starts the next native read (Security PR #92 L-3).
export async function readDriverLocationIfGranted({
  timeoutMs = CURRENT_POSITION_TIMEOUT_MS,
  onLastKnown,
  shouldContinue = () => true,
  timers,
} = {}) {
  if (!(await hasForegroundGrant())) return { granted: false, coords: null };
  if (!shouldContinue()) return { granted: true, coords: null, aborted: true };
  let coords = null;
  try {
    const last = await Location.getLastKnownPositionAsync?.({ maxAge: LAST_KNOWN_MAX_AGE_MS });
    coords = normalizeUserCoordinates(last);
  } catch {
    coords = null;
  }
  if (!shouldContinue()) return { granted: true, coords: null, aborted: true };
  if (coords && typeof onLastKnown === "function") onLastKnown(coords);
  try {
    const current = await withTimeout(
      Promise.resolve(Location.getCurrentPositionAsync?.({ accuracy: Location.Accuracy?.Balanced ?? 3 })),
      timeoutMs,
      timers,
    );
    const fresh = normalizeUserCoordinates(current);
    if (fresh) coords = fresh;
  } catch {
    // keep the last known position, if any
  }
  return { granted: true, coords };
}

export function useCurrentDriverLocation() {
  const [location, setLocation] = useState(null);
  const mounted = useRef(true);
  const runId = useRef(0);
  const inFlight = useRef(false);
  const rerun = useRef(false);
  const timers = useRef(new Set());

  // Synchronous gates (Security PR #92 L-1).
  const { isClockedIn } = useWorkStatus();
  const caps = useRoleCapabilities();
  const userId = useAuthStore((s) => idOf(s.user?.id));
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated === true);
  const syncAllowed = isAuthenticated && !!userId && isClockedIn === true && caps?.gpsTracking === true;
  const syncRef = useRef({ syncAllowed, userId });
  syncRef.current = { syncAllowed, userId };

  // Async gates: privacy mode off AND this user acknowledged the disclosure. Never throws.
  const asyncGatesOpen = useCallback(async () => {
    const { syncAllowed: ok, userId: id } = syncRef.current;
    if (!ok) return false;
    if (await readPrivacyModeEnabled()) return false;
    try {
      return (await hasLocationDisclosureAck(id)) === true;
    } catch {
      return false;
    }
  }, []);

  const clearLocation = useCallback(() => {
    runId.current += 1; // any read still in flight can no longer publish
    if (mounted.current) setLocation(null);
  }, []);

  const runOnce = useCallback(async () => {
    const id = ++runId.current;
    const alive = () => mounted.current && runId.current === id;
    if (!(await asyncGatesOpen())) {
      if (alive()) setLocation(null);
      return;
    }
    if (!alive()) return;
    const result = await readDriverLocationIfGranted({
      timers: timers.current,
      shouldContinue: () => alive(),
      onLastKnown: (coords) => {
        if (alive()) setLocation(coords);
      },
    });
    if (!alive() || result.aborted) return;
    // Re-check the gates after the read: clock-out / privacy mode / user switch during the read wins.
    if (!(await asyncGatesOpen())) {
      if (alive()) setLocation(null);
      return;
    }
    if (!alive()) return;
    setLocation(result.coords || null);
  }, [asyncGatesOpen]);

  // Security PR #92 L-3: no overlapping reads. A refresh requested while one is running is coalesced
  // into a single follow-up run.
  const refresh = useCallback(async () => {
    if (inFlight.current) {
      rerun.current = true;
      return;
    }
    inFlight.current = true;
    try {
      do {
        rerun.current = false;
        await runOnce();
      } while (rerun.current && mounted.current);
    } finally {
      inFlight.current = false;
    }
  }, [runOnce]);

  useEffect(() => {
    mounted.current = true;
    const pendingTimers = timers.current;
    return () => {
      mounted.current = false;
      runId.current += 1;
      rerun.current = false;
      for (const t of pendingTimers) clearTimeout(t);
      pendingTimers.clear();
    };
  }, []);

  // Gates changed: closed -> clear at once; open (or user switched) -> re-evaluate and read.
  useEffect(() => {
    // Drop any previous fix first (e.g. user switch on a shared phone), then re-evaluate.
    clearLocation();
    if (!syncAllowed) return;
    refresh();
  }, [syncAllowed, userId, refresh, clearLocation]);

  const navigation = useContext(NavigationContext);
  const isTabFocused = useCallback(
    () => !navigation || typeof navigation.isFocused !== "function" || navigation.isFocused() !== false,
    [navigation],
  );

  // Jobs tab stays mounted in the tab navigator: re-read the position when it regains focus after a blur.
  // On blur, re-check the async gates (privacy mode is toggled in Settings) and clear if closed.
  useEffect(() => {
    if (!navigation || typeof navigation.addListener !== "function") return undefined;
    let blurred = typeof navigation.isFocused === "function" ? !navigation.isFocused() : false;
    const unsubBlur = navigation.addListener("blur", () => {
      blurred = true;
      asyncGatesOpen().then((open) => {
        if (!open && mounted.current) clearLocation();
      });
    });
    const unsubFocus = navigation.addListener("focus", () => {
      if (!blurred) return;
      blurred = false;
      refresh();
    });
    return () => {
      if (typeof unsubBlur === "function") unsubBlur();
      if (typeof unsubFocus === "function") unsubFocus();
    };
  }, [navigation, refresh, asyncGatesOpen, clearLocation]);

  // Security PR #92 L-4: when the app returns to the foreground while the Jobs tab is focused, re-check
  // permission and gates and refresh. Leaving the foreground re-checks the gates and clears if closed.
  useEffect(() => {
    const sub = AppState.addEventListener?.("change", (next) => {
      if (next === "active") {
        if (isTabFocused()) refresh();
        return;
      }
      asyncGatesOpen().then((open) => {
        if (!open && mounted.current) clearLocation();
      });
    });
    return () => {
      if (sub && typeof sub.remove === "function") sub.remove();
    };
  }, [refresh, isTabFocused, asyncGatesOpen, clearLocation]);

  return { driverLocation: location, refreshDriverLocation: refresh };
}
