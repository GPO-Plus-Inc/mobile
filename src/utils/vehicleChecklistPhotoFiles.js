// Security L-1: tracks every local file the Driver Daily Vehicle Checklist creates (camera captures
// and the JPEG copies made for upload) so files the drafts no longer reference are still deleted on
// sign-out and account wipe. Only files inside the app cache or document folders are recorded or deleted.
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";

export const VEHICLE_PHOTO_FILES_KEY = "vehicleChecklist:photoFiles:v1";

let chain = Promise.resolve();
function serial(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

function hasDotDot(uri) {
  if (/(^|\/)\.\.(\/|$)/.test(uri) || /%2e%2e/i.test(uri)) return true;
  try {
    const decoded = decodeURIComponent(uri);
    return decoded !== uri && /(^|\/)\.\.(\/|$)/.test(decoded);
  } catch {
    return true;
  }
}

export function isVehicleChecklistAppFile(uri) {
  if (typeof uri !== "string" || !uri.startsWith("file://") || hasDotDot(uri)) return false;
  for (const root of [FileSystem.cacheDirectory, FileSystem.documentDirectory]) {
    if (typeof root !== "string" || !root) continue;
    const norm = root.endsWith("/") ? root : root + "/";
    if (uri.startsWith(norm) && uri.length > norm.length) return true;
  }
  return false;
}

async function readTracked() {
  try {
    const raw = await AsyncStorage.getItem(VEHICLE_PHOTO_FILES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((u) => typeof u === "string") : [];
  } catch {
    return [];
  }
}

async function writeTracked(list) {
  const unique = [...new Set(list)];
  if (unique.length === 0) await AsyncStorage.removeItem(VEHICLE_PHOTO_FILES_KEY);
  else await AsyncStorage.setItem(VEHICLE_PHOTO_FILES_KEY, JSON.stringify(unique));
}

export function trackVehicleChecklistPhotoFiles(uris) {
  const list = (Array.isArray(uris) ? uris : [uris]).filter(isVehicleChecklistAppFile);
  if (list.length === 0) return Promise.resolve();
  return serial(async () => {
    try {
      await writeTracked([...(await readTracked()), ...list]);
    } catch {
      // best-effort
    }
  });
}

async function deleteFiles(uris) {
  let failures = 0;
  const deleted = new Set();
  for (const uri of new Set(uris)) {
    if (!isVehicleChecklistAppFile(uri)) continue;
    try {
      await FileSystem.deleteAsync(uri, { idempotent: true });
      deleted.add(uri);
    } catch {
      failures += 1;
    }
  }
  return { deleted, failures };
}

// Deletes the given files and forgets them. Never throws.
export function deleteVehicleChecklistPhotoFiles(uris) {
  const list = (Array.isArray(uris) ? uris : [uris]).filter((u) => typeof u === "string");
  if (list.length === 0) return Promise.resolve(0);
  return serial(async () => {
    const { deleted } = await deleteFiles(list);
    try {
      const tracked = await readTracked();
      await writeTracked(tracked.filter((u) => !deleted.has(u) && !list.includes(u)));
    } catch {
      // best-effort
    }
    return deleted.size;
  });
}

async function queuedFileUris() {
  try {
    const raw = await AsyncStorage.getItem("offlineSync_pendingOperations");
    const ops = raw ? JSON.parse(raw) : [];
    const set = new Set();
    for (const op of Array.isArray(ops) ? ops : []) {
      const uri = op?.data?.uri;
      if (typeof uri === "string") set.add(uri);
    }
    return set;
  } catch {
    return null;
  }
}

// Files left by earlier app versions that were never tracked: camera captures live in
// <cache>/ImagePicker and JPEG copies in <cache>/ImageManipulator. Only files that no draft and no
// queued offline upload references are removed.
async function sweepUnreferencedCacheFolders(keep) {
  if (typeof FileSystem.readDirectoryAsync !== "function") return;
  const cache = FileSystem.cacheDirectory;
  if (typeof cache !== "string" || !cache) return;
  const queued = await queuedFileUris();
  if (queued === null) return;
  const base = cache.endsWith("/") ? cache : cache + "/";
  for (const folder of ["ImagePicker", "ImageManipulator"]) {
    const dir = base + folder + "/";
    let names = [];
    try {
      names = await FileSystem.readDirectoryAsync(dir);
    } catch {
      continue;
    }
    for (const name of Array.isArray(names) ? names : []) {
      if (typeof name !== "string" || !name || name.includes("/")) continue;
      const uri = dir + name;
      if (keep.has(uri) || queued.has(uri)) continue;
      try {
        await FileSystem.deleteAsync(uri, { idempotent: true });
      } catch {
        // best-effort
      }
    }
  }
}

// Sign-out / wipe: delete every tracked file plus the draft files passed in, then sweep leftovers.
export function clearVehicleChecklistPhotoFiles(draftUris = [], { sweep = true } = {}) {
  return serial(async () => {
    const tracked = await readTracked();
    const { failures } = await deleteFiles([...tracked, ...draftUris]);
    try {
      await AsyncStorage.removeItem(VEHICLE_PHOTO_FILES_KEY);
    } catch {
      // best-effort
    }
    if (sweep) {
      try {
        await sweepUnreferencedCacheFolders(new Set());
      } catch {
        // best-effort
      }
    }
    return failures;
  });
}

// Collects localUri values from a drafts object ({ phase: draft }).
export function draftPhotoUris(drafts) {
  const out = [];
  for (const draft of Object.values(drafts && typeof drafts === "object" ? drafts : {})) {
    const groups = draft?.groups && typeof draft.groups === "object" ? draft.groups : {};
    for (const entry of Object.values(groups)) {
      for (const p of Array.isArray(entry?.photos) ? entry.photos : []) {
        if (typeof p?.localUri === "string") out.push(p.localUri);
      }
    }
  }
  return out;
}
