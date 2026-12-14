// QA vc6 device run check 5 / Security C-2: the background-location foreground-service notification still drew the
// launcher icon (0x7f0f0002 = mipmap/ic_launcher_round, i.e. applicationInfo.icon) although res/drawable-*/notification_icon.png
// was in the APK. Root cause: Expo SDK 54 links expo-location on Android as the PREBUILT AAR in
// node_modules/expo-location/local-maven-repo, so the patch-package change to LocationTaskService.kt was never compiled
// (the vc6 dex still has iget ApplicationInfo.icon -> setSmallIcon, no getIdentifier). The fix makes autolinking build
// expo-location from source (package.json expo.autolinking.android.buildFromSource), so the patched Kotlin is what ships.
// These tests pin the whole chain: plugin -> drawable name -> patched source -> source build instead of the AAR.
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const pkg = JSON.parse(read("package.json"));
const plugin = require("../plugins/withNotificationIcon");
const PATCH = read("patches/expo-location+19.0.6.patch");
const LOOKUP = /resources\.getIdentifier\("([a-z0-9_]+)", "drawable", packageName\)/;
const fullMatch = (patterns, name) => patterns.some((p) => new RegExp("^(?:" + p + ")$").test(name));

const androidSrcFiles = (dir) => {
  const out = [];
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(kt|java)$/.test(e.name)) out.push(p);
    }
  };
  walk(dir);
  return out;
};

describe("C-2: the FGS notification small icon wiring (plugin, patch, source build)", () => {
  test("expo-location ships a prebuilt AAR, so it must be listed in expo.autolinking.android.buildFromSource", () => {
    const modCfg = JSON.parse(read("node_modules/expo-location/expo-module.config.json"));
    // While expo-location has an Android publication (the local-maven-repo AAR), a native patch only reaches the
    // APK if autolinking is told to build the module from source.
    expect(modCfg.android.publication).toBeTruthy();
    const list = pkg.expo && pkg.expo.autolinking && pkg.expo.autolinking.android && pkg.expo.autolinking.android.buildFromSource;
    expect(Array.isArray(list)).toBe(true);
    expect(fullMatch(list, "expo-location")).toBe(true);
    // Only the patched module is moved off its AAR (keeps build time and the native surface unchanged otherwise).
    expect(list).toEqual(["expo-location"]);
  });

  test("autolinking itself resolves buildFromSource=[expo-location] and links expo-location as gradle project 'expo-location'", () => {
    const bin = path.join(ROOT, "node_modules/expo-modules-autolinking/bin/expo-modules-autolinking.js");
    const out = execFileSync(process.execPath, [bin, "resolve", "--platform", "android", "--json"], {
      cwd: ROOT, encoding: "utf8", timeout: 120000, stdio: ["ignore", "pipe", "ignore"],
    });
    const resolved = JSON.parse(out);
    expect(resolved.configuration.buildFromSource).toEqual(["expo-location"]);
    const loc = resolved.modules.find((m) => m.packageName === "expo-location");
    expect(loc).toBeTruthy();
    // SettingsManager.configurePublication matches buildFromSource regexes against this gradle project name.
    expect(loc.projects.map((p) => p.name)).toContain("expo-location");
    expect(fullMatch(resolved.configuration.buildFromSource, loc.projects.find((p) => p.publication).name)).toBe(true);
  }, 130000);

  test("the patch changes the only setSmallIcon in expo-location / expo-task-manager (LocationTaskService)", () => {
    const files = [
      ...androidSrcFiles(path.join(ROOT, "node_modules/expo-location/android/src")),
      ...androidSrcFiles(path.join(ROOT, "node_modules/expo-task-manager/android/src")),
    ];
    const hits = files.filter((f) => /setSmallIcon\(/.test(fs.readFileSync(f, "utf8")));
    expect(hits.map((f) => path.relative(ROOT, f))).toEqual([
      "node_modules/expo-location/android/src/main/java/expo/modules/location/services/LocationTaskService.kt",
    ]);
    expect(PATCH).toContain("+++ b/node_modules/expo-location/android/src/main/java/expo/modules/location/services/LocationTaskService.kt");
    expect(PATCH).toContain("-      .setSmallIcon(applicationInfo.icon)");
    expect(PATCH).toContain("+      .setSmallIcon(smallIcon)");
    expect(PATCH).toContain("?: applicationInfo.icon");
  });

  test("plugin and patch agree on the drawable name, and the plugin really writes it for every density", async () => {
    const m = PATCH.match(LOOKUP);
    expect(m).toBeTruthy();
    expect(m[1]).toBe(plugin.RESOURCE_NAME);
    expect(plugin.RESOURCE_NAME).toBe("notification_icon");

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "notif-icon-"));
    try {
      const cfg = plugin({ name: "PRISM+ Technician", slug: "prismplus-technician" });
      const mod = cfg.mods.android.dangerous;
      await mod({
        ...cfg,
        modResults: undefined,
        modRequest: { platform: "android", modName: "dangerous", projectRoot: ROOT, platformProjectRoot: tmp, introspect: false },
      });
      const res = path.join(tmp, "app/src/main/res");
      for (const d of plugin.DENSITIES) {
        const f = path.join(res, "drawable-" + d, m[1] + ".png");
        expect(fs.existsSync(f)).toBe(true);
        expect(fs.readFileSync(f).subarray(1, 4).toString()).toBe("PNG");
      }
      expect(fs.readFileSync(path.join(res, "raw/prism_notification_icon_keep.xml"), "utf8")).toContain('tools:keep="@drawable/' + m[1] + '"');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("no expo-notifications, no OTA, and the notification text is unchanged", () => {
    expect(pkg.dependencies).not.toHaveProperty("expo-notifications");
    const app = JSON.parse(read("app.json")).expo;
    expect(app).not.toHaveProperty("updates");
    const src = read("src/hooks/useLocationTracking.js");
    expect(src).toContain('notificationBody: "Sharing your location while you are clocked in."');
  });
});
