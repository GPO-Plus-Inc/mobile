// Multi-case planogram grouping, per-case count separation (including shared planogram),
// bidirectional overrides (0..1000 with required reason), and isolated API contract adapter.
jest.setTimeout(30000);
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ id: "job-mc-1" }),
  Redirect: () => null,
}));
jest.mock("lucide-react-native", () => {
  const R = require("react");
  return new Proxy({}, { get: () => () => R.createElement("Icon") });
});

const React = require("react");
const fs = require("fs");
const path = require("path");
const { create, act } = require("react-test-renderer");

const contract = require("../src/api/planogramMultiCaseContract");
const planogram = require("../src/utils/planogram");
const { createV1Api } = require("../src/api/v1");
const { PlanogramEnforcementSection } = require("../src/components/JobDetail/PlanogramEnforcementSection");

const CASE_A = "a".repeat(24);
const CASE_B = "b".repeat(24);
const PG_SHARED = "1".repeat(24);
const PG_TWO = "2".repeat(24);

const trees = [];
afterEach(() => {
  while (trees.length) {
    const t = trees.pop();
    act(() => t.unmount());
  }
});

async function renderNode(el) {
  let tree;
  await act(async () => {
    tree = create(el);
  });
  trees.push(tree);
  return tree;
}

function findByTestID(tree, id) {
  const matches = tree.root.findAll((n) => n.props && n.props.testID === id);
  return matches[0] || null;
}

function allTexts(tree) {
  return tree.root
    .findAll((n) => n.type === "Text")
    .map((n) => (Array.isArray(n.props.children) ? n.props.children.join("") : String(n.props.children ?? "")));
}

async function press(tree, id) {
  const node = findByTestID(tree, id);
  if (!node) throw new Error("Missing testID: " + id);
  await act(async () => {
    await node.props.onPress();
  });
}

async function type(tree, id, value) {
  const node = findByTestID(tree, id);
  if (!node) throw new Error("Missing testID: " + id);
  await act(async () => {
    await node.props.onChangeText(value);
  });
}

function disabledOf(tree, id) {
  const node = findByTestID(tree, id);
  if (!node) throw new Error("Missing testID: " + id);
  return Boolean(node.props.disabled);
}

function makeFakeApi() {
  const calls = [];
  const request = async (p, init) => {
    const pathOnly = String(p).split("?")[0];
    const method = (init && init.method) || "GET";
    const body = init && init.body !== undefined ? JSON.parse(init.body) : undefined;
    calls.push({ path: pathOnly, method, body });
    const data = {
      jobId: "job-mc-1",
      hasPlanogram: true,
      compliance: { items: body?.items || [] },
    };
    const text = JSON.stringify(data);
    return {
      ok: true,
      status: 200,
      text: async () => text,
      json: async () => data,
      headers: { get: () => null },
    };
  };
  return { api: createV1Api(request), calls };
}

function makeJob(pgOverrides) {
  return {
    id: "job-mc-1",
    status: "in_progress",
    planogramEnforcement: { enforced: true, planogramId: PG_SHARED },
    planogram: {
      id: PG_SHARED,
      name: "Beverage Displays",
      generation: 4,
      cases: [],
      items: [],
      ...pgOverrides,
    },
  };
}

