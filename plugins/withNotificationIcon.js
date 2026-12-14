// Config plugin: monochrome small icon for the background-location foreground-service notification (QA Gate B F-7).
//
// How the icon is picked in this app: expo-location's LocationTaskService builds the foreground-service
// notification with .setSmallIcon(applicationInfo.icon), i.e. the launcher icon. Android draws a small icon as a
// silhouette of its alpha channel, so the full-colour launcher icon shows up as a plain white ring/blob. expo-location
// has no option for another icon, and app.json "notification.icon" / the Android notificationIcon setting belong to
// expo-notifications, which is not in this app. So two things are needed together:
//   1. THIS plugin copies assets/notification/notification-icon-<density>.png (white silhouette on transparent, made
//      from the PRISM brand mark) to res/drawable-<density>/notification_icon.png in the generated Android project.
//   2. patches/expo-location+19.0.6.patch (patch-package, already run on postinstall) makes LocationTaskService use
//      the drawable "notification_icon" when the app ships one, and fall back to applicationInfo.icon otherwise.
//   3. package.json "expo.autolinking.android.buildFromSource": ["expo-location"]. Expo SDK 54 links expo-location as
//      a prebuilt AAR (node_modules/expo-location/local-maven-repo) by default, which ignores the patched Kotlin
//      source; vc6 shipped the unpatched AAR and still showed the launcher icon (QA vc6 check 5, Security C-2). Building
//      only expo-location from source makes the patch part of the APK.
// Config + resources only: no new native module, no new dependency. It takes effect in a NEW native build (APK/AAB)
// only; a JS update cannot change it.
const fs = require("fs");
const path = require("path");
const { withDangerousMod } = require("expo/config-plugins");

const DENSITIES = ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"];
const RESOURCE_NAME = "notification_icon";
// The icon is only looked up by name at run time (Resources.getIdentifier), so keep it from being removed if
// resource shrinking is ever switched on.
const KEEP_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources xmlns:tools="http://schemas.android.com/tools" tools:keep="@drawable/${RESOURCE_NAME}" />
`;

const sourcePath = (root, density) => path.join(root, "assets", "notification", `notification-icon-${density}.png`);

const withNotificationIcon = (config) =>
  withDangerousMod(config, [
    "android",
    async (cfg) => {
      const res = path.join(cfg.modRequest.platformProjectRoot, "app", "src", "main", "res");
      for (const density of DENSITIES) {
        const dir = path.join(res, `drawable-${density}`);
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.copyFile(sourcePath(cfg.modRequest.projectRoot, density), path.join(dir, `${RESOURCE_NAME}.png`));
      }
      const raw = path.join(res, "raw");
      await fs.promises.mkdir(raw, { recursive: true });
      await fs.promises.writeFile(path.join(raw, "prism_notification_icon_keep.xml"), KEEP_XML);
      return cfg;
    },
  ]);

module.exports = withNotificationIcon;
module.exports.DENSITIES = DENSITIES;
module.exports.RESOURCE_NAME = RESOURCE_NAME;
module.exports.sourcePath = sourcePath;
module.exports.KEEP_XML = KEEP_XML;
