import { useState, useEffect, useRef, useCallback } from "react";
import { v1 } from "@/api/v1";
import * as Location from "expo-location";
import { Alert, AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { isLocalWipeInProgress } from "@/utils/wipeGate";
import * as TaskManager from "expo-task-manager";
import { BACKGROUND_LOCATION_TASK } from "@/constants/location";
import {
  MAX_START_ATTEMPTS,
  startBackoffMs,
  hasGivenUp,
} from "@/utils/locationRetry";
import { toBatteryMode } from "@/utils/locationBattery";
import {
  ensureLocationDisclosure,
  showLocationDisclosure,
  recordLocationDisclosureAck,
  captureLocationDisclosureUserId,
} from "@/utils/locationDisclosure";
import { hasLocationDisclosureAck } from "@/utils/locationDisclosureAck";
import { useAuthStore } from "@/utils/auth/store";
import { sendLocationPoints } from "@/utils/locationBatchBuffer";
import {
  clearLocationTrackingActive,
  nextLocationTrackingId,
  setLocationTrackingActive,
} from "@/utils/locationTrackingStatus";
import {
  alertNotificationsOff,
  requestNotificationPermissionOnce,
} from "@/utils/notificationPermission";
import {
  LOCATION_STOP,
  stopLocationForRefusal,
  subscribeLocationStop,
} from "@/utils/locationStop";

const STOP_MESSAGES = {
  [LOCATION_STOP.UNAUTHORIZED]: "Location sharing stopped. Sign in again to continue.",
  [LOCATION_STOP.NOT_CLOCKED_IN]: "Location sharing stopped because you are not clocked in.",
  [LOCATION_STOP.FORBIDDEN]: "Location sharing stopped because your role does not share location.",
};

// Bryan, Dec 7: send location while the app is open, even with no "Always" grant and no active job.
// More than one hook can be mounted (tabs layout + Settings), so for job-less points only one mounted
// hook sends at a time; the other only shows its own sample. A job-bound watch sends as before.
let foregroundSender = null;
function claimForegroundSender(token) {
  if (foregroundSender === null || foregroundSender === token) {
    foregroundSender = token;
    return true;
  }
  return false;
}
function releaseForegroundSender(token) {
  if (foregroundSender === token) foregroundSender = null;
}
export function __resetForegroundSenderForTests() {
  foregroundSender = null;
}

const isAppBackgrounded = () => AppState.currentState === "background";

// Gate B F-2: the OS foreground grant as it is right now, for the Settings status. Read only (never asks).
async function hasForegroundGrant() {
  try {
    const fg = await Location.getForegroundPermissionsAsync?.();
    return fg?.status === "granted";
  } catch {
    return false;
  }
}

async function hasBackgroundGrant() {
  try {
    const bg = await Location.getBackgroundPermissionsAsync();
    return bg?.status === "granted";
  } catch {
    return false;
  }
}

const alertBackgroundDenied = () => {
  Alert.alert(
    "Background Location",
    'To keep sharing your location while you\'re clocked in and the app is in the background, allow location access "Always". While your account is active, your location history is kept for 1 year, then deleted. It is also deleted when your account is deleted.',
    [{ text: "OK" }],
  );
};

export function useLocationTracking(jobId = null, trackingEnabled = false) {
  const [location, setLocation] = useState(null);
  const [isTracking, setIsTracking] = useState(false);
  // hasPermission gates the request flow in this hook (disclosure + OS prompts run until it is true).
  // osForegroundGranted only mirrors the OS grant for the Settings status (Gate B F-2); it never skips the flow.
  const [hasPermission, setHasPermission] = useState(false);
  const [osForegroundGranted, setOsForegroundGranted] = useState(false);
  const [error, setError] = useState(null);

  // New state for manual controls
  const [manualOverride, setManualOverride] = useState(false);
  const [privacyMode, setPrivacyMode] = useState(false);
  const [batteryMode, setBatteryMode] = useState(false);
  // QA-B1: the saved settings load asynchronously. Auto-start waits for that load so a cold start with
  // Low Battery Mode saved samples at Balanced, not at the High default.
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [locationSettings, setLocationSettings] = useState({
    manualControlEnabled: false,
    privacyModeEnabled: false,
    lowBatteryMode: false,
  });

  const locationSubscription = useRef(null);
  // startLocationUpdatesAsync resolves with no value, so track "started" ourselves.
  const backgroundStarted = useRef(false);
  const startingRef = useRef(false);
  const autoRef = useRef(trackingEnabled);
  autoRef.current = trackingEnabled;
  const mountedRef = useRef(true);
  // F3: bounded retries, surfaced to the UI.
  const failuresRef = useRef(0);
  const retryTimerRef = useRef(null);
  const [retryTick, setRetryTick] = useState(0);
  const [trackingState, setTrackingState] = useState("idle"); // idle | starting | tracking | retrying | failed | paused (backgrounded, foreground-only)
  const [startFailures, setStartFailures] = useState(0);
  const [retryAt, setRetryAt] = useState(null);
  const [backgroundActive, setBackgroundActive] = useState(false);
  // Contract #44 v3: set when the server refused location (utils/locationStop). Auto-start stays
  // off until tracking is switched off and on again, so a refusal is never retried in a loop.
  const serverStopRef = useRef(null);
  // Job-less foreground sends: this hook's claim token, and the job id to resume with when the
  // foreground-only watch was paused because the app went to the background.
  const senderTokenRef = useRef({});
  const statusIdRef = useRef(null);
  if (statusIdRef.current === null) statusIdRef.current = nextLocationTrackingId();
  const pausedForBackgroundRef = useRef(null);
  const lastStartJobRef = useRef(jobId);
  // QA #38 L-3: only the live watch may send. Every watch gets a token; removing the watch (stop,
  // clock-out, background pause, server stop, unmount) or switching tracking off invalidates it, so a
  // callback the OS already queued for a removed watch sends nothing. The sample is still shown.
  const watchTokenRef = useRef(0);
  const liveWatchRef = useRef(0);
  const fromRemovedWatch = (watchToken) => watchToken !== liveWatchRef.current;
  // Play disclosure: "Not now" on the auto-start path (clock-in) is not asked again until the next
  // clock-in. Manual requests (Settings) always show the disclosure again.
  const disclosureDeclinedRef = useRef(false);
  // Device Farm vc7 fix: the background step (disclosure, notifications, background) runs once per clock-in.
  const backgroundStepDoneRef = useRef(false);
  // Clock-in: true once the disclosure was answered Continue before the foreground prompt this clock-in.
  const clockInDisclosureContinuedRef = useRef(false);
  // The user id captured when that disclosure opened ({ id } so a null id is kept); null if none was shown.
  const clockInAckUserRef = useRef(null);
  // Security #65 M-1: set when the clock-in disclosure step let this clock-in proceed.
  const clockInAckAfterContinueRef = useRef(false);
  // QA #65 M-2: true once the disclosure rule and permission flow ran for the CURRENT clock-in. It is
  // reset at clock-out, when the signed-in user changes and on sign-out, so every clock-in runs the
  // full rule whatever hasPermission says. Restarts inside one clock-in (retry, resume, battery mode)
  // do not ask again.
  const clockInFlowDoneRef = useRef(false);
  const flowUserRef = useRef(undefined);
  // Security #65 D-2: bumped on every signed-in user change. A permission flow captures it at its start
  // and aborts if it changed after any await, before any OS prompt and before tracking starts.
  const userGenRef = useRef(0);
  const flowsInFlightRef = useRef(0);
  const rerunAfterFlowRef = useRef(false);
  const flowStale = (gen, userId) => userGenRef.current !== gen || captureLocationDisclosureUserId() !== userId;

  // Load settings from storage on mount
  useEffect(() => {
    loadLocationSettings();
  }, []);

  // Gate B F-2: show the real OS grant on mount and whenever the app comes back to the foreground.
  const refreshOsGrant = async () => {
    const granted = await hasForegroundGrant();
    if (mountedRef.current) setOsForegroundGranted(granted);
  };
  useEffect(() => {
    refreshOsGrant();
  }, []);

  const loadLocationSettings = async () => {
    try {
      const settings = await AsyncStorage.getItem("locationSettings");
      if (settings) {
        const parsed = JSON.parse(settings);
        setLocationSettings(parsed);
        setManualOverride(parsed.manualControlEnabled);
        setPrivacyMode(parsed.privacyModeEnabled);
        setBatteryMode(parsed.lowBatteryMode);
      }
    } catch (error) {
      console.error("Error loading location settings:", error);
    } finally {
      // Loaded, empty or failed: the defaults are final from here on, so auto-start may go.
      if (mountedRef.current) setSettingsLoaded(true);
    }
  };

  const saveLocationSettings = async (newSettings) => {
    try {
      const updatedSettings = { ...locationSettings, ...newSettings };
      setLocationSettings(updatedSettings);
      if (isLocalWipeInProgress()) return;
      await AsyncStorage.setItem(
        "locationSettings",
        JSON.stringify(updatedSettings),
      );
    } catch (error) {
      console.error("Error saving location settings:", error);
    }
  };

  // New manual control functions
  const toggleManualControl = async (enabled) => {
    setManualOverride(enabled);
    await saveLocationSettings({ manualControlEnabled: enabled });

    if (enabled) {
      Alert.alert(
        "Manual Location Control Enabled",
        "You now have full control over GPS tracking. The timer will not automatically start/stop location tracking.",
        [{ text: "OK" }],
      );
    }
  };

  const togglePrivacyMode = async (enabled) => {
    setPrivacyMode(enabled);
    await saveLocationSettings({ privacyModeEnabled: enabled });

    if (enabled) {
      // Stop tracking immediately when privacy mode is enabled
      await stopTracking();
      Alert.alert(
        "Privacy Mode Enabled",
        "Location tracking has been paused. Your location will not be recorded until you disable privacy mode.",
        [{ text: "OK" }],
      );
    } else {
      Alert.alert(
        "Privacy Mode Disabled",
        "Location tracking will resume based on your current settings.",
        [{ text: "OK" }],
      );
    }
  };

  const toggleBatteryMode = async (enabled) => {
    setBatteryMode(enabled);
    await saveLocationSettings({ lowBatteryMode: enabled });

    if (enabled) {
      Alert.alert(
        "Low Battery Mode Enabled",
        "Location accuracy reduced to save battery. GPS will update less frequently and use lower precision.",
        [{ text: "OK" }],
      );
      // Restart tracking with new settings if currently tracking
      if (isTracking) {
        await stopTracking();
        await startTracking();
      }
    } else if (isTracking) {
      // Restart with high accuracy
      await stopTracking();
      await startTracking();
    }
  };

  // Get location tracking configuration based on battery mode
  const getLocationConfig = () => {
    if (batteryMode) {
      return {
        foreground: {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: 120000, // 2 minutes
          distanceInterval: 50, // 50 meters
        },
        background: {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: 300000, // 5 minutes
          distanceInterval: 100, // 100 meters
        },
      };
    } else {
      return {
        foreground: {
          accuracy: Location.Accuracy.High,
          timeInterval: 30000, // 30 seconds
          distanceInterval: 10, // 10 meters
        },
        background: {
          accuracy: Location.Accuracy.High,
          timeInterval: 60000, // 1 minute
          distanceInterval: 20, // 20 meters
        },
      };
    }
  };

  // Device Farm vc7 fix: clock-in asks for the minimum.
  //  - Clock-in (auto) path: whenever background location is not already granted, the existing disclosure
  //    ("Location use while you're clocked in", Not now / Continue) comes BEFORE the first location prompt,
  //    the foreground one included. Then foreground location is asked. After tracking starts, background
  //    location is requested as a separate step; the notification prompt rides with that step, once per install.
  //    "Not now" asks the OS for nothing and starts no tracking until the next clock-in (original meaning).
  //  - Settings (manual) path: unchanged order (disclosure, foreground, notifications, background).
  // A permission already granted is never requested again, and one the OS will not ask about again
  // (canAskAgain === false) is not requested either.
  const readPermission = async (getter) => {
    try {
      const res = await getter?.();
      return { status: res?.status, canAskAgain: res?.canAskAgain !== false };
    } catch {
      return { status: undefined, canAskAgain: true };
    }
  };

  // Security #65 D-3: isStale is the calling flow's user check; it runs right before the OS request, after
  // the permission read. "stale" means no OS prompt was shown.
  const ensureForegroundPermission = async (isStale = () => false) => {
    const fg = await readPermission(Location.getForegroundPermissionsAsync);
    if (isStale()) return "stale";
    if (fg.status === "granted") return "granted";
    if (fg.status === "denied" && !fg.canAskAgain) return "blocked";
    const res = await Location.requestForegroundPermissionsAsync();
    return res?.status === "granted" ? "granted" : "denied";
  };

  const alertForegroundRequired = () => {
    Alert.alert(
      "Location Permission Required",
      "This app needs location access to track your position while you're clocked in. While your account is active, your location history is kept for 1 year, then deleted. It is also deleted when your account is deleted.",
      [{ text: "OK" }],
    );
  };

  // Background step after clock-in: notifications (once), then background. The disclosure already ran
  // before the foreground prompt (requestPermissions), so it is not shown again here.
  const requestBackgroundAfterClockIn = async (startGen = userGenRef.current, startUserId = captureLocationDisclosureUserId()) => {
    // Security #65 D-2: stop this step if the signed-in user changed since tracking started.
    const stale = () => flowStale(startGen, startUserId);
    try {
      if (await hasBackgroundGrant()) {
        if (stale()) return;
        // Nothing to request; the foreground-service notice still needs notifications (once).
        await requestNotificationPermissionOnce();
        if (stale()) return;
        // Security #65 M-1: this user answered Continue on the disclosure while background was already
        // granted, so save their acknowledgement (nothing is saved without a captured user id).
        if (clockInAckAfterContinueRef.current && clockInAckUserRef.current) {
          clockInAckAfterContinueRef.current = false;
          await recordLocationDisclosureAck(clockInAckUserRef.current.id);
        }
        return;
      }
      const bg = await readPermission(Location.getBackgroundPermissionsAsync);
      if (stale()) return;
      if (bg.status === "denied" && !bg.canAskAgain) return; // permanently denied: no prompt
      if (backgroundStepDoneRef.current) return; // once per clock-in
      if (!clockInDisclosureContinuedRef.current) return; // background is never asked without the disclosure
      backgroundStepDoneRef.current = true;
      if (!autoRef.current || !mountedRef.current) return;

      const notificationResult = await requestNotificationPermissionOnce();
      if (stale()) return;

      const before = await readPermission(Location.getBackgroundPermissionsAsync);
      if (stale()) return;
      let backgroundStatus = before.status;
      if (backgroundStatus !== "granted" && !(backgroundStatus === "denied" && !before.canAskAgain)) {
        ({ status: backgroundStatus } = await Location.requestBackgroundPermissionsAsync());
      }
      if (stale()) return;
      if (clockInAckUserRef.current) await recordLocationDisclosureAck(clockInAckUserRef.current.id);
      if (backgroundStatus !== "granted") {
        alertBackgroundDenied();
      } else if (notificationResult === "denied" || notificationResult === "never_ask_again") {
        // Tracking still runs; only the notice is hidden. One honest alert per app run.
        alertNotificationsOff(notificationResult);
      }
      // "Always" granted after the foreground-only start: start the background task now (still clocked in).
      if (
        (await hasBackgroundGrant()) &&
        !stale() &&
        autoRef.current &&
        mountedRef.current &&
        !backgroundStarted.current &&
        !privacyMode &&
        !isAppBackgrounded()
      ) {
        try {
          await startBackgroundUpdates();
        } catch (error) {
          console.error("Error starting background location:", error?.message || error);
        }
      }
    } catch (error) {
      console.error("Error requesting background location permission:", error?.message || error);
    }
  };

  // Request location permissions
  const requestPermissions = async () => {
    try {
      if (autoRef.current) {
        // Clock-in: disclosure first. Security #65 (Grokbot ruling): the disclosure shows when EITHER
        // (a) the current user has not acknowledged it (and always with no signed-in user id, Security
        // #53 L-1), OR (b) an OS location prompt is about to follow (foreground or background not granted
        // and Android can still prompt; background is only asked once foreground is granted). It is
        // skipped only when THIS user acknowledged it AND no OS location prompt will follow.
        clockInDisclosureContinuedRef.current = false;
        clockInAckUserRef.current = null;
        clockInAckAfterContinueRef.current = false;
        const flowGen = userGenRef.current;
        const ackUserId = captureLocationDisclosureUserId();
        const stale = () => flowStale(flowGen, ackUserId);
        flowsInFlightRef.current += 1;
        try {
          const fgNow = await readPermission(Location.getForegroundPermissionsAsync);
          if (stale()) return false;
          const bgNow = await readPermission(Location.getBackgroundPermissionsAsync);
          if (stale()) return false;
          const fgPromptFollows = fgNow.status !== "granted" && fgNow.canAskAgain;
          const bgPromptFollows =
            bgNow.status !== "granted" && bgNow.canAskAgain && !(fgNow.status !== "granted" && !fgNow.canAskAgain);
          const osPromptFollows = fgPromptFollows || bgPromptFollows;
          // An unreadable acknowledgement counts as not acknowledged (fails toward showing).
          const acked = ackUserId !== null && (await hasLocationDisclosureAck(ackUserId));
          if (stale()) return false;
          if (!acked || osPromptFollows) {
            // Play background-location policy: the in-app disclosure comes before any OS location prompt.
            // Security #53 N-2: the ack is saved for the user who was current when the dialog opened.
            // ensureLocationDisclosure() skips for an acknowledged user whose foreground grant is held; when
            // an OS prompt still follows (background), show the disclosure directly instead.
            const proceed =
              acked && fgNow.status === "granted" ? await showLocationDisclosure() : await ensureLocationDisclosure();
            // Security #65 D-2: the user changed while the disclosure was open; this answer is not the new
            // user's, so nothing is tracked for them. A Continue still records the acknowledgement for the
            // user the dialog was opened for (Security #53 N-2), never for the new user.
            if (stale()) {
              if (proceed) await recordLocationDisclosureAck(ackUserId);
              return false;
            }
            if (!proceed) {
              disclosureDeclinedRef.current = true;
              return false; // "Not now": the OS is asked for nothing and tracking does not start
            }
            disclosureDeclinedRef.current = false;
            clockInDisclosureContinuedRef.current = true;
            clockInAckUserRef.current = { id: ackUserId };
            clockInAckAfterContinueRef.current = true;
          }
          const fg = await ensureForegroundPermission(stale);
          if (fg === "stale" || stale()) return false;
          if (fg !== "granted") {
            if (fg === "denied") alertForegroundRequired();
            return false;
          }
          setHasPermission(true);
          setOsForegroundGranted(true);
          return true;
        } finally {
          flowsInFlightRef.current -= 1;
          if (flowsInFlightRef.current === 0 && rerunAfterFlowRef.current) {
            rerunAfterFlowRef.current = false;
            if (mountedRef.current) setRetryTick((t) => t + 1);
          }
        }
      }

      // Settings (manual): Play background-location policy, the in-app disclosure comes before any OS prompt.
      // Security #65 D-1 (Grokbot ruling): Settings follows the same rule as clock-in. The disclosure shows
      // when EITHER this user has not acknowledged it (always with no user id) OR an OS location prompt is
      // about to follow. No exemption for Settings.
      const flowGen = userGenRef.current;
      const ackUserId = captureLocationDisclosureUserId();
      const stale = () => flowStale(flowGen, ackUserId);
      flowsInFlightRef.current += 1;
      try {
      const fgNow = await readPermission(Location.getForegroundPermissionsAsync);
      if (stale()) return false;
      const bgNow = await readPermission(Location.getBackgroundPermissionsAsync);
      if (stale()) return false;
      const fgPromptFollows = fgNow.status !== "granted" && fgNow.canAskAgain;
      const bgPromptFollows =
        bgNow.status !== "granted" && bgNow.canAskAgain && !(fgNow.status !== "granted" && !fgNow.canAskAgain);
      const osPromptFollows = fgPromptFollows || bgPromptFollows;
      const acked = ackUserId !== null && (await hasLocationDisclosureAck(ackUserId));
      if (stale()) return false;
      if (!acked || osPromptFollows) {
        // Security #53 N-2: the ack is saved for the user who was current when the dialog opened.
        const proceed =
          acked && fgNow.status === "granted" ? await showLocationDisclosure() : await ensureLocationDisclosure();
        // Security #65 D-4: the user changed while the disclosure was open. A Continue records the
        // acknowledgement for the user the dialog was opened for (Security #53 N-2), never the new user,
        // and nothing goes on for the new user. Same as clock-in.
        if (stale()) {
          if (proceed) await recordLocationDisclosureAck(ackUserId);
          return false;
        }
        if (!proceed) {
          disclosureDeclinedRef.current = true;
          return false;
        }
        disclosureDeclinedRef.current = false;
      }
      const fg = await ensureForegroundPermission(stale);
      if (fg === "stale" || stale()) return false;
      if (fg !== "granted") {
        alertForegroundRequired();
        return false;
      }

      // Gate B F-1 (Android 13+): the foreground-service notice needs POST_NOTIFICATIONS.
      // Security #65 N-1: Settings also respects the once-per-install notification flag.
      const notificationResult = await requestNotificationPermissionOnce();
      if (stale()) return false;

      const before = await readPermission(Location.getBackgroundPermissionsAsync);
      if (stale()) return false; // Security #65 D-3: check right before the background OS request
      let backgroundStatus = before.status;
      if (backgroundStatus !== "granted" && !(backgroundStatus === "denied" && !before.canAskAgain)) {
        ({ status: backgroundStatus } = await Location.requestBackgroundPermissionsAsync());
      }
      if (stale()) return false;
      // Security L-1 / QA I-1: both OS prompts have now been requested after the disclosure, so this
      // user is not shown it again on the next clock-in. Never throws.
      await recordLocationDisclosureAck(ackUserId);
      if (backgroundStatus !== "granted") {
        alertBackgroundDenied();
      } else if (notificationResult === "denied" || notificationResult === "never_ask_again") {
        // Tracking still runs; only the notice is hidden. One honest alert per app run.
        alertNotificationsOff(notificationResult);
      }

      if (stale()) return false;
      setHasPermission(true);
      setOsForegroundGranted(true);
      return true;
      } finally {
        flowsInFlightRef.current -= 1;
        if (flowsInFlightRef.current === 0 && rerunAfterFlowRef.current) {
          rerunAfterFlowRef.current = false;
          if (mountedRef.current) setRetryTick((t) => t + 1);
        }
      }
    } catch (error) {
      console.error("Error requesting location permissions:", error);
      setError("Failed to get location permissions");
      return false;
    }
  };

  // Get current location once
  const getCurrentLocation = async () => {
    if (privacyMode) {
      console.log("Privacy mode enabled - skipping location request");
      return null;
    }

    if (!hasPermission) {
      const granted = await requestPermissions();
      if (!granted) return null;
    }

    try {
      const config = getLocationConfig();
      const location = await Location.getCurrentPositionAsync({
        accuracy: config.foreground.accuracy,
      });

      setLocation(location);

      // Send location to server if job is active
      if (jobId) {
        await sendLocationUpdate(location.coords, jobId, location.timestamp);
      }

      return location;
    } catch (error) {
      console.error("Error getting current location:", error);
      setError("Failed to get current location");
      return null;
    }
  };

  // Send location update to server. QA F3: through the same saved-batch buffer as the background task, so a
  // failed send is kept (stable Idempotency-Key, owner bound, retried on a later send or wake) instead of being
  // lost, and the fix2 owner / epoch / wipe-gate guards apply. The point carries the time it was sampled.
  const sendLocationUpdate = async (coords, currentJobId = jobId, sampledAt = null) => {
    try {
      const locationData = {
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: coords.accuracy,
        jobId: currentJobId,
        batteryMode: toBatteryMode(batteryMode), // contract string, never a bool
        timestamp: new Date(Number.isFinite(sampledAt) ? sampledAt : Date.now()).toISOString(),
      };

      // Contract #44 v3: one-point batch on /v1/location-batches (the legacy /v1/location
      // is not used). The buffer saves it with its Idempotency-Key before the first send.
      const res = await sendLocationPoints([locationData], { api: v1 });

      if (res.stopped) {
        await stopLocationForRefusal(res.stopped);
      }
    } catch (error) {
      console.error("Error sending location update:", error?.message || error);
    }
  };

  const clearRetryTimer = () => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    setRetryAt(null);
  };

  // Always safe to call: removes the foreground watch and stops the background task
  // (if it was started). Used on stop, on a failed start, and on unmount.
  const cleanupTracking = async () => {
    liveWatchRef.current = 0; // QA #38 L-3: a queued callback of this watch no longer sends
    if (locationSubscription.current) {
      try {
        locationSubscription.current.remove();
      } catch {
        // already removed
      }
      locationSubscription.current = null;
    }
    releaseForegroundSender(senderTokenRef.current);
    if (backgroundStarted.current) {
      backgroundStarted.current = false;
      try {
        await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
      } catch {
        // task already stopped
      }
    }
    if (mountedRef.current) setBackgroundActive(false);
  };

  // A failed start leaves nothing running (no leaked foreground watch), counts the
  // failure, and either schedules one backed-off retry or gives up and says so.
  const handleStartFailure = async () => {
    await cleanupTracking();
    if (!mountedRef.current) return;
    setIsTracking(false);
    failuresRef.current += 1;
    setStartFailures(failuresRef.current);
    if (!autoRef.current) {
      // Manual start (Settings): no automatic retry, just say it failed.
      setTrackingState("failed");
      setError("Failed to start location tracking");
      return;
    }
    if (hasGivenUp(failuresRef.current)) {
      setTrackingState("failed");
      setError(
        "Location tracking could not start. Open Settings to retry or check location permissions.",
      );
      return;
    }
    const delay = startBackoffMs(failuresRef.current);
    setTrackingState("retrying");
    setError("Failed to start location tracking. Retrying shortly.");
    setRetryAt(Date.now() + delay);
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      setRetryAt(null);
      if (mountedRef.current) setRetryTick((t) => t + 1);
    }, delay);
  };

  // Background collection with the "Always" grant and a task defined at module scope
  // (src/tasks/backgroundLocationTask.js). Options unchanged.
  const startBackgroundUpdates = async (config = getLocationConfig()) => {
    if (!TaskManager.isTaskDefined(BACKGROUND_LOCATION_TASK)) {
      throw new Error("Background location task is not defined");
    }
    await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
      accuracy: config.background.accuracy,
      timeInterval: config.background.timeInterval,
      distanceInterval: config.background.distanceInterval,
      showsBackgroundLocationIndicator: true,
      pausesUpdatesAutomatically: false,
      // Android: a foreground service keeps collection alive in the background.
      foregroundService: {
        notificationTitle: "PRISM+ Technician",
        notificationBody: "Sharing your location while you are clocked in.",
        notificationColor: "#1F2937",
      },
    });
    backgroundStarted.current = true;
    if (mountedRef.current) setBackgroundActive(true);
  };

  // Start continuous location tracking
  const startTracking = async (currentJobId = jobId) => {
    if (isTracking || privacyMode || startingRef.current) return;

    // Foreground-only permission: no sampling while the app is in the background. Resume when it
    // comes back (AppState listener below). With the "Always" grant, start as before.
    if (isAppBackgrounded() && !(await hasBackgroundGrant())) {
      pausedForBackgroundRef.current = { jobId: currentJobId };
      if (mountedRef.current) setTrackingState("paused");
      return;
    }
    // Security #65 D-2: the signed-in user this start belongs to.
    const startGen = userGenRef.current;
    const startUserId = captureLocationDisclosureUserId();
    const startStale = () => autoRef.current && flowStale(startGen, startUserId);

    // QA #65 M-2: on the clock-in path the disclosure rule runs on every clock-in, not only while
    // hasPermission is false (it never went back to false, and the tabs layout stays mounted).
    if (autoRef.current ? !clockInFlowDoneRef.current : !hasPermission) {
      const granted = await requestPermissions();
      if (!granted) {
        setTrackingState("idle");
        return;
      }
      // Security #65 D-2: the user changed during the flow; do not mark it done or track for the new user.
      if (startStale()) {
        setTrackingState("idle");
        return;
      }
      if (autoRef.current) clockInFlowDoneRef.current = true;
    }
    if (startStale()) {
      setTrackingState("idle");
      return;
    }

    startingRef.current = true;
    let startedOk = false;
    lastStartJobRef.current = currentJobId;
    setTrackingState("starting");
    try {
      setError(null);

      const config = getLocationConfig();

      // Start location subscription for real-time updates
      const watchToken = ++watchTokenRef.current;
      liveWatchRef.current = watchToken;
      locationSubscription.current = await Location.watchPositionAsync(
        {
          accuracy: config.foreground.accuracy,
          timeInterval: config.foreground.timeInterval,
          distanceInterval: config.foreground.distanceInterval,
        },
        (newLocation) => {
          setLocation(newLocation);

          // QA #38 L-3: drop a point from a watch that was removed (stop, clock-out, background pause,
          // server stop, unmount). Same guard for the job-bound branch. The Settings hook is created
          // with trackingEnabled false and started by hand, so the live watch, not the prop, decides.
          if (fromRemovedWatch(watchToken)) return;
          // Security #65 D-2: nothing is sent for a start whose signed-in user has changed.
          if (startStale()) return;

          // Send location update to server
          if (currentJobId) {
            sendLocationUpdate(newLocation.coords, currentJobId, newLocation.timestamp);
          } else if (
            // No job: send while the app is open. When the background task runs it already
            // delivers these points, so the foreground watch does not send them twice.
            !backgroundStarted.current &&
            !isAppBackgrounded() &&
            claimForegroundSender(senderTokenRef.current)
          ) {
            sendLocationUpdate(newLocation.coords, null, newLocation.timestamp);
          }
        },
      );
      // Security #65 D-2: the user changed while the watch was starting.
      if (startStale()) {
        await cleanupTracking();
        if (mountedRef.current) setTrackingState("idle");
        return;
      }

      // Background collection needs the "Always" grant and a task defined at module
      // scope (src/tasks/backgroundLocationTask.js). Without the grant, track in the
      // foreground only; any other failure to start the task is a failed start.
      const bgGranted = await hasBackgroundGrant();
      if (bgGranted) {
        await startBackgroundUpdates(config);
      }
      // Security #65 D-2: the user changed while tracking was starting; stop what was started.
      if (startStale()) {
        await cleanupTracking();
        if (mountedRef.current) setTrackingState("idle");
        return;
      }

      if (!mountedRef.current) {
        await cleanupTracking();
        return;
      }
      failuresRef.current = 0;
      setStartFailures(0);
      clearRetryTimer();
      setBackgroundActive(backgroundStarted.current);
      setIsTracking(true);
      setTrackingState("tracking");
      startedOk = true;
    } catch (error) {
      console.error("Error starting location tracking:", error?.message || error);
      await handleStartFailure();
    } finally {
      startingRef.current = false;
    }
    // Device Farm vc7 fix: background location is asked separately, after clock-in tracking started.
    if (startedOk && autoRef.current && mountedRef.current && !startStale()) {
      await requestBackgroundAfterClockIn(startGen, startUserId);
    }
  };

  // QA #65 M-2: when the signed-in user id changes (including sign-out), forget the permission and
  // disclosure state of the previous user, so the next start runs the full disclosure rule for the new one.
  const signedInUserId = useAuthStore((s) => {
    const id = s?.user?.id;
    return id === null || id === undefined || id === "" ? null : String(id);
  });
  useEffect(() => {
    if (flowUserRef.current === undefined) {
      flowUserRef.current = signedInUserId;
      return;
    }
    if (flowUserRef.current === signedInUserId) return;
    flowUserRef.current = signedInUserId;
    // Security #65 D-2: invalidate any permission flow still in progress for the previous user.
    userGenRef.current += 1;
    clockInFlowDoneRef.current = false;
    disclosureDeclinedRef.current = false;
    backgroundStepDoneRef.current = false;
    clockInDisclosureContinuedRef.current = false;
    clockInAckUserRef.current = null;
    clockInAckAfterContinueRef.current = false;
    setHasPermission(false);
    if (!autoRef.current) return; // Settings (manual) hook: nothing is auto-tracked
    // Security #65 D-2: if the previous user is being tracked (or a start is under way), stop the
    // foreground watch and background updates, then let the auto-start effect run the disclosure rule
    // for the new user. If a flow is still in progress, it re-runs once that flow has returned.
    pausedForBackgroundRef.current = null;
    const wasActive =
      !!locationSubscription.current || backgroundStarted.current || startingRef.current;
    const finish = () => {
      if (!mountedRef.current) return;
      setIsTracking(false);
      setTrackingState("idle");
      if (flowsInFlightRef.current > 0) rerunAfterFlowRef.current = true;
      else setRetryTick((t) => t + 1);
    };
    if (wasActive) {
      cleanupTracking().catch(() => {}).finally(finish);
    } else {
      finish();
    }
  }, [signedInUserId]);

  // User-initiated retry after the app gave up.
  const retryTracking = useCallback(async () => {
    serverStopRef.current = null;
    failuresRef.current = 0;
    setStartFailures(0);
    clearRetryTimer();
    setError(null);
    setTrackingState("idle");
    setRetryTick((t) => t + 1);
  }, []);

  // Stop location tracking
  const stopTracking = async () => {
    pausedForBackgroundRef.current = null;
    if (!isTracking && !locationSubscription.current && !backgroundStarted.current) return;

    try {
      await cleanupTracking();
      setIsTracking(false);
      setTrackingState("idle");
    } catch (error) {
      console.error("Error stopping location tracking:", error);
    }
  };

  // Auto-start/stop with manual override and privacy mode. Starts are bounded:
  // MAX_START_ATTEMPTS with backoff, then "failed" until retryTracking() or until
  // tracking is turned off and on again (clock out, clock in).
  useEffect(() => {
    // Don't auto-control if manual override is enabled or privacy mode is on
    if (manualOverride || privacyMode) {
      return;
    }

    if (!trackingEnabled) {
      serverStopRef.current = null;
      disclosureDeclinedRef.current = false; // the next clock-in shows the disclosure again
      backgroundStepDoneRef.current = false; // the next clock-in may run the background step again
      clockInFlowDoneRef.current = false; // QA #65 M-2: the next clock-in runs the disclosure rule again
      pausedForBackgroundRef.current = null; // clocked out while backgrounded: nothing to resume
      failuresRef.current = 0;
      setStartFailures(0);
      clearRetryTimer();
      if (isTracking) stopTracking();
      else setTrackingState("idle");
      return;
    }
    if (!settingsLoaded) return; // QA-B1: wait for the saved Low Battery Mode before the first start
    if (isTracking || startingRef.current) return;
    if (hasGivenUp(failuresRef.current)) return;
    if (serverStopRef.current) return; // the server refused location: no auto-restart
    if (retryTimerRef.current) return; // waiting out the backoff
    if (disclosureDeclinedRef.current) return; // "Not now" on the disclosure: wait for the next clock-in
    startTracking();
  }, [trackingEnabled, isTracking, manualOverride, privacyMode, retryTick, settingsLoaded]);

  // A server refusal (from this hook, another mounted hook or the background task) stops the
  // foreground watch too.
  useEffect(
    () =>
      subscribeLocationStop((reason) => {
        serverStopRef.current = reason;
        clearRetryTimer();
        cleanupTracking()
          .catch(() => {})
          .finally(() => {
            if (!mountedRef.current) return;
            setIsTracking(false);
            setTrackingState("idle");
            setError(STOP_MESSAGES[reason] || "Location sharing stopped.");
          });
      }),
    [],
  );

  // Going to the background with foreground-only permission removes the watch (nothing is
  // sampled or sent); coming back to the foreground starts it again. With the background task
  // running, nothing changes here. Clock-in gating, server stops and privacy mode still apply.
  const appStateHandlerRef = useRef(null);
  appStateHandlerRef.current = async (next) => {
    if (next === "active") refreshOsGrant();
    if (next === "background") {
      if (!locationSubscription.current || backgroundStarted.current) return;
      pausedForBackgroundRef.current = { jobId: lastStartJobRef.current };
      await cleanupTracking();
      if (!mountedRef.current) return;
      setIsTracking(false);
      setTrackingState("paused");
      return;
    }
    if (next === "active" && pausedForBackgroundRef.current) {
      const { jobId: resumeJobId } = pausedForBackgroundRef.current;
      pausedForBackgroundRef.current = null;
      if (!mountedRef.current) return;
      if (serverStopRef.current || privacyMode) {
        setTrackingState("idle");
        return;
      }
      // Auto mode: only while tracking is still enabled (clocked in + gpsTracking).
      if (autoRef.current && !manualOverride) {
        setTrackingState("idle");
        setRetryTick((t) => t + 1); // the auto-start effect re-runs its gates and starts
        return;
      }
      await startTracking(resumeJobId === undefined ? jobId : resumeJobId);
    }
  };
  useEffect(() => {
    const sub = AppState.addEventListener?.("change", (next) => {
      Promise.resolve(appStateHandlerRef.current?.(next)).catch(() => {});
    });
    return () => sub?.remove?.();
  }, []);

  // QA Gate B F-6: publish whether this hook is collecting location, so other screens (Settings) can show it.
  useEffect(() => {
    setLocationTrackingActive(statusIdRef.current, isTracking);
  }, [isTracking]);

  // Cleanup on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearLocationTrackingActive(statusIdRef.current);
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      cleanupTracking().catch(() => {});
    };
  }, []);

  return {
    location,
    isTracking,
    hasPermission: hasPermission || osForegroundGranted,
    error,
    // F3: start state, surfaced so the UI can show it
    trackingState,
    startFailures,
    maxStartAttempts: MAX_START_ATTEMPTS,
    retryAt,
    backgroundActive,
    retryTracking,
    // New control states
    manualOverride,
    privacyMode,
    batteryMode,
    locationSettings,
    // Existing functions
    requestPermissions,
    getCurrentLocation,
    startTracking,
    stopTracking,
    // New control functions
    toggleManualControl,
    togglePrivacyMode,
    toggleBatteryMode,
    // Additional info
    getLocationConfig,
  };
}
