// QA B13 (stage): after sign-in every tab screen crashed with
// "TypeError: (0, u.default) is not a function". Five screens default-imported
// src/utils/useUser, which only had a named `useUser` export.
// These tests render each tab screen with a signed-in session, the REAL useUser
// module and a stubbed /v1 client, and assert that none throws. A static check
// also fails if any file default-imports the user hook again.
const fs = require("fs");
const path = require("path");

// QA (PR #43 gate): the first job/[id] render compiles a large module graph; under a loaded full-suite run it
// exceeded the 5 s default (2/2 full runs), which also failed the /v1/me check after it. Give renders room.
jest.setTimeout(30000);

jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
// The real Sentry SDK starts a timer on import that keeps jest alive.
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }) => children,
  SafeAreaView: ({ children }) => children,
}));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ id: "job-1" }),
  Redirect: () => null,
  Link: ({ children }) => children,
}));
jest.mock("lucide-react-native", () => {
  const R = require("react");
  return new Proxy({}, { get: () => () => R.createElement("Icon") });
});

// /v1 client: the REAL createV1Api (adapters, error mapping) over a fake transport,
// so no network is used. /v1/me answers as a signed-in technician, the job detail
// answers with an assigned job, and every other path answers 200 with an empty,
// list-friendly body.
const mockMe = { id: "u1", name: "Pat Tech", email: "pat@example.invalid", role: "Technician", organization_id: "o1", permissions: [] };
const mockRequests = [];
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const bodyFor = (p) => {
    const path = String(p).split("?")[0];
    if (path === "/v1/me") return mockMe;
    if (path === "/v1/jobs/job-1") return { id: "job-1", status: "pending", title: "Fix unit", assignee_ids: ["u1"] };
    return { items: [], data: [], activities: [], total: 0 };
  };
  const request = async (p, init) => {
    mockRequests.push([String(p), init && init.method]);
    const text = JSON.stringify(bodyFor(p));
    return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text), headers: { get: () => null } };
  };
  return { ...actual, v1: actual.createV1Api(request) };
});

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;

const ROOT = path.join(__dirname, "..");
const TAB_SCREENS = ["home", "index", "jobs", "job/[id]", "settings", "schedule", "photos", "sales", "scanner"];

function signIn() {
  const { useAuthStore } = require("../src/utils/auth/store");
  useAuthStore.setState({
    isReady: true,
    isAuthenticated: true,
    user: { id: mockMe.id, role: mockMe.role, organizationId: mockMe.organization_id },
  });
}

async function renderScreen(name) {
  const Screen = require(`../src/app/(tabs)/${name}`).default;
  const QC = require("@tanstack/react-query");
  const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  let tree;
  await act(async () => {
    tree = renderer.create(
      React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen)),
    );
  });
  // Let the /v1/me effect resolve and re-render with the signed-in user.
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return { tree, client };
}

describe("QA B13: every tab screen renders after sign-in (real useUser, stubbed /v1)", () => {
  beforeEach(() => signIn());

  test("the user hook module exports a callable named useUser (and the default alias)", () => {
    const mod = require("../src/utils/useUser");
    expect(typeof mod.useUser).toBe("function");
    expect(mod.default).toBe(mod.useUser);
  });

  test.each(TAB_SCREENS)("tab screen %s renders signed in without throwing", async (name) => {
    const errors = [];
    const spy = jest.spyOn(console, "error").mockImplementation((...a) => { errors.push(a.map(String).join(" ")); });
    let out;
    try {
      out = await renderScreen(name);
    } finally {
      spy.mockRestore();
    }
    const { tree, client } = out;
    // A render-phase throw is logged by React as "The above error occurred..." and
    // would have rejected renderScreen; also fail on the B13 TypeError text.
    expect(errors.filter((e) => /is not a function|The above error occurred/.test(e))).toEqual([]);
    await act(async () => tree.unmount());
    client.clear();
  });

  test("screens that use the user hook really fetched /v1/me as the signed-in user", async () => {
    mockRequests.length = 0;
    const { tree, client } = await renderScreen("settings");
    expect(mockRequests.some(([p]) => p === "/v1/me")).toBe(true);
    await act(async () => tree.unmount());
    client.clear();
  });
});

// Static guard: no source file may default-import the user hook.
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(jsx?|tsx?)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("QA B13: no file default-imports the user hook", () => {
  // Matches `import useUser from "@/utils/useUser"`, `import X, { y } from "../utils/useUser"`,
  // `import X from "./useUser"` (any default binding name) for src/utils/useUser.
  const DEFAULT_IMPORT = /import\s+(?!type\b)[A-Za-z_$][\w$]*\s*(?:,\s*\{[^}]*\}\s*)?from\s*["']([^"']*\/useUser|\.\/useUser|@\/utils\/useUser)["']/g;
  const sources = [...walk(path.join(ROOT, "src")), path.join(ROOT, "index.web.tsx")].filter((f) => fs.existsSync(f));

  test("src/ and app routes import { useUser } by name only", () => {
    const offenders = [];
    for (const f of sources) {
      const src = fs.readFileSync(f, "utf8");
      for (const m of src.matchAll(DEFAULT_IMPORT)) {
        const line = src.slice(0, m.index).split("\n").length;
        offenders.push(`${path.relative(ROOT, f)}:${line}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("the five tab screens from B13 use the named import", () => {
    for (const s of ["home", "index", "jobs", "job/[id]", "settings"]) {
      const src = fs.readFileSync(path.join(ROOT, "src/app/(tabs)", `${s}.jsx`), "utf8");
      expect(src).toMatch(/import\s*\{\s*useUser\s*\}\s*from\s*["']@\/utils\/useUser["']/);
    }
  });
});
