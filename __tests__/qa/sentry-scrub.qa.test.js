// QA (Prism QA & Test) - adversarial scrubber tests for beforeSend / beforeBreadcrumb.
// All "secrets" below are fake fixtures.
// Known-defect tests use test.failing (they pass while the defect exists). When Mobile fixes a
// defect, flip test.failing -> test for that ID. IDs match /workspace/qa/sentry-verify/report.md.
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));

const SECRET = "qaFAKEsecret9f8e7d6c5b4a";
const JWT = "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1LTQyIiwib3JnIjoibzcifQ.qaFAKEsig_-0123456789";
const EMAIL = "jane.tech+qa@example.co.uk";
const PHONES = ["+1 (555) 010-4477", "555.010.4477", "5550104477", "555-010-4477"];
const ADDRESS = "1234 Elm Street, Springfield, IL 62704";

let m;
let opts;
beforeAll(() => {
  process.env.EXPO_PUBLIC_SENTRY_DSN = "http://publickey@127.0.0.1:9/1";
  let Sentry;
  jest.isolateModules(() => { Sentry = require("@sentry/react-native"); m = require("../../src/utils/crashReporting"); });
  m.initCrashReporting();
  opts = Sentry.init.mock.calls[0][0];
});
afterAll(() => { delete process.env.EXPO_PUBLIC_SENTRY_DSN; });

const send = (e) => opts.beforeSend(JSON.parse(JSON.stringify(e)), {});
const crumb = (b) => opts.beforeBreadcrumb(JSON.parse(JSON.stringify(b)), {});
const expectClean = (obj, extra = []) => {
  const s = JSON.stringify(obj);
  for (const bad of [SECRET, JWT, EMAIL, ...extra]) expect(s).not.toContain(bad);
};

describe("QA (c) beforeSend: request", () => {
  test("auth/cookie/api-key/idempotency headers, cookies, body, query string removed; url de-queried", () => {
    const out = send({
      request: {
        url: `https://api.example.com/v1/jobs/1?access_token=${SECRET}&q=x`,
        method: "POST",
        headers: { Authorization: `Bearer ${SECRET}`, Cookie: `sid=${SECRET}`, "Set-Cookie": `sid=${SECRET}`, "X-Api-Key": SECRET, "Idempotency-Key": SECRET },
        cookies: { sid: SECRET },
        data: { email: EMAIL, password: SECRET },
        query_string: `access_token=${SECRET}`,
        env: { REMOTE_ADDR: "203.0.113.9" },
      },
    });
    expectClean(out, ["203.0.113.9"]);
    expect(out.request.url).toBe("https://api.example.com/v1/jobs/1");
    expect(out.request.headers).toBeUndefined();
    expect(out.request.data).toBeUndefined();
  });
});

describe("QA (c) beforeSend: strings", () => {
  test("bearer/basic/token creds, JWT, signed S3 + upload URLs, PDF token, emails, phones in message + exception values", () => {
    const msg = [
      `Authorization: Bearer ${SECRET}`, `Basic ${SECRET}`, `Token ${SECRET}`, JWT,
      `https://bucket.s3.amazonaws.com/org/1/job/2/p.jpg?X-Amz-Algorithm=AWS4&X-Amz-Credential=${SECRET}&X-Amz-Signature=${SECRET}`,
      `https://uploads.example.com/put?token=${SECRET}`,
      `https://api.example.com/v1/documents/pdf/${SECRET}`,
      `https://cdn.example.com/invoices/INV-9.pdf?sig=${SECRET}`,
      `access_token=${SECRET} refresh_token=${SECRET} idempotency_key=${SECRET}`,
      EMAIL, ...PHONES,
    ].join(" | ");
    const out = send({
      message: msg,
      logentry: { message: msg, params: [EMAIL, `token=${SECRET}`] },
      exception: { values: [{ type: "Error", value: msg }, { type: "TypeError", value: `fetch ${JWT}` }] },
    });
    expectClean(out, ["X-Amz-Signature=", "X-Amz-Credential=", ...PHONES]);
    expect(out.exception.values[0].type).toBe("Error");
    expect(out.message).toContain("https://api.example.com/v1/documents/pdf/[Filtered]");
  });

  test.failing("[D5b] street address in free text is scrubbed", () => {
    const out = send({ message: `Geocode failed for ${ADDRESS}`, exception: { values: [{ type: "Error", value: `no route to ${ADDRESS}` }] } });
    expectClean(out, ["1234 Elm Street"]);
  });

  test("[D3] JSON-ish response text inside an error message: password/secret values scrubbed", () => {
    const out = send({ exception: { values: [{ type: "Error", value: `Sign in failed: {"username":"jtech","password":"${SECRET}"}` }] } });
    expectClean(out);
  });

  test("[D3] header-style 'Idempotency-Key: <value>' / 'Cookie: sid=<value>' lines in a message are scrubbed", () => {
    const out = send({ message: `retry with Idempotency-Key: ${SECRET}; Cookie: sid=${SECRET}` });
    expectClean(out);
  });
});

