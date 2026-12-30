import { useState, useEffect, useRef } from "react";
import { putUpload } from "@/api/uploadPut";
import { convertToJpeg } from "@/utils/photoPrep";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Alert, AppState } from "react-native";
import { v1, isChecklistReadOnlyRefusal } from "@/api/v1";
import {
  createOperation,
  ensureKeys,
  processQueue,
  coalesceChecklistOps,
  ownerFromProfile,
  dropRetiredOps,
  isRetiredOp,
  OWNER_MISMATCH,
  RETIRED_ROUTE,
  MAX_RETRY_AFTER_MS,
} from "@/api/offlineQueue";
import { getSessionEpoch, onSessionReset } from "@/utils/sessionReset";
import { apiClient } from "@/api";
import {
  OFFLINE_STORAGE_KEYS,
  clearOfflineStorage,
  clearCachedStorage,
  armLegacyQueueNotice,
  readLegacyQueueNotice,
  dismissLegacyQueueNotice,
} from "@/api/offlineStorage";
import { isLocalWipeInProgress, onLocalWipeBegin } from "@/utils/wipeGate";
import { isDeletionPending } from "@/utils/pendingDeletion";
import {
  mutateStoredOps,
  mergeAfterReplay,
  onQueueChange,
  tryBeginReplay,
  endReplay,
  issuesFromDropped,
  recordSyncIssues,
  readSyncIssues,
  dismissSyncIssue as dismissStoredSyncIssue,
  SYNC_FAILED_MESSAGE,
} from "@/api/offlineQueueStore";
import { setNetworkReachable, onNetworkChange, isProbablyOnline } from "@/utils/networkState";
import { offlineStatusQueueEnabled } from "@/utils/featureLocks";
import { enqueueStatusAction, replayStatusQueue } from "@/utils/statusQueue";
import {
  writeSignatureFile,
  deleteSignatureFile,
  signatureFileExists,
  blobFromFileUri,
  LocalFileError,
} from "@/utils/signatureFile";
import { refreshServerState, notifyServerRefresh } from "@/utils/syncRefresh";
import { queryClient } from "@/utils/queryClient";
import { clearImageCaches } from "@/utils/imageCache";
import { recordPhotoQueueOutcomes } from "@/utils/photoQueueOutcomes";
import { currentOwner } from "@/utils/sessionOwner";
import { deleteStagedPhotoFiles } from "@/hooks/usePhotoCapture";



// F2/F6: signed-in owner including the API origin. Shared helper (QA PR #85 M-3).

// Local files of ops dropped for belonging to another user. App-owned files only.
async function discardFiles(ops) {
  try {
    const { deleteFilesForOps } = require("@/utils/wipeLocalData");
    await deleteFilesForOps(ops);
  } catch {
    // best-effort
  }
}