describe("isolated API contract adapter (planogramMultiCaseContract)", () => {
  test("planogramItemKey separates identical raw itemIds across cases and leaves case-prefixed/legacy ids intact", () => {
    expect(contract.planogramItemKey({ itemId: "cola" })).toBe("cola");
    expect(contract.planogramItemKey({ caseId: CASE_A, itemId: CASE_A + ":cola" })).toBe(CASE_A + ":cola");
    expect(contract.planogramItemKey({ caseId: CASE_A, itemId: PG_SHARED + ":cola" })).toBe(CASE_A + "::" + PG_SHARED + ":cola");
    expect(contract.planogramItemKey({ caseId: CASE_B, itemId: PG_SHARED + ":cola" })).toBe(CASE_B + "::" + PG_SHARED + ":cola");
    expect(contract.planogramItemKey({ caseId: CASE_A, itemId: PG_SHARED + ":cola" }))
      .not.toBe(contract.planogramItemKey({ caseId: CASE_B, itemId: PG_SHARED + ":cola" }));
  });

  test("stripCasePrefix removes redundant leading case label", () => {
    expect(contract.stripCasePrefix("Front Cooler · Cola", "Front Cooler")).toBe("Cola");
    expect(contract.stripCasePrefix("Front Cooler - Water", "Front Cooler")).toBe("Water");
    expect(contract.stripCasePrefix("Cola", "Front Cooler")).toBe("Cola");
    expect(contract.stripCasePrefix("Front Cooler · ", "Front Cooler")).toBe("Front Cooler ·");
  });

  test("groupPlanogramItemsByCase preserves case order and keeps two cases with same planogramId separate", () => {
    const pg = {
      id: PG_SHARED,
      cases: [
        { caseId: CASE_A, planogramId: PG_SHARED, label: "Front Cooler" },
        { caseId: CASE_B, planogramId: PG_SHARED, label: "Back Cooler" },
      ],
    };
    const items = [
      { itemId: PG_SHARED + ":cola", caseId: CASE_B, planogramId: PG_SHARED, caseLabel: "Back Cooler", name: "Back Cooler · Cola", requiredQty: 6 },
      { itemId: PG_SHARED + ":cola", caseId: CASE_A, planogramId: PG_SHARED, caseLabel: "Front Cooler", name: "Front Cooler · Cola", requiredQty: 6 },
    ];
    const sections = contract.groupPlanogramItemsByCase(pg, items);
    expect(sections).toHaveLength(2);
    expect(sections[0].label).toBe("Front Cooler");
    expect(sections[0].caseId).toBe(CASE_A);
    expect(sections[0].items).toHaveLength(1);
    expect(sections[1].label).toBe("Back Cooler");
    expect(sections[1].caseId).toBe(CASE_B);
    expect(sections[1].items).toHaveLength(1);
  });

  test("groupPlanogramItemsByCase returns one ungrouped section for legacy single-planogram jobs", () => {
    const items = [{ itemId: "cola", name: "Cola", requiredQty: 5 }];
    const sections = contract.groupPlanogramItemsByCase({ id: PG_SHARED, items }, items);
    expect(sections).toHaveLength(1);
    expect(sections[0].isCaseSection).toBe(false);
    expect(sections[0].label).toBeNull();
  });

  test("parseScopedCellId and buildScopedCellMeta handle caseId + planogramId + generation", () => {
    const parsed = contract.parseScopedCellId(CASE_A + "_" + PG_SHARED + "g7_r1c2");
    expect(parsed).toEqual({ caseId: CASE_A, planogramId: PG_SHARED, generation: 7, cellId: "r1c2" });
    expect(contract.buildScopedCellMeta(parsed)).toEqual({ caseId: CASE_A, planogramId: PG_SHARED, generation: 7 });
  });
});

describe("display case grouping UI", () => {
  test("groups items under a Blend heading per display case with per-case progress and strips redundant prefix", async () => {
    const { api } = makeFakeApi();
    const cases = [
      { caseId: CASE_A, planogramId: PG_SHARED, label: "Front Cooler" },
      { caseId: CASE_B, planogramId: PG_TWO, label: "Checkout Rack" },
    ];
    const items = [
      { itemId: PG_SHARED + ":cola", caseId: CASE_A, planogramId: PG_SHARED, caseLabel: "Front Cooler", name: "Front Cooler · Cola", requiredQty: 6 },
      { itemId: PG_SHARED + ":water", caseId: CASE_A, planogramId: PG_SHARED, caseLabel: "Front Cooler", name: "Front Cooler · Water", requiredQty: 4 },
      { itemId: PG_TWO + ":chips", caseId: CASE_B, planogramId: PG_TWO, caseLabel: "Checkout Rack", name: "Checkout Rack · Chips", requiredQty: 8 },
    ];
    const tree = await renderNode(
      React.createElement(PlanogramEnforcementSection, {
        job: makeJob({ cases, items }),
        hasBeforePhoto: true,
        api,
      }),
    );

    expect(findByTestID(tree, "planogram-case-heading-" + CASE_A)).toBeTruthy();
    expect(findByTestID(tree, "planogram-case-heading-" + CASE_B)).toBeTruthy();
    expect(findByTestID(tree, "planogram-case-progress-" + CASE_A).props.children).toBe("0 of 2 counted");
    expect(findByTestID(tree, "planogram-case-progress-" + CASE_B).props.children).toBe("0 of 1 counted");

    const renderedTexts = allTexts(tree);
    expect(renderedTexts).toContain("Front Cooler");
    expect(renderedTexts).toContain("Checkout Rack");
    expect(renderedTexts).toContain("Cola");
    expect(renderedTexts).not.toContain("Front Cooler · Cola");

    // Counting one item in Front Cooler updates only Front Cooler's progress
    await press(tree, "planogram-zero-" + contract.planogramItemKey(items[0]));
    expect(findByTestID(tree, "planogram-case-progress-" + CASE_A).props.children).toBe("1 of 2 counted");
    expect(findByTestID(tree, "planogram-case-progress-" + CASE_B).props.children).toBe("0 of 1 counted");
  });

  test("legacy single-planogram job renders no case heading", async () => {
    const { api } = makeFakeApi();
    const job = {
      id: "job-mc-1",
      status: "in_progress",
      planogramEnforcement: { enforced: true, planogramId: PG_SHARED },
      planogram: { id: PG_SHARED, name: "Legacy Rack", items: [{ itemId: "cola", name: "Cola", requiredQty: 5 }] },
    };
    const tree = await renderNode(
      React.createElement(PlanogramEnforcementSection, { job, hasBeforePhoto: true, api }),
    );
    const headings = tree.root.findAll((n) => n.props && typeof n.props.testID === "string" && n.props.testID.startsWith("planogram-case-heading-"));
    expect(headings).toHaveLength(0);
  });
});

