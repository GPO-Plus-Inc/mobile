jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x", getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
// Security section 8 (Android manifest) pins. Each block is one commit's item.
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const app = JSON.parse(fs.readFileSync(path.join(ROOT, "app.json"), "utf8")).expo;
const pluginNames = app.plugins.map((p) => (Array.isArray(p) ? p[0] : p));

function routedSources() {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === "legacy") continue; // not routed, not bundled
        walk(p);
      } else if (/\.(jsx?|tsx?)$/.test(e.name)) out.push(p);
    }
  };
  walk(path.join(ROOT, "src"));
  return out;
}
const importsOf = (name) =>
  routedSources().filter((f) => new RegExp(`from ["']${name}["']|require\\(["']${name}["']\\)`).test(fs.readFileSync(f, "utf8")));

describe("expo-notifications is not shipped until push exists (N4)", () => {
  test("no dependency, plugin, or routed import", () => {
    expect(pkg.dependencies).not.toHaveProperty("expo-notifications");
    expect(pluginNames).not.toContain("expo-notifications");
    expect(importsOf("expo-notifications")).toEqual([]);
  });
  test("the S6 push-token unregister in account deletion is still wired and is a no-op without a token", async () => {
    const { deleteRegisteredPushToken } = require("../src/utils/pushToken");
    const api = { deletePushToken: jest.fn() };
    const storage = { getItem: jest.fn(async () => null), removeItem: jest.fn() };
    await expect(deleteRegisteredPushToken({ api, storage })).resolves.toEqual({ skipped: true });
    expect(api.deletePushToken).not.toHaveBeenCalled();
    const wipe = fs.readFileSync(path.join(ROOT, "src/utils/wipeLocalData.js"), "utf8");
    expect(wipe).toMatch(/deleteRegisteredPushToken/);
    expect(fs.readFileSync(path.join(ROOT, "src/utils/pushToken.js"), "utf8")).toMatch(/TODO\(push\)/);
  });
});

describe("expo-camera removed (QA N3)", () => {
  test("no dependency, plugin or routed import; camera text has no barcode wording", () => {
    expect(pkg.dependencies).not.toHaveProperty("expo-camera");
    expect(pluginNames).not.toContain("expo-camera");
    expect(importsOf("expo-camera")).toEqual([]);
    const picker = app.plugins.find((p) => Array.isArray(p) && p[0] === "expo-image-picker")[1];
    for (const t of [app.ios.infoPlist.NSCameraUsageDescription, picker.cameraPermission]) {
      expect(t).toBe("PRISM+ Technician uses the camera to take photos for job documentation.");
      expect(t).not.toMatch(/barcode|scan|signature/i);
    }
  });
  test("photos still use the image-picker camera, and CAMERA stays declared for it; no audio", () => {
    expect(pkg.dependencies).toHaveProperty("expo-image-picker");
    expect(app.android.permissions).toContain("android.permission.CAMERA");
    expect(app.android.permissions).not.toContain("android.permission.RECORD_AUDIO");
    expect(app.android.blockedPermissions).toContain("android.permission.RECORD_AUDIO");
    const picker = app.plugins.find((p) => Array.isArray(p) && p[0] === "expo-image-picker")[1];
    expect(picker.microphonePermission).toBe(false);
  });
});

describe("legacy external storage is blocked (Security 8)", () => {
  test("READ/WRITE_EXTERNAL_STORAGE are in blockedPermissions and never declared", () => {
    for (const p of ["android.permission.READ_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE"]) {
      expect(app.android.blockedPermissions).toContain(p);
      expect(app.android.permissions).not.toContain(p);
    }
  });
  test("no code requires media-library or storage permission APIs", () => {
    expect(pkg.dependencies).not.toHaveProperty("expo-media-library");
    expect(importsOf("expo-media-library")).toEqual([]);
  });
});

