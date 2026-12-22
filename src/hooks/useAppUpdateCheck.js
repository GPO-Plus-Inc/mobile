// vc15: shared Android update state for the tabs layout (banner + Settings tab badge) and the Settings
// screen (App Update card). Checks GET {API base}/v1/health on mount (app launch) and whenever the app returns
// to the foreground, plus a manual check. Never throws; failures leave the app usable with no banner.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import {
  DEFAULT_PLAY_STORE_URL,
  UPDATE_STATUS,
  fetchAndroidAppInfo,
  formatInstalledLabel,
  getInstalledVersionCode,
  getInstalledVersionName,
  isAndroid,
  isUpdateAvailable,
  openPlayStoreUpdate,
} from "@/utils/appUpdate";

const AppUpdateContext = createContext(null);

function safeInstalledCode() {
  try {
    return getInstalledVersionCode();
  } catch {
    return null;
  }
}

function safeInstalledName() {
  try {
    return getInstalledVersionName();
  } catch {
    return null;
  }
}

/** The check engine. Used by AppUpdateProvider; also used standalone when no provider is mounted. */
export function useAppUpdateEngine({ enabled = true } = {}) {
  const android = isAndroid(Platform);
  const active = Boolean(enabled && android);
  const [currentVersionCode] = useState(safeInstalledCode);
  const [currentVersionName] = useState(safeInstalledName);
  const [status, setStatus] = useState(UPDATE_STATUS.IDLE);
  const [latest, setLatest] = useState(null);
  const [dismissed, setDismissed] = useState(false);
  // vc20: visible manual-check feedback. isChecking is true while ANY check (launch, foreground or manual) is in
  // flight, even when the status already shows UP_TO_DATE / AVAILABLE. lastCheckedAt is the epoch ms of the last
  // completed check that returned valid app info (null until then), so a failed check never claims "Checked".
  const [pendingChecks, setPendingChecks] = useState(0);
  const [lastCheckedAt, setLastCheckedAt] = useState(null);
  const mounted = useRef(true);
  const seq = useRef(0);
  const inFlight = useRef(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const check = useCallback(async () => {
    if (!active) return null;
    if (inFlight.current) return inFlight.current;
    const mySeq = ++seq.current;
    setPendingChecks((n) => n + 1);
    setStatus((s) => (s === UPDATE_STATUS.AVAILABLE || s === UPDATE_STATUS.UP_TO_DATE ? s : UPDATE_STATUS.CHECKING));
    const run = (async () => {
      let result;
      try {
        result = await fetchAndroidAppInfo();
      } catch {
        result = { ok: false, info: null };
      }
      if (!mounted.current || mySeq !== seq.current) return result;
      if (result && result.ok && result.info) {
        setLatest(result.info);
        setLastCheckedAt(Date.now());
        setStatus(
          isUpdateAvailable(result.info.latestVersionCode, currentVersionCode)
            ? UPDATE_STATUS.AVAILABLE
            : UPDATE_STATUS.UP_TO_DATE,
        );
      } else {
        // Keep a previously confirmed result; otherwise mark unknown (no banner, subtle status text).
        setStatus((s) => (s === UPDATE_STATUS.AVAILABLE || s === UPDATE_STATUS.UP_TO_DATE ? s : UPDATE_STATUS.UNKNOWN));
      }
      return result;
    })();
    inFlight.current = run;
    try {
      return await run;
    } finally {
      if (inFlight.current === run) inFlight.current = null;
      if (mounted.current) setPendingChecks((n) => Math.max(0, n - 1));
    }
  }, [active, currentVersionCode]);

  // Launch check + foreground re-check.
  useEffect(() => {
    if (!active) return undefined;
    check();
    let sub = null;
    try {
      sub = AppState.addEventListener?.("change", (next) => {
        if (next === "active") check();
      });
    } catch {
      sub = null;
    }
    return () => {
      try {
        if (sub && typeof sub.remove === "function") sub.remove();
      } catch {
        // ignore
      }
    };
  }, [active, check]);

  const dismiss = useCallback(() => setDismissed(true), []);
  const storeUrl = (latest && latest.storeUrl) || DEFAULT_PLAY_STORE_URL;
  const openStore = useCallback(() => openPlayStoreUpdate(storeUrl), [storeUrl]);

  const updateAvailable = active && status === UPDATE_STATUS.AVAILABLE;

  return useMemo(
    () => ({
      supported: active,
      status,
      updateAvailable,
      showBanner: updateAvailable && !dismissed,
      showBadge: updateAvailable,
      dismissed,
      currentVersionCode,
      currentVersionName,
      installedLabel: formatInstalledLabel(currentVersionName, currentVersionCode),
      latestVersionCode: latest ? latest.latestVersionCode : null,
      latestVersionName: latest ? latest.latestVersionName : null,
      storeUrl,
      isChecking: pendingChecks > 0,
      lastCheckedAt,
      check,
      dismiss,
      openStore,
    }),
    [active, status, updateAvailable, dismissed, currentVersionCode, currentVersionName, latest, storeUrl, pendingChecks, lastCheckedAt, check, dismiss, openStore],
  );
}

export function AppUpdateProvider({ children }) {
  const value = useAppUpdateEngine({ enabled: true });
  return React.createElement(AppUpdateContext.Provider, { value }, children);
}

/** Shared state when inside AppUpdateProvider; otherwise a standalone engine (e.g. Settings rendered alone). */
export function useAppUpdate() {
  const ctx = useContext(AppUpdateContext);
  const standalone = useAppUpdateEngine({ enabled: !ctx });
  return ctx || standalone;
}

export default useAppUpdate;
