// Config plugin: Android hardening (Security N5).
// Auto Backup is not wanted for the technician app (job data and tokens stay on the device), so force
// android:allowBackup="false" on the application element. Note on where "true" comes from: Expo's own
// withAllowBackup defaults android.allowBackup to true when app.json leaves it unset (verified with a
// plain prebuild); expo-secure-store's plugin does NOT set allowBackup, it only adds the
// fullBackupContent / dataExtractionRules attributes. This plugin runs last so it wins either way.
const { withAndroidManifest, AndroidConfig } = require("expo/config-plugins");

const withAndroidHardening = (config) =>
  withAndroidManifest(config, (cfg) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    app.$["android:allowBackup"] = "false";
    return cfg;
  });

module.exports = withAndroidHardening;
