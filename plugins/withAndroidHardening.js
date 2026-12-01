// Config plugin: Android hardening (Security N5).
// expo-secure-store's plugin flips android:allowBackup to "true" so it can attach its backup rules.
// Auto Backup is not wanted for the technician app (job data and tokens stay on the device), so force
// allowBackup="false". The secure-store fullBackupContent / dataExtractionRules attributes are left in
// place: with allowBackup=false they are inert, and they keep the SecureStore exclusion if backup is ever
// re-enabled on purpose.
const { withAndroidManifest, AndroidConfig } = require("expo/config-plugins");

const withAndroidHardening = (config) =>
  withAndroidManifest(config, (cfg) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    app.$["android:allowBackup"] = "false";
    return cfg;
  });

module.exports = withAndroidHardening;
