// Sign-in credentials: autofill off, failed attempt shows the trimmed email
// that was sent (never the password), password visibility toggle, and the
// client sends the password unchanged.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-router", () => ({ router: { replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false } }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("lucide-react-native", () => {
  const R = require("react");
  return new Proxy({}, { get: (_, name) => (name === "__esModule" ? false : (props) => R.createElement("Icon", { ...props, testID: props.testID || String(name) })) });
});

const mockSignIn = jest.fn(async () => ({ profile: { id: "u1" }, flags: {} }));
jest.mock("@/api", () => ({
  apiClient: {
    logout: jest.fn(async () => {}),
    signIn: (...a) => mockSignIn(...a),
    subscribeForcedSignOut: () => () => {},
    loadSession: jest.fn(),
  },
  isAuthRequiredError: () => false,
  tokenStorage: { hasRefreshToken: jest.fn(async () => false) },
}));
jest.mock("@/utils/unsyncedChanges", () => ({
  confirmDiscardUnsynced: jest.fn(async () => true),
}));

import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import SignInScreen from "../src/app/sign-in";
import { createApiClient } from "../src/api/client";

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const trees = [];
const render = async () => {
  let t;
  await act(async () => { t = renderer.create(<SignInScreen />); });
  trees.push(t);
  return t;
};

const host = (tree, testID) => {
  const matches = tree.root.findAll((n) => n.props?.testID === testID);
  return matches.find((n) => typeof n.props?.onPress === "function" || typeof n.props?.onChangeText === "function")
    || matches.find((n) => typeof n.type === "string")
    || matches[0];
};

const textOf = (tree) => {
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    const kids = n.children || [];
    if (n.type === "Text") out.push(kids.filter((c) => typeof c === "string").join(""));
    kids.forEach(walk);
  };
  walk(tree.toJSON());
  return out.join("\n");
};

async function fill(tree, email, password) {
  await act(async () => {
    host(tree, "sign-in-email").props.onChangeText(email);
    host(tree, "sign-in-password").props.onChangeText(password);
  });
}

async function submit(tree) {
  await act(async () => { await host(tree, "sign-in-submit").props.onPress(); });
}

beforeEach(() => {
  mockSignIn.mockReset();
  mockSignIn.mockImplementation(async () => ({ profile: { id: "u1" }, flags: {} }));
});

afterEach(() => {
  while (trees.length) {
    const t = trees.pop();
    act(() => t.unmount());
  }
});