describe("SYSTEM_ALERT_WINDOW is blocked in release (Security 8)", () => {
  test("blocked via blockedPermissions and never declared", () => {
    expect(app.android.blockedPermissions).toContain("android.permission.SYSTEM_ALERT_WINDOW");
    expect(app.android.permissions).not.toContain("android.permission.SYSTEM_ALERT_WINDOW");
  });
});

describe("allowBackup is false after all plugins run (Security N5)", () => {
  const secureStore = require("expo-secure-store/plugin/build/withSecureStore").default;
  const hardening = require("../plugins/withAndroidHardening");

  test("plugin order in app.json puts the hardening plugin after expo-secure-store", () => {
    const i = pluginNames.indexOf("expo-secure-store");
    const j = pluginNames.indexOf("./plugins/withAndroidHardening");
    expect(i).toBeGreaterThanOrEqual(0);
    expect(j).toBeGreaterThan(i);
  });

  test("hardening plugin forces allowBackup false even if it was true, and keeps the secure-store rule attributes", () => {
    const application = () => ({ $: { "android:name": ".MainApplication", "android:allowBackup": "true" } });
    // Prebuild without this plugin yields allowBackup="true" (verified); simulate that input.
    const base = { name: "t", slug: "t" };
    const cfg = hardening(secureStore(base, {}));
    expect(typeof cfg.mods.android.manifest).toBe("function");
    // Execute the mod chain with a stub provider-less manifest.
    const manifest = { manifest: { $: {}, application: [application()] } };
    manifest.manifest.application[0].$["android:fullBackupContent"] = "@xml/secure_store_backup_rules";
    return cfg.mods.android.manifest({ ...cfg, modRequest: { projectRoot: ROOT, platformProjectRoot: ROOT, modName: "manifest", platform: "android", introspect: true }, modResults: manifest, modRawConfig: cfg }).then((out) => {
      const a = out.modResults.manifest.application[0].$;
      expect(a["android:allowBackup"]).toBe("false");
      expect(a["android:fullBackupContent"]).toBe("@xml/secure_store_backup_rules");
      expect(a["android:dataExtractionRules"]).toBe("@xml/secure_store_data_extraction_rules");
    });
  });
});

describe("all-files and media permissions are pre-blocked (Security N3)", () => {
  const BLOCKED = [
    "android.permission.MANAGE_EXTERNAL_STORAGE",
    "android.permission.READ_MEDIA_IMAGES",
    "android.permission.READ_MEDIA_VIDEO",
    "android.permission.READ_MEDIA_AUDIO",
    "android.permission.READ_MEDIA_VISUAL_USER_SELECTED",
  ];
  test("each is in blockedPermissions (tools:node=remove) and none is declared", () => {
    for (const p of BLOCKED) {
      expect(app.android.blockedPermissions).toContain(p);
      expect(app.android.permissions).not.toContain(p);
    }
  });
  test("RECORD_AUDIO and the earlier blocks are still there", () => {
    for (const p of ["RECORD_AUDIO", "READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE", "SYSTEM_ALERT_WINDOW"]) {
      expect(app.android.blockedPermissions).toContain(`android.permission.${p}`);
    }
  });
});

