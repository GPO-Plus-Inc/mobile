jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
import fs from "fs";
import path from "path";
import { createV1Api } from "../src/api/v1";

afterEach(() => { delete process.env.EXPO_PUBLIC_ENABLE_MOCK_ONLY_ROUTES; jest.restoreAllMocks(); });
const fs2 = fs;
describe("planogram grid (read only)", () => {
  const cells = [
    { cell_id: "r0c0", row: 0, col: 0, product_id: "64f0c0a1b2c3d4e5f6a7b8e0", expected_qty: 4, status: "pending", updated_at: null },
    { cell_id: "r1c1", row: 1, col: 1, product_name: "Chips", status: "done", updated_at: "2026-11-18T17:30:00Z" },
  ];
  const mount = async (lockOn, job, role = "dsd") => {
    jest.resetModules();
    jest.doMock("../src/utils/featureLocks", () => ({ ...jest.requireActual("../src/utils/featureLocks"), PLANOGRAM_GRID_ENABLED: lockOn }));
    const R = require("react");
    const T = require("react-test-renderer");
    const { QueryClient: QC, QueryClientProvider: QP } = require("@tanstack/react-query");
    const { v1 } = require("../src/api/v1");
    const { useViewMode } = require("../src/utils/viewMode");
    useViewMode.setState({ role });
    const spy = jest.spyOn(v1, "getJobPlanogram").mockResolvedValue({ ok: true, status: 200, data: { planogram_id: "p1", cells } });
    const PS = require("../src/components/JobDetail/PlanogramSection").default;
    let t;
    await T.act(async () => { t = T.create(R.createElement(QP, { client: new QC({ defaultOptions: { queries: { retry: false } } }) }, R.createElement(PS, { job }))); });
    await T.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    return { t, spy };
  };
  afterEach(() => jest.dontMock("../src/utils/featureLocks"));
  it("renders the cells from /planogram when the lock is on", async () => {
    const { t, spy } = await mount(true, { id: "j1", planogram_id: "p1" });
    expect(spy).toHaveBeenCalledWith("j1");
    const ids = t.root.findAll((n) => typeof n.type === "string" && /^planogram-cell-/.test(n.props?.testID || "")).map((n) => n.props.testID);
    expect(ids).toEqual(["planogram-cell-r0c0", "planogram-cell-r1c1"]);
    expect(JSON.stringify(t.toJSON())).toMatch(/Chips/);
  });
  it("shows nothing when planogram_id is null, the lock is off, or the user is not a driver", async () => {
    for (const [on, job, role] of [[true, { id: "j1", planogram_id: null }, "dsd"], [false, { id: "j1", planogram_id: "p1" }, "dsd"], [true, { id: "j1", planogram_id: "p1" }, "technician"]]) {
      const { t, spy } = await mount(on, job, role);
      expect(t.toJSON()).toBeNull();
      expect(spy).not.toHaveBeenCalled();
    }
  });
  it("writes only through updatePlanogramCell", () => {
    const src = fs.readFileSync(path.join(__dirname, "../src/components/JobDetail/PlanogramSection.jsx"), "utf8");
    // v1.2.8 added the PUT cell route, called only through v1.updatePlanogramCell.
    expect(src).not.toMatch(/savePlanogram|fetch\(/);
    expect(typeof createV1Api(async () => ({})).savePlanogramProgress).toBe("undefined");
  });
});


describe("PDF lock flip", () => {
  it("the Download PDF option appears when the PDF lock is flipped on", () => {
    jest.resetModules();
    jest.doMock("../src/utils/featureLocks", () => ({ ...jest.requireActual("../src/utils/featureLocks"), PDF_DOWNLOAD_ENABLED: true }));
    process.env.EXPO_PUBLIC_ENABLE_MOCK_ONLY_ROUTES = "1";
    const R = require("react"); const T = require("react-test-renderer");
    const { DocumentShareModal } = require("../src/components/JobDetail/DocumentShareModal");
    let t; T.act(() => { t = T.create(R.createElement(DocumentShareModal, { visible: true, role: "Admin", onClose() {}, documentType: "invoice", document: { id: "i1" }, jobId: "j1" })); });
    expect(JSON.stringify(t.toJSON())).toMatch(/Download PDF/);
    jest.dontMock("../src/utils/featureLocks");
  });
});
