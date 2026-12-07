// QA L-2 (PM-7 item 4): the production API host literal "//api.prismplus.ai" lives in src/api/environments.js
// only. A comment elsewhere that spells it trips QA's stage-mode lint (0029-v2), so keep it out of src.
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "..", "src");
const ALLOWED = path.join(SRC, "api", "environments.js");
const LITERAL = "//" + "api.prismplus.ai"; // split so this file never contains the literal either

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(js|jsx|ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

test("no src file other than environments.js contains the production host literal (comments included)", () => {
  const offenders = walk(SRC)
    .filter((f) => f !== ALLOWED)
    .filter((f) => fs.readFileSync(f, "utf8").includes(LITERAL))
    .map((f) => path.relative(SRC, f));
  expect(offenders).toEqual([]);
});

test("the control-character comment in fetch.ts is still there, reworded", () => {
  const src = fs.readFileSync(path.join(SRC, "__create", "fetch.ts"), "utf8");
  expect(src).toMatch(/protocol-relative production URL behind a stray control/);
  expect(src).toContain("stripUrlControls(url)");
});