export function useOfflineSync() {
  const [isOnline, setIsOnline] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [pendingOperations, setPendingOperations] = useState([]);
  const [syncError, setSyncError] = useState(null);
  // M1: one-time, non-blocking info notice (not an error).
  const [syncNotice, setSyncNotice] = useState(null);
  // Jobs whose queued checklist write the server refused for good (409 JOB_CLOSED, or 403 for a
  // view-only role). The op is already dropped; the job screen shows that checklist read-only.
  const [readOnlyChecklistJobIds, setReadOnlyChecklistJobIds] = useState([]);
  const [lastSyncTime, setLastSyncTime] = useState(null);
  // Offline-first: writes the server refused for good (conflict, 403, 404, 422, gave up), per owner.
  const [syncIssues, setSyncIssues] = useState([]);

  const syncTimeoutRef = useRef(null);
  const connectivityCheckRef = useRef(null);
  const onlineRef = useRef(true);
  const opsRef = useRef([]);
  const syncingRef = useRef(false);

  // Storage keys for offline data
  const STORAGE_KEYS = OFFLINE_STORAGE_KEYS;

  // Initialize offline sync on mount
  useEffect(() => {
    initializeOfflineSync();
    startConnectivityMonitoring();
    // MQA-21: once the stored queue is loaded, push anything left in it without waiting for Sync Now.
    loadPendingOperations().then(() => autoSyncPending());
    loadLastSyncTime();
    readSyncIssues(currentOwner()).then(setSyncIssues).catch(() => {});
    // Every instance sees every change to the stored queue (queued here or in another instance).
    const stopQueueWatch = onQueueChange((ops) => {
      opsRef.current = ops;
      setPendingOperations(ops);
    });
    // Any instance (or request) that sees the API come back starts a replay here.
    const stopNetWatch = onNetworkChange((net, { cameOnline }) => {
      onlineRef.current = net.online !== false;
      setIsOnline(net.online !== false);
      if (cameOnline) passiveSyncWhenOnline();
    });
    // MQA-21: returning to the app re-checks the connection and pushes anything pending.
    const appStateSub = AppState.addEventListener?.("change", (next) => {
      if (next === "active") autoSyncPending();
    });
    // M1: show a pending one-time notice (older-version queue cleared) on this instance too.
    readLegacyQueueNotice().then((text) => {
      if (text) setSyncNotice(text);
    });

    const stopWrites = onLocalWipeBegin(() => {
      if (syncTimeoutRef.current) {
        clearTimeout(syncTimeoutRef.current);
        syncTimeoutRef.current = null;
      }
      if (connectivityCheckRef.current) {
        clearInterval(connectivityCheckRef.current);
        connectivityCheckRef.current = null;
      }
    });

    // F2: sign-out cleared the stored queue; drop this instance's in-memory copy so a
    // later persistOps can't write the previous user's ops back.
    const stopOnSignOut = onSessionReset(({ clearedQueue }) => {
      if (syncTimeoutRef.current) {
        clearTimeout(syncTimeoutRef.current);
        syncTimeoutRef.current = null;
      }
      if (clearedQueue) {
        opsRef.current = [];
        setPendingOperations([]);
        setLastSyncTime(null);
        setSyncError(null);
        setReadOnlyChecklistJobIds([]);
        setSyncIssues([]);
      }
    });

    return () => {
      stopQueueWatch();
      stopNetWatch();
      appStateSub?.remove?.();
      stopWrites();
      stopOnSignOut();
      if (syncTimeoutRef.current) {
        clearTimeout(syncTimeoutRef.current);
      }
      if (connectivityCheckRef.current) {
        clearInterval(connectivityCheckRef.current);
      }
    };
  }, []);

  const initializeOfflineSync = async () => {
    try {
      // Check initial connectivity
      await checkConnectivity();
    } catch (error) {
      console.error("Error initializing offline sync:", error);
    }
  };

  const applyReachable = (reachable) => {
    const wasOffline = !onlineRef.current;
    onlineRef.current = reachable;
    setIsOnline(reachable);
    setNetworkReachable(reachable);
    if (wasOffline && reachable) {
      passiveSyncWhenOnline();
    } else if (reachable && opsRef.current.length > 0) {
      // MQA-21: online with work waiting (for example queued earlier, or backed off): push it
      // without waiting for Sync Now. Items still in backoff are left for their retry timer.
      passiveSyncWhenOnline();
    }
    return reachable;
  };

  // Connectivity probe: HEAD /v1/me. Any answer below 500 (including 401) means
  // the server is reachable; a network error or 5xx means offline.
  // MQA-21: one failed or slow probe (timeout, a dropped request while switching networks)
  // no longer flips the app to "Offline" while it is online. A single no-answer keeps the
  // previous state; only two probes in a row with no answer mark the device offline.
  // A 5xx still marks offline straight away, as before.
  const probeFailuresRef = useRef(0);
  const checkConnectivity = async () => {
    let response;
    try {
      response = await v1.headMe(5000);
    } catch (error) {
      response = { status: 0 };
    }
    const status = response && typeof response.status === "number" ? response.status : 0;
    if (status > 0 && status < 500) {
      probeFailuresRef.current = 0;
      return applyReachable(true);
    }
    if (status >= 500) {
      probeFailuresRef.current = 0;
      return applyReachable(false);
    }
    probeFailuresRef.current += 1;
    if (probeFailuresRef.current >= OFFLINE_PROBE_FAILURES) {
      return applyReachable(false);
    }
    return onlineRef.current;
  };

  // QA #74 H-1: a passive (automatic) sync must not be the thing that drops legacy pre-owner-binding
  // items. When every queued item is owner-less, automatic triggers leave the queue alone; an explicit
  // sync (Sync Now, a syncWhenOnline call, or queueing new work) still drops them, unsent, as before.
  const passiveSyncWhenOnline = () => {
    const ops = opsRef.current || [];
    if (ops.length > 0 && ops.every((op) => !ownerFromProfile(op?.owner))) return undefined;
    return syncWhenOnline();
  };

  // MQA-21: automatic sync trigger (app start, foreground resume, periodic check).
  // Probes the connection; when the API answers, drains pending items automatically.
  const autoSyncPending = async () => {
    if (isLocalWipeInProgress()) return;
    await checkConnectivity();
  };

  const startConnectivityMonitoring = () => {
    // Check connectivity every 30 seconds
    connectivityCheckRef.current = setInterval(() => {
      checkConnectivity();
    }, 30000);
  };

  // Read-modify-write of the STORED queue under the shared lock (offlineQueueStore). Never writes an
  // in-memory snapshot over ops another instance queued meanwhile.
  const mutateOps = async (fn) => {
    if (isLocalWipeInProgress()) return null;
    const next = await mutateStoredOps(fn);
    if (next) {
      opsRef.current = next;
      setPendingOperations(next);
    }
    return next;
  };

  const loadPendingOperations = async () => {
    try {
      const stored = await AsyncStorage.getItem(
        STORAGE_KEYS.PENDING_OPERATIONS,
      );
      if (stored) {
        // Items queued before /v1 have no Idempotency-Key; ensureKeys adds one.
        // Ops for routes that are no longer served (time-tracking, service-report / invoice POST) are
        // dropped unsent; nothing creates them any more.
        const parsed = JSON.parse(stored);
        const { kept, retired } = dropRetiredOps(parsed);
        const operations = ensureKeys(kept);
        // QA #36 I2: while an account deletion may be pending, sign-out keeps everything on the device, so the
        // load must not rewrite the stored queue either. Safe to skip: a retired op is never sent (processQueue
        // drops it unsent) and is not counted as unsynced work, so it only waits in storage until the next
        // normal write. Memory still holds the filtered list so the screen is right.
        // Only a load that WOULD purge (a retired op, or a stored value that is not a list) is held back; a plain
        // load still persists as before.
        const wouldPurge = retired > 0 || !Array.isArray(parsed);
        let deletionPending = false;
        if (wouldPurge) {
          try {
            deletionPending = await isDeletionPending();
          } catch {
            deletionPending = true; // cannot tell: leave the data alone
          }
        }
        if (deletionPending) {
          if (!isLocalWipeInProgress()) {
            opsRef.current = operations;
            setPendingOperations(operations);
          }
          if (typeof __DEV__ !== "undefined" && __DEV__) {
            console.log(`[offlineSync] purge of ${retired} retired queued op(s) skipped: an account deletion may be pending`);
          }
          return;
        }
        await mutateOps((cur) => ensureKeys(dropRetiredOps(cur).kept));
        if (retired > 0) {
          console.info(`[offlineSync] dropped ${retired} queued op(s) for retired routes`);
          if (typeof __DEV__ !== "undefined" && __DEV__) {
            // QA #36 info: dev-only breakdown by op type. Counts only: no ids, no data, no user information.
            const byType = {};
            for (const op of Array.isArray(parsed) ? parsed : []) {
              if (isRetiredOp(op)) byType[String(op.type)] = (byType[String(op.type)] || 0) + 1;
            }
            console.log(`[offlineSync] purge dropped ${retired} retired queued op(s): ${JSON.stringify(byType)}`);
          }
        }
      }
    } catch (error) {
      console.error("Error loading pending operations:", error);
    }
  };

  const loadLastSyncTime = async () => {
    try {
      const stored = await AsyncStorage.getItem(STORAGE_KEYS.LAST_SYNC_TIME);
      if (stored) {
        setLastSyncTime(new Date(stored));
      }
    } catch (error) {
      console.error("Error loading last sync time:", error);
    }
  };

  // Add operation to offline queue. The Idempotency-Key is created here and
  // stored with the item, so every replay sends the same key.
  const queueOperation = async (operation) => {
    try {
      // F2: bind the op to the creating session. No identity, no queueing.
      const owner = currentOwner();
      if (!owner) {
        throw new Error("Sign in before queueing offline work");
      }
      const newOperation = createOperation(operation, Date.now(), owner);
      await mutateOps((cur) => [...cur, newOperation]);

      if (onlineRef.current) {
        syncWhenOnline();
      }

      return newOperation.id;
    } catch (error) {
      console.error("Error queueing operation:", error);
      throw error;
    }
  };

  // Store data locally for offline access
  const cacheData = async (key, data) => {
    if (isLocalWipeInProgress()) return;
    try {
      const cacheKey = `${STORAGE_KEYS.CACHED_DATA}_${key}`;
      await AsyncStorage.setItem(
        cacheKey,
        JSON.stringify({
          data,
          timestamp: new Date().toISOString(),
        }),
      );
    } catch (error) {
      console.error("Error caching data:", error);
    }
  };

  // Get cached data for offline access
  const getCachedData = async (key) => {
    try {
      const cacheKey = `${STORAGE_KEYS.CACHED_DATA}_${key}`;
      const stored = await AsyncStorage.getItem(cacheKey);
      if (stored) {
        const cached = JSON.parse(stored);
        return cached.data;
      }
      return null;
    } catch (error) {
      console.error("Error getting cached data:", error);
      return null;
    }
  };

  const syncDeps = {
    now: () => Date.now(),
    // Queued photos keep a local file uri, read at replay time.
    // Queued signatures: prepareSignature (below) makes data.uri a cache file first, including
    // for items queued by older builds that hold a data: URL or raw base64. A data: URL is never
    // passed to fetch(): Android reports that local read as "Network request failed".
    readBlob: async (data) => {
      const source = data.uri || data.dataUrl || data.base64;
      if (typeof source !== "string" || /^(data|blob):/i.test(source) || (!data.uri && (data.dataUrl || data.base64))) {
        // Signature without a usable file (prepareSignature missing or failed): make one now.
        const raw = data.dataUrl || data.base64 || source;
        const file = await writeSignatureFile(raw);
        data.uri = file.uri;
        data.signatureFileOwned = true;
      }
      return blobFromFileUri(data.uri || source);
    },
    // Ensures a queued signature has a readable cache file. Keeps the data URL until the upload
    // is confirmed, so a cache eviction between runs can be repaired on the next run.
    prepareSignature: async (data) => {
      if (data.uri && !/^(data|blob):/i.test(data.uri) && (await signatureFileExists(data.uri))) return data.uri;
      const raw = data.dataUrl || data.base64 || (typeof data.uri === "string" && /^data:/i.test(data.uri) ? data.uri : null);
      // QA L-1: no data URL / base64 and the cache file is gone: unrecoverable, drop it
      // (422 -> dropped with a sync issue) instead of retrying forever.
      if (!raw) throw new LocalFileError("Queued signature file is missing", { invalid: true });
      const file = await writeSignatureFile(raw);
      data.uri = file.uri;
      data.signatureFileOwned = true;
      return file.uri;
    },
    // Bearer goes only to our own API host, never to presigned S3 URLs.
    put: (url, init) => putUpload(url, init),
    convertToJpeg: (uri) => convertToJpeg(uri),
  };

  // Replay due items. 401 forces sign-out and discards the queue; 404/409/422
  // and other 4xx are dropped; 429, 5xx and network errors back off and retry
  // with the same Idempotency-Key.
  const syncWhenOnline = async ({ manual = false } = {}) => {
    if (isLocalWipeInProgress()) return;
    if (!onlineRef.current || syncingRef.current) return;
    if (opsRef.current.length === 0) {
      await replayStatusQueueNow(new Set());
      return;
    }
    // F2: replay only under a known session, and never write back after a sign-out.
    const session = currentOwner();
    if (!session) return;
    const epoch = getSessionEpoch();
    // One replay at a time across every instance.
    if (!tryBeginReplay()) return;
    syncingRef.current = true;
    setIsSyncing(true);
    setSyncError(null);
    const snapshot = opsRef.current;

    try {
      const { remaining, dropped, done, signedOut, parked = [], rateLimited = false } = await processQueue({
        ops: snapshot,
        api: v1,
        deps: syncDeps,
        session,
        ignoreBackoff: manual === true,
      });
      // Signature cache files: delete after the upload is confirmed (done) or the item is dropped
      // for good; keep them while the item is still queued.
      for (const { op } of [...done, ...dropped]) {
        if (op?.type === "signature_upload" && op.data?.signatureFileOwned && op.data?.uri) {
          await deleteSignatureFile(op.data.uri);
        }
      }
      // vc16: remember which queued photos uploaded / were refused, for the job screen thumbnails.
      recordPhotoQueueOutcomes(done, dropped);
      // QA PR #85 M-2: vc16 sends every photo through the queue, so once a queued photo uploaded
      // (done) or was dropped for good (refused, gave up, signed out, owner mismatch) its staged
      // JPEG is no longer needed. Delete it after the queue below no longer references it.
      // Owner-mismatch drops (another user's or legacy owner-less ops) are excluded: their files are
      // already discarded once by discardFiles(foreign) below.
      const finishedPhotoUris = [
        ...done,
        ...dropped.filter((entry) => !(entry && entry.reason === OWNER_MISMATCH)),
      ]
        .map((entry) => (entry && entry.op ? entry.op : entry))
        .filter((op) => op && op.type === "photo_upload" && op.data && typeof op.data.uri === "string")
        .map((op) => op.data.uri);
      if (done.some(({ op }) => op?.type === "signature_upload" || op?.type === "photo_upload")) {
        notifyServerRefresh({ reason: "replay" });
      }
      if (isLocalWipeInProgress() || epoch !== getSessionEpoch()) return;
      // signedOut discards the queue (as before); otherwise merge: ops queued during the replay stay.
      await mutateOps((cur) => (signedOut ? [] : mergeAfterReplay(cur, snapshot, remaining)));
      if (finishedPhotoUris.length > 0) {
        // Only app-owned files inside the cache / document directory, and never a file another
        // stored op still references (deleteStagedPhotoFiles). Photos still queued (retryable
        // failures) are in `remaining`, not here, so their files stay. Best-effort: never breaks sync.
        try {
          await deleteStagedPhotoFiles(finishedPhotoUris);
        } catch {}
      }
      // QA #61 L-1: a parked activity note is reported once, when it is given up (ACTIVITY_NOTE_NOT_SENT in dropped).
      void parked;
      const issues = issuesFromDropped(dropped, session);
      if (issues.length > 0 && !signedOut) {
        await recordSyncIssues(issues);
        setSyncIssues(await readSyncIssues(session));
      }

      const foreign = dropped.filter((d) => d.reason === OWNER_MISMATCH);
      if (foreign.length > 0) await discardFiles(foreign.map((d) => d.op));
      const rejected = dropped.filter(
        (d) => d.reason !== OWNER_MISMATCH && d.reason !== RETIRED_ROUTE,
      );
      const readOnlyJobs = rejected
        .filter(
          (d) =>
            d.op?.type === "checklist_update" &&
            d.op?.data?.jobId &&
            isChecklistReadOnlyRefusal({
              ok: false,
              status: d.status,
              data: { errorCode: d.reason },
            }),
        )
        .map((d) => String(d.op.data.jobId));
      if (readOnlyJobs.length > 0) {
        setReadOnlyChecklistJobIds((prev) => [
          ...new Set([...prev, ...readOnlyJobs]),
        ]);
      }
      if (foreign.some((d) => d.ownerless)) {
        await armLegacyQueueNotice();
        setSyncNotice(await readLegacyQueueNotice());
      }

      if (isLocalWipeInProgress() || epoch !== getSessionEpoch()) return;
      const now = new Date();
      setLastSyncTime(now);
      await AsyncStorage.setItem(
        STORAGE_KEYS.LAST_SYNC_TIME,
        now.toISOString(),
      );

      if (signedOut) {
        await apiClient.forceSignOut();
        setSyncError("Signed out. Sign in again to sync.");
      } else if (rejected.length > 0) {
        setSyncError(
          `${rejected.length} queued ${rejected.length === 1 ? "item was" : "items were"} rejected by the server and removed`,
        );
      }

      // Status changes go after the general queue; a job with general work still waiting keeps its
      // status changes waiting too (a queued Complete never beats its photos or checklist). A 429 hold
      // (Security #132 N-2) holds the status queue as well.
      if (!signedOut && !rateLimited) {
        await replayStatusQueueNow(new Set(remaining.map((op) => op.data?.jobId).filter(Boolean).map(String)));
      }

      // vc16: photos captured while this replay was running were not in its snapshot (and queueing
      // them could not start a replay while one was in flight). Include them in the next wake-up so
      // they upload right away instead of waiting for the 30 s connectivity check.
      const snapshotIds = new Set(snapshot.map((op) => op && op.id));
      const arrivedDuringReplay = signedOut
        ? []
        : (opsRef.current || []).filter((op) => op && !snapshotIds.has(op.id));
      if ((remaining.length > 0 || arrivedDuringReplay.length > 0) && !signedOut) {
        const nextAt = Math.min(
          ...remaining.map((op) => op.nextAttemptAt || 0),
          ...arrivedDuringReplay.map((op) => op.nextAttemptAt || 0),
        );
        // Security #58 L-1: never schedule past the Retry-After cap (and keep the delay finite).
        const delay = Math.min(Math.max(1000, nextAt - Date.now()), MAX_RETRY_AFTER_MS);
        if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
        syncTimeoutRef.current = setTimeout(syncWhenOnline, delay);
      }
      return {
        done: done.length,
        dropped: dropped.length,
        remaining: remaining.length,
      };
    } catch (error) {
      console.error("Sync process failed:", error);
      setSyncError(SYNC_FAILED_MESSAGE);
    } finally {
      endReplay();
      syncingRef.current = false;
      setIsSyncing(false);
    }
  };

  // Flag-gated offline status queue (Security ruling Dec 12). Never throws.
  const statusRetryRef = useRef(0);
  const replayStatusQueueNow = async (deferJobIds) => {
    if (!offlineStatusQueueEnabled() || isLocalWipeInProgress()) return;
    const session = currentOwner();
    if (!session) return;
    try {
      const r = await replayStatusQueue({ api: v1, session, deferJobIds });
      if (r.issues.length + (r.notes ? r.notes.length : 0) > 0) setSyncIssues(await readSyncIssues(session));
      if (r.signedOut) {
        await apiClient.forceSignOut();
        return;
      }
      if (r.held > 0 && deferJobIds.size === 0) {
        statusRetryRef.current += 1;
        const delay = Math.max(r.retryAfterMs || 0, Math.min(1000 * 2 ** statusRetryRef.current, 300_000));
        if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
        syncTimeoutRef.current = setTimeout(syncWhenOnline, delay);
      } else if (r.held === 0) {
        statusRetryRef.current = 0;
      }
    } catch {
      // the next sync tries again
    }
  };

  // Manual sync trigger (Sync Now in Settings, Upload now on account deletion).
  // Full bidirectional sync:
  //  (a) push: drain every pending queued operation (manual: ordinary backoff skipped, 429 held),
  //  (b) pull: re-read fresh server state (React Query caches + mounted job detail screens),
  //  (c) pending count follows the stored queue; status text is fixed copy only.
  const forceSync = async () => {
    // Check connectivity first
    const connected = await checkConnectivity();

    if (!connected) {
      Alert.alert(
        "No Internet Connection",
        "Cannot sync while offline. Please check your internet connection.",
        [{ text: "OK" }],
      );
      return { ok: false, offline: true, pending: opsRef.current.length };
    }

    // Another replay (automatic) may be running; wait briefly for it instead of skipping.
    for (let i = 0; i < 50 && syncingRef.current; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const before = opsRef.current.length;
    const push = await syncWhenOnline({ manual: true });
    const pulled = await refreshServerState();
    notifyServerRefresh({ reason: "manual" });
    // opsRef can lag one tick behind the store; read the stored queue for the true count.
    let pending = opsRef.current.length;
    try {
      const stored = await AsyncStorage.getItem(STORAGE_KEYS.PENDING_OPERATIONS);
      const list = stored ? JSON.parse(stored) : [];
      if (Array.isArray(list)) pending = dropRetiredOps(list).kept.length;
    } catch {}
    if (!pulled && !syncError) setSyncError(SYNC_REFRESH_FAILED_MESSAGE);
    return { ok: pulled, before, pending, pushed: push ? push.done : 0 };
  };

  // Clear all offline data (for testing or reset)
  const clearOfflineData = async () => {
    try {
      // Also removes every offlineSync_cachedData_<key> entry (cacheData writes them).
      await clearOfflineStorage();
      if (syncTimeoutRef.current) {
        clearTimeout(syncTimeoutRef.current);
        syncTimeoutRef.current = null;
      }
      opsRef.current = [];
      setPendingOperations([]);
      setLastSyncTime(null);
      setSyncError(null);
      console.log("Offline data cleared");
    } catch (error) {
      console.error("Error clearing offline data:", error);
    }
  };

  // Settings > Clear Cache. Removes only allowlisted caches and pulls fresh server data.
  // Pull only: never replays, rewrites or deletes queued work or local photo files.
  const clearingCacheRef = useRef(false);
  const clearCachedData = async () => {
    const offline = () => !onlineRef.current || !isProbablyOnline();
    if (offline()) return { ok: false, code: "OFFLINE" };
    if (isLocalWipeInProgress() || clearingCacheRef.current) return { ok: false, code: "UNAVAILABLE" };
    clearingCacheRef.current = true;
    const epoch = getSessionEpoch();
    const stale = () => isLocalWipeInProgress() || epoch !== getSessionEpoch();
    try {
      let cleared = true;
      try {
        await clearCachedStorage();
      } catch {
        cleared = false;
      }
      if (stale()) return { ok: false, code: "UNAVAILABLE" };
      try {
        await clearImageCaches();
      } catch {
        cleared = false;
      }
      if (stale()) return { ok: false, code: "UNAVAILABLE" };
      // Pull fresh data even after a partial clear, so removed entries are downloaded again.
      const pulled = await refreshServerState();
      if (stale()) return { ok: false, code: "UNAVAILABLE" };
      notifyServerRefresh({ reason: "clear-cache" });
      const queryFailed = queryClient
        .getQueryCache()
        .findAll({ type: "active" })
        .some((q) => q.state.status === "error" || q.state.fetchStatus === "paused");
      if (!cleared) return { ok: false, code: "CLEAR_FAILED" };
      if (!pulled || queryFailed) return { ok: false, code: "REFRESH_FAILED" };
      return { ok: true };
    } catch {
      return { ok: false, code: "CLEAR_FAILED" };
    } finally {
      clearingCacheRef.current = false;
    }
  };

  // Helper functions for common operations
  const queueLocationUpdate = async (locationData) => {
    return await queueOperation({
      type: "location_update",
      data: locationData,
    });
  };

  const queuePhotoUpload = async (photoData) => {
    return await queueOperation({
      type: "photo_upload",
      data: photoData,
    });
  };

  const queueSignatureUpload = async (signatureData) => {
    return await queueOperation({
      type: "signature_upload",
      data: signatureData,
    });
  };

  // Same Idempotency-Key as the online attempt, so a replay can never double-apply.
  const queuePlanogramCell = async (data, idempotencyKey) => {
    return await queueOperation({ type: "planogram_cell", data, idempotencyKey });
  };

  // Flag-gated (featureLocks.OFFLINE_STATUS_QUEUE_ENABLED, off): Start / Pause / Complete while offline.
  // (encrypted status queue, one UUIDv4 key per tap; see src/utils/statusQueue.js)
  const queueJobStatus = async ({ jobId, status, noInventoryRequired }) => {
    // PR #73 L-1: the completion's "No inventory required" choice is stored with the queued action.
    const action = await enqueueStatusAction({ owner: currentOwner(), jobId, status, noInventoryRequired: noInventoryRequired === true });
    if (onlineRef.current) syncWhenOnline();
    return action.key;
  };

  // One pending quantity per line item: a later edit replaces the earlier one (absolute values).
  const queueLineItemUpdate = async ({ jobId, lineItemId, quantity, description }) => {
    const owner = currentOwner();
    if (!owner) throw new Error("Sign in before queueing offline work");
    const op = createOperation({ type: "line_item_update", data: { jobId, lineItemId, quantity, description } }, Date.now(), owner);
    await mutateOps((cur) => [
      ...cur.filter((o) => !(o.type === "line_item_update" && o.data?.jobId === jobId && o.data?.lineItemId === lineItemId)),
      op,
    ]);
    if (onlineRef.current) syncWhenOnline();
    return op.id;
  };

  // A removal supersedes any pending quantity edit of the same line.
  const queueLineItemRemove = async ({ jobId, lineItemId }) => {
    const owner = currentOwner();
    if (!owner) throw new Error("Sign in before queueing offline work");
    const op = createOperation({ type: "line_item_remove", data: { jobId, lineItemId } }, Date.now(), owner);
    await mutateOps((cur) => [
      ...cur.filter((o) => !(o.type === "line_item_update" && o.data?.jobId === jobId && o.data?.lineItemId === lineItemId)),
      op,
    ]);
    if (onlineRef.current) syncWhenOnline();
    return op.id;
  };

  const queueActivityLogEntry = async (activityData) => {
    return await queueOperation({
      type: "activity_log",
      data: activityData,
    });
  };

  // One pending checklist write per job: a later toggle replaces an earlier
  // snapshot so a pinned replay cannot apply a stale list after a newer one.
  const queueChecklistUpdate = async (data) => {
    try {
      // F2 (#29): bind the op to the signed-in session, like queueOperation. No identity, no
      // queueing: an unowned op would only be dropped on replay as an owner mismatch.
      const owner = currentOwner();
      if (!owner) {
        throw new Error("Sign in before queueing offline work");
      }
      const newOperation = createOperation({ type: "checklist_update", data }, Date.now(), owner);
      await mutateOps((cur) => coalesceChecklistOps(cur, newOperation));
      if (onlineRef.current) {
        syncWhenOnline();
      }
      return newOperation.id;
    } catch (error) {
      console.error("Error queueing operation");
      throw error;
    }
  };

  return {
    // Status
    isOnline,
    isSyncing,
    syncError,
    syncNotice,
    readOnlyChecklistJobIds,
    dismissSyncNotice: async () => {
      setSyncNotice(null);
      await dismissLegacyQueueNotice();
    },
    lastSyncTime,
    syncIssues,
    dismissSyncIssue: async (id) => {
      await dismissStoredSyncIssue(id);
      setSyncIssues(await readSyncIssues(currentOwner()));
    },
    pendingOperations,
    pendingCount: pendingOperations.length,

    // Core functions
    queueOperation,
    cacheData,
    getCachedData,
    syncWhenOnline,
    forceSync,
    clearOfflineData,
    clearCachedData,
    checkConnectivity,

    // Helper functions
    queueLocationUpdate,
    queuePhotoUpload,
    queueSignatureUpload,
    queuePlanogramCell,
    queueActivityLogEntry,
    queueChecklistUpdate,
    queueJobStatus,
    queueLineItemUpdate,
    queueLineItemRemove,
  };
}

export const SYNC_REFRESH_FAILED_MESSAGE = "Changes were sent, but the latest data couldn't be loaded. Try Sync Now again.";

// QA M-1: the module-load smoke test reads `default ?? first export`; export the hook as default.
export default useOfflineSync;

// MQA-21: consecutive no-answer probes needed before the app reports offline.
export const OFFLINE_PROBE_FAILURES = 2;