describe("shared planogram across two display cases", () => {
  test("keeps counts, overrides, and saved payload separate when two cases share the same planogramId and raw itemId", async () => {
    const { api, calls } = makeFakeApi();
    const cases = [
      { caseId: CASE_A, planogramId: PG_SHARED, label: "Front Cooler" },
      { caseId: CASE_B, planogramId: PG_SHARED, label: "Back Cooler" },
    ];
    const itemIdA = CASE_A + ":" + PG_SHARED + ":cola";
    const itemIdB = CASE_B + ":" + PG_SHARED + ":cola";
    const items = [
      { itemId: itemIdA, caseId: CASE_A, planogramId: PG_SHARED, caseLabel: "Front Cooler", name: "Front Cooler · Cola", requiredQty: 10 },
      { itemId: itemIdB, caseId: CASE_B, planogramId: PG_SHARED, caseLabel: "Back Cooler", name: "Back Cooler · Cola", requiredQty: 10 },
    ];
    const keyA = contract.planogramItemKey(items[0]);
    const keyB = contract.planogramItemKey(items[1]);
    expect(keyA).not.toBe(keyB);

    const tree = await renderNode(
      React.createElement(PlanogramEnforcementSection, {
        job: makeJob({ cases, items }),
        hasBeforePhoto: true,
        api,
      }),
    );

    // Set different counts per case
    await type(tree, "planogram-count-" + keyA, "2"); // suggested +8
    await type(tree, "planogram-count-" + keyB, "9"); // suggested +1
    expect(findByTestID(tree, "planogram-count-" + keyA).props.value).toBe("2");
    expect(findByTestID(tree, "planogram-count-" + keyB).props.value).toBe("9");

    // Override only Back Cooler (raise from 1 to 15)
    await press(tree, "override-" + keyB);
    await type(tree, "override-qty-" + keyB, "15");
    await press(tree, "override-inaccurate-" + keyB);

    // Summary total reflects Front Cooler (8) + Back Cooler override (15) = 23
    expect(allTexts(tree).some((t) => t.includes("Total to add: 23"))).toBe(true);

    expect(disabledOf(tree, "planogram-save")).toBe(false);
    await press(tree, "planogram-save");

    const post = calls.find((c) => c.method === "POST");
    expect(post.body).toEqual({
      generation: 4,
      items: [
        { itemId: itemIdA, onShelfCount: 2 },
        { itemId: itemIdB, onShelfCount: 9 },
      ],
      overrides: [
        { caseId: CASE_B, planogramId: PG_SHARED, itemId: itemIdB, actualQty: 15, reason: "inaccurate", note: "" },
      ],
    });
  });

  test("extractInitialPlanogramCounts keeps compliance counts separate per case when planogramId is shared", () => {
    const pg = {
      id: PG_SHARED,
      cases: [
        { caseId: CASE_A, planogramId: PG_SHARED, label: "Front" },
        { caseId: CASE_B, planogramId: PG_SHARED, label: "Back" },
      ],
      items: [
        { itemId: PG_SHARED + ":cola", caseId: CASE_A, planogramId: PG_SHARED, requiredQty: 10 },
        { itemId: PG_SHARED + ":cola", caseId: CASE_B, planogramId: PG_SHARED, requiredQty: 10 },
      ],
    };
    const compliance = {
      items: [
        { itemId: PG_SHARED + ":cola", caseId: CASE_A, onShelfCount: 3 },
        { itemId: PG_SHARED + ":cola", caseId: CASE_B, onShelfCount: 7 },
      ],
    };
    const counts = planogram.extractInitialPlanogramCounts(pg, compliance);
    expect(counts[contract.planogramItemKey(pg.items[0])]).toBe(3);
    expect(counts[contract.planogramItemKey(pg.items[1])]).toBe(7);
  });
});

