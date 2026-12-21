// GRO-58 Part 2: Blend brand re-skin for the Technician app.
const fs = require("fs");
const path = require("path");
const React = require("react");
const renderer = require("react-test-renderer");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const { BRAND, BLEND, FONT_FAMILY, RADIUS } = require("../src/constants/brand");
const theme = require("../src/theme/brand");

const { act } = renderer;

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else if (/\.(jsx?|tsx?)$/.test(name)) out.push(p);
  }
  return out;
}
// Technician source only: the v2 Customer app (src/legacy/customer-v2) is out of scope.
const techFiles = walk(path.join(ROOT, "src")).filter((p) => !p.includes(path.sep + "legacy" + path.sep));
const rel = (p) => path.relative(ROOT, p);

function flatten(style) {
  if (!style) return {};
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flatten));
  return style;
}

describe("Blend theme tokens", () => {
  test("dark header / charcoal and PRISM+ mark colors", () => {
    expect(BLEND.header).toBe("#1F2937");
    expect(BLEND.markText).toBe("#FFFFFF");
    expect(BLEND.markPlus).toBe("#DC2626");
    expect(BRAND.header).toBe("#1F2937");
  });

  test("Distro+ teal accents and accessible dark teal", () => {
    expect(BLEND.teal).toBe("#38A69A");
    expect(BLEND.tealHighlight).toBe("#35A79B");
    expect(BLEND.primary).toBe("#287A71");
    expect(BLEND.primaryPressed).toBe("#1F635B");
    expect(BLEND.onPrimary).toBe("#FFFFFF");
  });

  test("GPO red for the + mark, destructive actions and alerts", () => {
    expect(BLEND.alert).toBe("#DC2626");
    expect(BLEND.alertAlt).toBe("#D32027");
    expect(BRAND.accent).toBe("#DC2626");
  });

  test("surfaces, text and borders", () => {
    expect(BLEND.card).toBe("#FFFFFF");
    expect(BLEND.screen).toBe("#F8FAFC");
    expect(BLEND.text).toBe("#111827");
    expect(BLEND.textSecondary).toBe("#374151");
    expect(BLEND.border).toBe("#E5E7EB");
    expect(RADIUS.pill).toBe(9999);
  });

  test("font family tokens: Poppins headings/tabs, Open Sans body/inputs/buttons", () => {
    expect(FONT_FAMILY.heading).toMatch(/^Poppins-/);
    expect(FONT_FAMILY.headingBold).toMatch(/^Poppins-/);
    expect(FONT_FAMILY.tab).toMatch(/^Poppins-/);
    expect(FONT_FAMILY.body).toMatch(/^OpenSans-/);
    expect(FONT_FAMILY.button).toMatch(/^OpenSans-/);
    expect(FONT_FAMILY.input).toMatch(/^OpenSans-/);
  });

  test("src/theme/brand.js re-exports the same tokens", () => {
    expect(theme.BLEND).toBe(BLEND);
    expect(theme.FONT_FAMILY).toBe(FONT_FAMILY);
  });

  test("tokens are frozen", () => {
    expect(Object.isFrozen(BLEND)).toBe(true);
    expect(Object.isFrozen(FONT_FAMILY)).toBe(true);
  });
});