describe("QA (c) beforeSend: user / extra / contexts / tags", () => {
  test("user reduced to {id, org_id}", () => {
    const out = send({ user: { id: 42, org_id: "o7", email: EMAIL, username: "jtech", name: "Jane Tech", ip_address: "203.0.113.9", segment: "x" } });
    expect(out.user).toEqual({ id: "42", org_id: "o7" });
  });

  test("user without id/org_id is dropped entirely", () => {
    const out = send({ user: { email: EMAIL, ip_address: "{{auto}}" } });
    expect(out.user).toBeUndefined();
  });

  test("sensitive keys in extra/contexts/tags filtered at any depth; bodies removed", () => {
    const out = send({
      extra: {
        headers: { authorization: `Bearer ${SECRET}`, "x-api-key": SECRET, "idempotency_key": SECRET, cookie: SECRET },
        tokens: { accessToken: SECRET, refresh_token: SECRET, id_token: SECRET },
        upload: { signed_url: `https://x/${SECRET}`, presignedUrl: `https://x/${SECRET}`, storage_key: `org/1/job/2/${SECRET}` },
        response_body: { email: EMAIL }, requestBody: SECRET, payload: { a: SECRET }, nested: [{ body: SECRET, data: { email: EMAIL } }],
        customer: { email: EMAIL, phone_number: PHONES[0], first_name: "Jane", last_name: "Tech", address: ADDRESS },
        note: `call ${PHONES[1]} or mail ${EMAIL}`,
        status: 500,
      },
      contexts: {
        response: { status_code: 500, body: SECRET },
        device: { name: "Jane Tech's iPhone", model: "iPhone15,2" },
        profile: { email: EMAIL, displayName: "Jane Tech", session: SECRET },
      },
      tags: { endpoint: `/v1/documents/pdf/${SECRET}`, who: EMAIL, jwt: JWT },
    });
    expectClean(out, ["Jane Tech", ...PHONES.slice(0, 2), "1234 Elm"]);
    expect(out.extra.status).toBe(500);
    expect(out.contexts.response).toBeUndefined();
    expect(out.contexts.device.model).toBe("iPhone15,2");
  });

  test("[D5] PII under generic keys (name, street, address_line1) is filtered", () => {
    const out = send({ extra: { customer: { name: "Jane Tech", street: "1234 Elm Street", address_line1: "1234 Elm Street", zip: "62704" } } });
    expectClean(out, ["Jane Tech", "1234 Elm Street"]);
  });

  test("[D6] stack frame vars are scrubbed", () => {
    const out = send({ exception: { values: [{ type: "Error", value: "x", stacktrace: { frames: [{ function: "f", vars: { token: SECRET, email: EMAIL } }] } }] } });
    expectClean(out);
  });
});

describe("QA (c) beforeBreadcrumb", () => {
  test("fetch / xhr: url de-queried, bodies removed, status kept", () => {
    const f = crumb({ type: "http", category: "fetch", data: { method: "POST", url: `https://uploads.example.com/o/1?X-Amz-Signature=${SECRET}&token=${SECRET}`, status_code: 201, body: { email: EMAIL }, request_body: SECRET, response_body: SECRET } });
    expectClean(f, ["X-Amz-Signature"]);
    expect(f.data.url).toBe("https://uploads.example.com/o/1");
    expect(f.data.status_code).toBe(201);
    const x = crumb({ type: "http", category: "xhr", data: { method: "GET", url: `https://api.example.com/v1/documents/pdf/${SECRET}?download=1`, status_code: 200, request_body_size: 10, data: SECRET } });
    expectClean(x);
    expect(x.data.url).toBe("https://api.example.com/v1/documents/pdf/[Filtered]");
  });

  test("console / navigation / ui crumbs: messages, arguments, from/to scrubbed", () => {
    const c = crumb({ category: "console", level: "error", message: `Error saving signature for ${EMAIL} Bearer ${SECRET}`, data: { logger: "console", arguments: [`token=${SECRET}`, { email: EMAIL, authorization: SECRET }, JWT] } });
    expectClean(c);
    const n = crumb({ category: "navigation", data: { from: `/jobs/1?token=${SECRET}`, to: `https://x.example.com/pdf?sig=${SECRET}` } });
    expectClean(n);
  });

  test("returns crumbs (does not drop all) and passes non-objects through", () => {
    expect(crumb({ category: "ui.click", message: "Complete job" }).message).toBe("Complete job");
  });
});