describe("bidirectional restock overrides (0..1,000) with required reason", () => {
  test("allows raising restock when suggested restock is 0, up to 1,000, and rejects > 1,000 or equal to suggested", async () => {
    const { api, calls } = makeFakeApi();
    const cases = [{ caseId: CASE_A, planogramId: PG_SHARED, label: "Front Cooler" }];
    const items = [
      { itemId: CASE_A + ":cola", caseId: CASE_A, planogramId: PG_SHARED, caseLabel: "Front Cooler", name: "Cola", requiredQty: 5 },
    ];
    const key = contract.planogramItemKey(items[0]);

    const tree = await renderNode(
      React.createElement(PlanogramEnforcementSection, {
        job: makeJob({ cases, items }),
        hasBeforePhoto: true,
        api,
      }),
    );

    // Mark already full -> suggested restock is 0
    await press(tree, "planogram-full-" + key);
    // Override button MUST be available when suggested restock is 0
    expect(findByTestID(tree, "override-" + key)).toBeTruthy();

    await press(tree, "override-" + key);
    await press(tree, "override-short_inventory-" + key);

    // Equal to suggested (0) -> invalid
    await type(tree, "override-qty-" + key, "0");
    expect(disabledOf(tree, "planogram-save")).toBe(true);
    expect(findByTestID(tree, "planogram-override-alert")).toBeTruthy();

    // Above 1,000 -> invalid
    await type(tree, "override-qty-" + key, "1001");
    expect(disabledOf(tree, "planogram-save")).toBe(true);

    // Exactly 1,000 -> valid!
    await type(tree, "override-qty-" + key, "1000");
    expect(disabledOf(tree, "planogram-save")).toBe(false);
    expect(findByTestID(tree, "planogram-override-alert")).toBeNull();

    await press(tree, "planogram-save");
    const post = calls.find((c) => c.method === "POST");
    expect(post.body).toEqual({
      generation: 4,
      items: [{ itemId: CASE_A + ":cola", onShelfCount: 5 }],
      overrides: [
        { caseId: CASE_A, planogramId: PG_SHARED, itemId: CASE_A + ":cola", actualQty: 1000, reason: "short_inventory", note: "" },
      ],
    });
  });

  test("visitChanges enforces required reason, note for 'other', and 0..1000 bounds", () => {
    const item = { itemId: CASE_A + ":cola", caseId: CASE_A, planogramId: PG_SHARED, requiredQty: 6 };
    const counts = { [CASE_A + ":cola"]: 2 }; // suggested = 4

    // Lowering to 0 is valid
    expect(planogram.visitChanges([item], counts, { [CASE_A + ":cola"]: { qty: "0", reason: "short_inventory", note: "" } }))
      .toEqual({
        overrides: [{ caseId: CASE_A, planogramId: PG_SHARED, itemId: CASE_A + ":cola", actualQty: 0, reason: "short_inventory", note: "" }],
        total: 0,
      });

    // Raising to 1000 is valid
    expect(planogram.visitChanges([item], counts, { [CASE_A + ":cola"]: { qty: "1000", reason: "inaccurate", note: "Extra shelf" } }))
      .toEqual({
        overrides: [{ caseId: CASE_A, planogramId: PG_SHARED, itemId: CASE_A + ":cola", actualQty: 1000, reason: "inaccurate", note: "Extra shelf" }],
        total: 1000,
      });

    // 1001 rejected
    expect(planogram.visitChanges([item], counts, { [CASE_A + ":cola"]: { qty: "1001", reason: "inaccurate", note: "" } })).toBeNull();
    // Equal to suggested (4) rejected
    expect(planogram.visitChanges([item], counts, { [CASE_A + ":cola"]: { qty: "4", reason: "inaccurate", note: "" } })).toBeNull();
    // Missing reason rejected
    expect(planogram.visitChanges([item], counts, { [CASE_A + ":cola"]: { qty: "2", reason: "", note: "" } })).toBeNull();
    // 'other' without note rejected
    expect(planogram.visitChanges([item], counts, { [CASE_A + ":cola"]: { qty: "2", reason: "other", note: "   " } })).toBeNull();
    // Note > 500 chars rejected
    expect(planogram.visitChanges([item], counts, { [CASE_A + ":cola"]: { qty: "2", reason: "other", note: "x".repeat(501) } })).toBeNull();
  });
});

