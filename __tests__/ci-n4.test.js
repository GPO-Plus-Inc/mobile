// Security N4 done (Platform, Dec 4): TODO lines replaced by a note; nothing new uses EXPO_TOKEN.
const fs = require("fs");
const path = require("path");
const wf = fs.readFileSync(path.join(__dirname, "../ci/monorepo-root/.github/workflows/mobile-android.yml"), "utf8");
const doc = fs.readFileSync(path.join(__dirname, "../docs/ANDROID_RELEASE.md"), "utf8");

test("N4 TODOs are gone and a one-line note says the environment exists", () => {
  for (const t of [wf, doc]) {
    expect(t).not.toMatch(/TODO[^\n]*N4/);
    expect(t).toMatch(/Security N4: the `?mobile-android-production`? environment exists/);
  }
});

test("EXPO_TOKEN is still referenced only on the three step-level env lines of the disabled EAS job", () => {
  expect(wf.match(/EXPO_TOKEN: \$\{\{ secrets\.EXPO_TOKEN \}\}/g)).toHaveLength(3);
  expect(wf.match(/secrets\./g)).toHaveLength(3);
  const eas = wf.slice(wf.indexOf("eas-production-android:"));
  expect(eas).toMatch(/\n    if: false\n/);
  expect(wf.slice(0, wf.indexOf("eas-production-android:"))).not.toMatch(/secrets\./);
  expect(wf).not.toMatch(/^\s*pull_request_target:/m); // comments may mention it; it is never a trigger
});
