// vc21: the driver's current position for the Jobs tab "Nearest" pin.
//
// PRIVACY / Google Play disclosure: this hook NEVER asks the OS for location permission. It only reads
// Location.getForegroundPermissionsAsync() and, when that is already "granted", reads the position.
// Not granted / denied / undetermined, or any read failure or timeout: null (normal order, no badge).
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { NavigationContext } from "@react-navigation/core";
import * as Location from "expo-location";
import { normalizeUserCoordinates } from "@/utils/nearestJob";

export const CURRENT_POSITION_TIMEOUT_MS = 10000;

async function hasForegroundGrant() {
  try {
    const res = await Location.getForegroundPermissionsAsync?.();
    return res?.status === "granted";
  } catch {
    return false;
  }
}

function withTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// Reads the position only if foreground permission is already granted. Never prompts.
export async function readDriverLocationIfGranted({ timeoutMs = CURRENT_POSITION_TIMEOUT_MS, onLastKnown } = {}) {
  if (!(await hasForegroundGrant())) return { granted: false, coords: null };
  let coords = null;
  try {
    const last = await Location.getLastKnownPositionAsync?.();
    coords = normalizeUserCoordinates(last);
  } catch {
    coords = null;
  }
  if (coords && typeof onLastKnown === "function") onLastKnown(coords);
  try {
    const current = await withTimeout(
      Promise.resolve(Location.getCurrentPositionAsync?.({ accuracy: Location.Accuracy?.Balanced ?? 3 })),
      timeoutMs,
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

  const refresh = useCallback(async () => {
    const id = ++runId.current;
    const alive = () => mounted.current && runId.current === id;
    const result = await readDriverLocationIfGranted({
      onLastKnown: (coords) => {
        if (alive()) setLocation(coords);
      },
    });
    if (!alive()) return;
    setLocation(result.coords || null);
  }, []);

  useEffect(() => {
    mounted.current = true;
    refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  // Jobs tab stays mounted in the tab navigator: re-read the position when it regains focus after a blur.
  const navigation = useContext(NavigationContext);
  useEffect(() => {
    if (!navigation || typeof navigation.addListener !== "function") return undefined;
    let blurred = typeof navigation.isFocused === "function" ? !navigation.isFocused() : false;
    const unsubBlur = navigation.addListener("blur", () => {
      blurred = true;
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
  }, [navigation, refresh]);

  return { driverLocation: location, refreshDriverLocation: refresh };
}