describe("error mapping & standing constraints", () => {
  test("maps multi-case & override error codes to fixed strings without leaking server text", () => {
    expect(planogram.mapPlanogramError({ status: 409, data: { errorCode: "STALE_VISIT", error: "raw stack" } }))
      .toBe(planogram.PLANOGRAM_MESSAGES.staleVisit);
    expect(planogram.mapPlanogramError({ status: 400, data: { errorCode: "OVERRIDE_LIMIT_EXCEEDED", error: "raw" } }))
      .toBe(planogram.PLANOGRAM_MESSAGES.invalidOverride);
    expect(planogram.mapPlanogramError({ status: 409, data: { errorCode: "PLANOGRAM_CHANGED", error: "raw" } }))
      .toBe(planogram.PLANOGRAM_MESSAGES.staleVisit);
    expect(planogram.mapPlanogramError({ status: 422, data: { errorCode: "JOB_LINE_LIMIT", error: "raw" } }))
      .toBe(planogram.PLANOGRAM_MESSAGES.inventoryLimit);
    expect(planogram.mapPlanogramError({ status: 413, data: { error: "payload too large" } }))
      .toBe(planogram.PLANOGRAM_MESSAGES.payloadTooLarge);
    expect(planogram.planogramErrorNeedsRefresh({ status: 409, data: { errorCode: "STALE_VISIT" } })).toBe(true);
    expect(planogram.planogramErrorNeedsRefresh({ status: 400, data: { errorCode: "GENERATION_MISMATCH" } })).toBe(true);
  });

  test("planogram counts stay online-only and standing constraints hold", () => {
    const ROOT = path.join(__dirname, "..");
    const hookSrc = fs.readFileSync(path.join(ROOT, "src/hooks/usePlanogramEnforcement.js"), "utf8");
    const contractSrc = fs.readFileSync(path.join(ROOT, "src/api/planogramMultiCaseContract.js"), "utf8");
    expect(hookSrc).not.toMatch(/offlineQueue|enqueueOperation|completedAt|cancelledAt|zoho/i);
    expect(contractSrc).not.toMatch(/completedAt|cancelledAt|zoho/i);
  });
});

describe("QA-1: legacy single-planogram response from API #344", () => {
  test("cases entry without a real caseId keeps one ungrouped section with no case heading", () => {
    const items = [
      { itemId: "r1c1", name: "Cola", requiredQty: 5, caseId: null, caseLabel: null, planogramId: PG_SHARED },
      { itemId: "r1c2", name: "Water", requiredQty: 3, caseId: null, caseLabel: "", planogramId: PG_SHARED },
    ];
    const pg = {
      id: PG_SHARED,
      name: "Standard Cooler",
      cases: [{ id: PG_SHARED, name: "Standard Cooler", label: "", caseId: null }],
      items,
    };
    const sections = contract.groupPlanogramItemsByCase(pg, items);
    expect(sections).toHaveLength(1);
    expect(sections[0].isCaseSection).toBe(false);
    expect(sections[0].label).toBeNull();
    expect(sections[0].items).toHaveLength(2);
  });

  test("a single display case with a real caseId is still grouped under its heading", () => {
    const items = [
      { itemId: CASE_A + ":" + PG_SHARED + ":cola", name: "Front Cooler · Cola", requiredQty: 5, caseId: CASE_A, caseLabel: "Front Cooler", planogramId: PG_SHARED },
    ];
    const pg = {
      id: PG_SHARED,
      name: "Front Cooler",
      cases: [{ caseId: CASE_A, planogramId: PG_SHARED, label: "Front Cooler" }],
      items,
    };
    const sections = contract.groupPlanogramItemsByCase(pg, items);
    expect(sections).toHaveLength(1);
    expect(sections[0].isCaseSection).toBe(true);
    expect(sections[0].label).toBe("Front Cooler");
  });
});