describe("backup and device-transfer rules exclude everything (Security N1)", () => {
  const os = require("os");
  const hardening = require("../plugins/withAndroidHardening");
  const secureStore = require("expo-secure-store/plugin/build/withSecureStore").default;
  const ALL = ["root", "file", "database", "sharedpref", "external", "device_root", "device_file", "device_database", "device_sharedpref"];
  const domainsIn = (xml) => [...xml.matchAll(/<exclude domain="([a-z_]+)" path="\." \/>/g)].map((m) => m[1]);

  test("app.json sets android.allowBackup=false itself (Expo's default is true when unset)", () => {
    expect(app.android.allowBackup).toBe(false);
  });

  test("full-backup-content excludes every domain and includes nothing", () => {
    const xml = hardening.backupRulesXml();
    expect(xml).toMatch(/<full-backup-content>[\s\S]*<\/full-backup-content>/);
    expect(xml).not.toMatch(/<include/);
    expect(domainsIn(xml).sort()).toEqual([...ALL].sort());
    expect(xml.match(/<\/?[a-z-]+/g).filter((t) => t.startsWith("</")).length).toBe(1); // well-formed: one close tag
  });

  test("data-extraction-rules excludes every domain in BOTH cloud-backup and device-transfer, includes nothing", () => {
    const xml = hardening.dataExtractionRulesXml();
    expect(xml).not.toMatch(/<include/);
    const cloud = xml.match(/<cloud-backup>([\s\S]*?)<\/cloud-backup>/)[1];
    const device = xml.match(/<device-transfer>([\s\S]*?)<\/device-transfer>/)[1];
    expect(domainsIn(cloud).sort()).toEqual([...ALL].sort());
    expect(domainsIn(device).sort()).toEqual([...ALL].sort());
    expect(domainsIn(xml)).toHaveLength(ALL.length * 2);
    expect(xml).toMatch(/<data-extraction-rules>[\s\S]*<\/data-extraction-rules>/);
  });

  const stub = (cfg, mod, extra = {}) => ({ ...cfg, modRequest: { projectRoot: ROOT, platformProjectRoot: ROOT, platform: "android", introspect: true, ...extra }, modRawConfig: cfg, ...mod });

  test("manifest: allowBackup=false, tools:replace, xmlns:tools, rule attributes point at the overlay", async () => {
    const cfg = hardening(secureStore({ name: "t", slug: "t" }, {}));
    const manifest = { manifest: { $: {}, application: [{ $: { "android:name": ".MainApplication", "android:allowBackup": "true" } }] } };
    const out = await cfg.mods.android.manifest(stub(cfg, { modResults: manifest, modName: "manifest" }));
    const a = out.modResults.manifest.application[0].$;
    expect(a["android:allowBackup"]).toBe("false");
    expect(a["tools:replace"].split(",")).toEqual(expect.arrayContaining(["android:allowBackup"]));
    expect(out.modResults.manifest.$["xmlns:tools"]).toBe("http://schemas.android.com/tools");
    expect(a["android:fullBackupContent"]).toBe("@xml/secure_store_backup_rules");
    expect(a["android:dataExtractionRules"]).toBe("@xml/secure_store_data_extraction_rules");
  });

  test("manifest: the image-cropper library activity is forced to exported=false (once, even when run twice)", async () => {
    const cfg = hardening(secureStore({ name: "t", slug: "t" }, {}));
    const manifest = { manifest: { $: {}, application: [{ $: { "android:name": ".MainApplication" }, activity: [{ $: { "android:name": ".MainActivity", "android:exported": "true" } }] }] } };
    const run = (m) => cfg.mods.android.manifest(stub(cfg, { modResults: m, modName: "manifest" }));
    await run(manifest);
    const out = await run(manifest);
    const acts = out.modResults.manifest.application[0].activity;
    const crop = acts.filter((x) => x.$["android:name"] === hardening.CROP_ACTIVITY);
    expect(crop).toHaveLength(1);
    expect(crop[0].$["android:exported"]).toBe("false");
    expect(crop[0].$["tools:replace"]).toBe("android:exported");
    expect(acts.find((x) => x.$["android:name"] === ".MainActivity").$["android:exported"]).toBe("true");
  });

  test("overlay files are written under app/src/main/res/xml with the SecureStore resource names (overrides the library's)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prism-rules-"));
    try {
      const cfg = hardening({ name: "t", slug: "t" });
      await cfg.mods.android.dangerous(stub(cfg, { modResults: {}, modName: "dangerous" }, { platformProjectRoot: tmp }));
      const dir = path.join(tmp, "app", "src", "main", "res", "xml");
      expect(fs.readFileSync(path.join(dir, "secure_store_backup_rules.xml"), "utf8")).toBe(hardening.backupRulesXml());
      expect(fs.readFileSync(path.join(dir, "secure_store_data_extraction_rules.xml"), "utf8")).toBe(hardening.dataExtractionRulesXml());
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
