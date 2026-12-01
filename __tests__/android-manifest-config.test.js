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