describe("WCAG AA contrast (>= 4.5:1)", () => {
  const pairs = [
    ["white on button teal #287A71", "#FFFFFF", BLEND.primary],
    ["white on pressed teal #1F635B", "#FFFFFF", BLEND.primaryPressed],
    ["white on dark header #1F2937", "#FFFFFF", BLEND.header],
    ["primary text #111827 on white card", BLEND.text, BLEND.card],
    ["primary text #111827 on #F8FAFC screen", BLEND.text, BLEND.screen],
    ["secondary text #374151 on white card", BLEND.textSecondary, BLEND.card],
    ["secondary text #374151 on #F8FAFC screen", BLEND.textSecondary, BLEND.screen],
    ["white on GPO red #DC2626", "#FFFFFF", BLEND.alert],
  ];
  test.each(pairs)("%s", (_label, fg, bg) => {
    expect(theme.contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  test("contrast helper matches known WCAG values", () => {
    expect(theme.contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(theme.contrastRatio("#FFFFFF", "#FFFFFF")).toBeCloseTo(1, 5);
    // Brand teal with white text fails AA, which is why solid buttons use #287A71.
    expect(theme.contrastRatio("#FFFFFF", BLEND.teal)).toBeLessThan(4.5);
  });
});

describe("primary color resolution keeps organization branding", () => {
  test("default / missing accent -> accessible dark teal", () => {
    expect(theme.primaryColor(BRAND.accent)).toBe("#287A71");
    expect(theme.primaryColor(undefined)).toBe("#287A71");
    expect(theme.primaryColor(null)).toBe("#287A71");
    expect(theme.accentColor(BRAND.accent)).toBe("#38A69A");
  });
  test("an organization accent_color still wins", () => {
    expect(theme.primaryColor("#123456")).toBe("#123456");
    expect(theme.accentColor("#123456")).toBe("#123456");
  });
  test("header: org header_color wins, otherwise dark Blend header", () => {
    expect(theme.headerColor(undefined)).toBe("#1F2937");
    expect(theme.headerColor("#222222")).toBe("#222222");
  });
});

describe("no legacy default blue left in Technician screens/components", () => {
  const legacy = /["']#(2563EB|3B82F6|4F46E5|1D4ED8)["']/i;
  test("no #2563EB / #3B82F6 / #4F46E5 / #1D4ED8 literals in Technician src", () => {
    const hits = techFiles
      .filter((p) => rel(p) !== path.join("src", "theme", "brand.js"))
      .filter((p) => legacy.test(fs.readFileSync(p, "utf8")))
      .map(rel);
    expect(hits).toEqual([]);
  });

  test("no other legacy blue tints/shades used as primary accents", () => {
    const other = /["']#(1E40AF|1E3A8A|DBEAFE|EFF6FF|EBF8FF|EEF2FF|BFDBFE|93C5FD|60A5FA)["']/i;
    const hits = techFiles.filter((p) => other.test(fs.readFileSync(p, "utf8"))).map(rel);
    expect(hits).toEqual([]);
  });

  test("the v2 Customer screens are not imported by Technician code", () => {
    expect(fs.existsSync(path.join(ROOT, "src/legacy/customer-v2"))).toBe(true);
    const importers = techFiles.filter((p) => /legacy\/customer-v2/.test(fs.readFileSync(p, "utf8"))).map(rel);
    expect(importers).toEqual([]);
  });
});

describe("PRISM+ brand mark", () => {
  const { BrandMark } = require("../src/components/BrandMark");

  test("renders white PRISM + GPO red +", () => {
    let tree;
    act(() => {
      tree = renderer.create(React.createElement(BrandMark));
    });
    const outer = tree.root.findByProps({ testID: "prism-brand-mark" });
    expect(flatten(outer.props.style).color).toBe("#FFFFFF");
    const plus = tree.root.findByProps({ testID: "prism-brand-mark-plus" });
    expect(plus.props.children).toBe("+");
    expect(flatten(plus.props.style).color).toBe("#DC2626");
    const all = tree.root.findAllByType("Text").map((t) => t.props.children).flat().join("");
    expect(all).toContain("PRISM");
    act(() => tree.unmount());
  });

  // vc15: the PRISM+ mark shows once, in the top tab header (src/app/(tabs)/_layout.jsx). The in-screen
  // subheaders below it (Jobs/Home header, Job header, Settings, Scanner) no longer repeat the mark.
  test("top tab header and the login header show the mark; in-screen subheaders do not repeat it", () => {
    expect(read("src/app/(tabs)/_layout.jsx")).toMatch(/<BrandMark/);
    for (const f of [
      "src/components/JobsScreen/Header.jsx",
      "src/components/JobDetail/JobHeader.jsx",
      "src/app/(tabs)/settings.jsx",
      "src/app/(tabs)/scanner.jsx",
    ]) {
      expect(read(f)).not.toMatch(/<BrandMark/);
    }
    const login = read("src/app/sign-in.jsx");
    expect(login).toMatch(/testID="sign-in-header"/);
    expect(login).toMatch(/<BrandMark/);
    expect(login).toMatch(/header: \{\s*backgroundColor: BLEND\.header/);
    expect(read("src/components/JobsScreen/Header.jsx")).toMatch(/backgroundColor: headerColor\(header\)/);
    expect(read("src/components/JobDetail/JobHeader.jsx")).toMatch(/backgroundColor: headerColor\(header\)/);
    expect(read("src/app/(tabs)/_layout.jsx")).toMatch(/backgroundColor: headerColor\(header\)/);
  });

  test("login Sign in button is teal with a darker pressed state", () => {
    const login = read("src/app/sign-in.jsx");
    expect(login).toMatch(/button: \{\s*backgroundColor: BLEND\.primary/);
    expect(login).toMatch(/buttonPressed: \{ backgroundColor: BLEND\.primaryPressed \}/);
  });

  test("active tab tint uses the accessible dark teal (org accent still honored)", () => {
    expect(read("src/app/(tabs)/_layout.jsx")).toMatch(/tabBarActiveTintColor: primaryColor\(accent\)/);
  });
});

describe("font bundling and fail-safe fallback", () => {
  const fonts = require("../src/theme/fonts");

  beforeEach(() => {
    fonts.__resetBrandFontsForTests();
  });

  test("every font family token maps to a bundled TTF in assets/fonts", () => {
    const assets = fonts.BRAND_FONT_ASSETS;
    for (const fam of Object.values(FONT_FAMILY)) {
      expect(Object.keys(assets)).toContain(fam);
    }
    const files = fs.readdirSync(path.join(ROOT, "assets/fonts")).filter((f) => f.endsWith(".ttf"));
    expect(files.length).toBe(7);
    for (const file of files) {
      const buf = fs.readFileSync(path.join(ROOT, "assets/fonts", file));
      expect(buf.readUInt32BE(0)).toBe(0x00010000); // TrueType
    }
    for (const f of ["Poppins-Regular", "Poppins-Medium", "Poppins-SemiBold", "Poppins-Bold", "OpenSans-Regular", "OpenSans-SemiBold", "OpenSans-Bold"]) {
      expect(fs.existsSync(path.join(ROOT, "assets/fonts", f + ".ttf"))).toBe(true);
    }
  });

  test("no new native modules: expo-font was already a dependency and no google-fonts package was added", () => {
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.dependencies["expo-font"]).toBeDefined();
    expect(Object.keys(pkg.dependencies).filter((d) => /^@expo-google-fonts\/(poppins|open-sans)$/.test(d))).toEqual([]);
  });

  test("loads successfully through expo-font", async () => {
    await expect(fonts.loadBrandFonts()).resolves.toBe(true);
    expect(fonts.areBrandFontsLoaded()).toBe(true);
  });

  test("load failure falls back (never rejects) and status is failed", async () => {
    jest.doMock("expo-font", () => ({
      loadAsync: jest.fn(async () => {
        throw new Error("font load failed");
      }),
    }));
    let mod;
    jest.isolateModules(() => {
      mod = require("../src/theme/fonts");
    });
    await expect(mod.loadBrandFonts()).resolves.toBe(false);
    expect(mod.getBrandFontStatus()).toBe("failed");
    expect(mod.areBrandFontsLoaded()).toBe(false);
    jest.dontMock("expo-font");
  });

  test("missing expo-font API falls back without throwing", async () => {
    jest.doMock("expo-font", () => ({}));
    let mod;
    jest.isolateModules(() => {
      mod = require("../src/theme/fonts");
    });
    await expect(mod.loadBrandFonts()).resolves.toBe(false);
    jest.dontMock("expo-font");
  });

  test("root layout starts font loading without awaiting it and never gates the splash on fonts", () => {
    const layout = read("src/app/_layout.jsx");
    expect(layout).toMatch(/^loadBrandFonts\(\);$/m);
    expect(layout).not.toMatch(/await loadBrandFonts/);
    expect(layout).not.toMatch(/useFonts/);
    // vc16: the splash hides as soon as the startup loading screen mounts / lays out (never gated on
    // fonts), and the root layout makes sure it is hidden once auth is ready (safely, never throws).
    expect(layout).toMatch(/if \(isReady\) \{\s*hideNativeSplashSafely\(\);/);
    expect(read("src/components/StartupLoadingScreen.jsx")).toMatch(/SplashScreen\.hideAsync\(\)/);
  });

  test("BrandMark uses the system font until fonts load, then Poppins Bold", async () => {
    const { BrandMark } = require("../src/components/BrandMark");
    let tree;
    act(() => {
      tree = renderer.create(React.createElement(BrandMark));
    });
    const before = flatten(tree.root.findByProps({ testID: "prism-brand-mark" }).props.style).fontFamily;
    expect(before).toBeUndefined();
    await act(async () => {
      await fonts.loadBrandFonts();
    });
    const after = flatten(tree.root.findByProps({ testID: "prism-brand-mark" }).props.style).fontFamily;
    expect(after).toBe(FONT_FAMILY.headingBold);
    act(() => tree.unmount());
  });
});

describe("existing behavior preserved (style-only change)", () => {
  test("MQA-24: Delete account stays tucked under collapsed gray Manage Account", () => {
    const s = read("src/app/(tabs)/settings.jsx");
    expect(s).toMatch(/settings-manage-account-section/);
    expect(s).toMatch(/const \[manageAccountOpen, setManageAccountOpen\] = useState\(false\)/);
    const idx = s.indexOf('testID="settings-delete-account"');
    expect(idx).toBeGreaterThan(s.indexOf("Manage Account"));
    const link = s.slice(idx, idx + 400);
    expect(link).toMatch(/color: "#9CA3AF"/);
    expect(link).not.toMatch(/DC2626|EF4444|BLEND\.alert/);
  });

  test("MQA-13 / MQA-25: camera capture only, no editing, no library picker", () => {
    const hook = read("src/hooks/usePhotoCapture.js");
    expect(hook).toMatch(/allowsEditing: false/);
    expect(hook).toMatch(/launchCameraAsync/);
    expect(hook).not.toMatch(/launchImageLibraryAsync/);
    for (const p of techFiles) {
      expect(fs.readFileSync(p, "utf8")).not.toMatch(/launchImageLibraryAsync/);
    }
  });

  test("MQA-14: staged batch upload UI still present", () => {
    expect(read("src/components/JobDetail/PhotoSection.jsx")).toMatch(/Upload/);
  });

  test("feature flags untouched", () => {
    const hits = techFiles.filter((p) => /OFFLINE_STATUS_QUEUE_ENABLED\s*=\s*false/.test(fs.readFileSync(p, "utf8")));
    expect(hits.length).toBeGreaterThan(0);
    const on = techFiles.filter((p) => /OFFLINE_STATUS_QUEUE_ENABLED\s*=\s*true/.test(fs.readFileSync(p, "utf8")));
    expect(on).toEqual([]);
  });
});
