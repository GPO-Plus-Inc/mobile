// Item 91: Expo identity metadata in app.json (Bryan picked the Expo account; Platform confirmed, Dec 12 2026).
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const app = JSON.parse(fs.readFileSync(path.join(ROOT, "app.json"), "utf8")).expo;

describe("app.json Expo identity", () => {
  it("pins the Expo owner and EAS project id", () => {
    expect(app.owner).toBe("gpoplus-prismplus");
    expect(app.extra.eas).toEqual({ projectId: "f8bb91b9-38fb-4fed-a4a1-1f5753f3dcff" });
  });

  it("keeps the approved identity and extra.router unchanged", () => {
    expect(app.slug).toBe("prismplus-technician");
    expect(app.android.package).toBe("ai.prismplus.technician");
    expect(app.extra.router).toEqual({ origin: false });
  });

  it("leaves expo-updates config as it was (no updates block, appVersion runtime policy)", () => {
    expect(app.updates).toBeUndefined();
    expect(app.runtimeVersion).toEqual({ policy: "appVersion" });
  });

  it("docs/IDENTITY_TODOS.md records both values and no open owner/projectId TODO", () => {
    const doc = fs.readFileSync(path.join(ROOT, "docs/IDENTITY_TODOS.md"), "utf8");
    expect(doc).toContain("gpoplus-prismplus");
    expect(doc).toContain("f8bb91b9-38fb-4fed-a4a1-1f5753f3dcff");
    expect(doc).not.toMatch(/^TODO:/m);
  });
});
