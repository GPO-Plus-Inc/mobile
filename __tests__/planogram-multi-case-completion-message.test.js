// Security L-2: a completion refusal that names the planogram shows fixed planogram text.
const { completionFailureMessage, completionMissingKeys } = require("../src/utils/noInventoryRequired");

const PLANOGRAM_TEXT = "Count and save every display case.";

describe("completion refusal mentions missing planogram counts", () => {
  test("missing: ['planogram'] shows the fixed planogram message", () => {
    const r = {
      status: 409,
      data: { errorCode: "COMPLETION_REQUIREMENTS_UNMET", details: { missing: ["planogram"] } },
    };
    expect(completionMissingKeys(r)).toEqual(["planogram"]);
    expect(completionFailureMessage(r)).toBe("This job can't be completed yet.\n• " + PLANOGRAM_TEXT);
  });

  test("top-level missing and PLANOGRAM_REQUIRED details map to the same text", () => {
    const top = { status: 409, data: { code: "COMPLETION_REQUIREMENTS_UNMET", missing: ["planogram"] } };
    expect(completionFailureMessage(top)).toContain(PLANOGRAM_TEXT);
    const coded = {
      status: 409,
      data: { errorCode: "PROOF_MISSING", details: [{ code: "PLANOGRAM_REQUIRED" }] },
    };
    expect(completionFailureMessage(coded)).toContain(PLANOGRAM_TEXT);
  });

  test("planogram text appears alongside other missing proof, without server text", () => {
    const r = {
      status: 409,
      data: {
        errorCode: "COMPLETION_REQUIREMENTS_UNMET",
        message: "RAW SERVER SECRET",
        missing: ["signature", "planogram"],
      },
    };
    const msg = completionFailureMessage(r);
    expect(msg).toContain("Add the customer signature.");
    expect(msg).toContain(PLANOGRAM_TEXT);
    expect(msg).not.toContain("RAW SERVER SECRET");
  });
});