describe("sign-in fields", () => {
  test("email and password autofill are off; email keeps the email keyboard and both keep no-capitalize / no-correct", async () => {
    const t = await render();
    const email = host(t, "sign-in-email");
    const password = host(t, "sign-in-password");
    for (const field of [email, password]) {
      expect(field.props.autoComplete).toBe("off");
      expect(field.props.importantForAutofill).toBe("no");
      expect(field.props.textContentType).toBe("none");
      expect(field.props.autoCapitalize).toBe("none");
      expect(field.props.autoCorrect).toBe(false);
    }
    expect(email.props.keyboardType).toBe("email-address");
    expect(password.props.secureTextEntry).toBe(true);
    expect(password.props.maxLength).toBeUndefined();
    expect(email.props.maxLength).toBeUndefined();
  });

  test("source: sign-in and api client never trim, lowercase, or cap the password", () => {
    const screen = read("src/app/sign-in.jsx");
    const client = read("src/api/client.js");
    expect(screen).toMatch(/apiClient\.signIn\(\{ email, password \}\)/);
    expect(screen).not.toMatch(/password\s*\.\s*(trim|toLowerCase|toUpperCase|normalize|slice|substring|substr)\s*\(/);
    expect(screen).not.toMatch(/setPassword\([^)]*\.(trim|toLowerCase)/);
    expect(client).toMatch(/body:\s*JSON\.stringify\(\{\s*email:\s*email\s*\?\?\s*username,\s*password\s*\}\)/);
    const signInFn = client.slice(client.indexOf("async function signIn"), client.indexOf("async function fetchBootstrapFlags"));
    expect(signInFn).not.toMatch(/password\s*\.\s*(trim|toLowerCase|toUpperCase|normalize|slice|substring)/);
    expect(signInFn).not.toMatch(/email\s*\.\s*(trim|toLowerCase|toUpperCase|normalize)/);
  });
});

describe("password visibility toggle", () => {
  test("password is hidden by default; tapping the eye shows the typed password, tapping again hides it", async () => {
    const t = await render();
    const password = () => host(t, "sign-in-password");
    const toggle = () => host(t, "sign-in-password-toggle");

    expect(password().props.secureTextEntry).toBe(true);
    expect(toggle().props.accessibilityLabel).toBe("Show password");

    await act(async () => { password().props.onChangeText("  Secret Pass  "); });
    expect(password().props.value).toBe("  Secret Pass  ");
    expect(password().props.secureTextEntry).toBe(true);

    await act(async () => { toggle().props.onPress(); });
    expect(password().props.secureTextEntry).toBe(false);
    expect(password().props.value).toBe("  Secret Pass  ");
    expect(toggle().props.accessibilityLabel).toBe("Hide password");

    await act(async () => { toggle().props.onPress(); });
    expect(password().props.secureTextEntry).toBe(true);
    expect(password().props.value).toBe("  Secret Pass  ");
    expect(toggle().props.accessibilityLabel).toBe("Show password");
  });
});

describe("failed sign-in shows the email that was sent", () => {
  test("shows the trimmed email under the error and never the password or its length", async () => {
    mockSignIn.mockRejectedValueOnce(Object.assign(new Error("Invalid email or password"), { status: 401 }));
    const t = await render();
    const typedPassword = "  stage-secret  ";
    await fill(t, "  Bryan@GpoPlus.com  ", typedPassword);
    await submit(t);

    expect(mockSignIn).toHaveBeenCalledTimes(1);
    expect(mockSignIn).toHaveBeenCalledWith({ email: "Bryan@GpoPlus.com", password: typedPassword });

    const visible = textOf(t);
    expect(visible).toContain("Invalid email or password");
    expect(visible).toContain("Tried: Bryan@GpoPlus.com");
    expect(visible).not.toContain(typedPassword);
    expect(visible).not.toContain("stage-secret");
    expect(visible).not.toMatch(/password length|characters/i);
    expect(host(t, "sign-in-attempted-email")).toBeTruthy();
  });

  test("does not lowercase or otherwise rewrite a mixed-case email the web login would send", async () => {
    const t = await render();
    await fill(t, "Bryan+admin@GpoPlus.com", "unchanged-password");
    await submit(t);
    expect(mockSignIn).toHaveBeenCalledWith({
      email: "Bryan+admin@GpoPlus.com",
      password: "unchanged-password",
    });
  });

  test("sends a password with leading and trailing spaces exactly as typed", async () => {
    const t = await render();
    await fill(t, "tech@example.com", "  keep spaces  ");
    await submit(t);
    expect(mockSignIn).toHaveBeenCalledWith({
      email: "tech@example.com",
      password: "  keep spaces  ",
    });
  });
});

describe("api client signIn body", () => {
  function memoryStorage() {
    const data = {};
    return {
      async getAccessToken() { return data.accessToken ?? null; },
      async getRefreshToken() { return data.refreshToken ?? null; },
      async saveTokenPair({ accessToken, refreshToken }) {
        data.accessToken = accessToken;
        data.refreshToken = refreshToken;
      },
      async wipe() {
        delete data.accessToken;
        delete data.refreshToken;
      },
      async hasRefreshToken() { return Boolean(data.refreshToken); },
    };
  }

  function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  test("POST /v1/auth/token sends JSON {email, password} with the password unchanged", async () => {
    process.env.EXPO_PUBLIC_API_BASE_URL = "https://api.example.test";
    const password = "  p@ss w0rd!  ";
    const email = "Bryan@GpoPlus.com";
    const fetchImpl = jest.fn(async (url, init) => {
      const href = String(url);
      if (href.endsWith("/v1/auth/token")) {
        expect(init.method).toBe("POST");
        expect(init.headers["Content-Type"]).toBe("application/json");
        expect(JSON.parse(init.body)).toEqual({ email, password });
        expect(Object.keys(JSON.parse(init.body)).sort()).toEqual(["email", "password"]);
        return jsonResponse({
          access_token: "access-1",
          refresh_token: "refresh-1",
          user: { id: "u1", name: "Pat" },
        });
      }
      if (href.endsWith("/v1/me")) {
        return jsonResponse({ id: "u1", name: "Pat", role: "Technician", organizationId: "org1", permissions: [] });
      }
      if (href.endsWith("/v1/bootstrap")) {
        return jsonResponse({ feature_flags: {}, role: { name: "Technician", permissions: [] } });
      }
      return jsonResponse({}, 500);
    });
    const client = createApiClient({
      fetchImpl,
      storage: memoryStorage(),
      getBaseUrl: () => "https://api.example.test",
      clearUserData: async () => {},
      profileCacheEnabled: false,
    });
    await client.signIn({ email, password });
    const tokenCall = fetchImpl.mock.calls.find(([url]) => String(url).endsWith("/v1/auth/token"));
    expect(tokenCall).toBeTruthy();
    expect(JSON.parse(tokenCall[1].body).password).toBe(password);
  });
});
