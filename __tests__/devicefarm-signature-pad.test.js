// Device Farm vc7 (item 4): a single pointer / touch drag on the signature pad draws a stroke.
// On Android the pad lives inside a React Native Modal, which is its own window outside the app's
// GestureHandlerRootView; the modal now carries its own root view so the pad receives the drag.
jest.mock("lucide-react-native", () => {
  const React = require("react");
  return new Proxy({}, { get: () => () => React.createElement("Icon") });
});
jest.mock("react-native-gesture-handler", () => {
  const actual = jest.requireActual("react-native-gesture-handler");
  const React = require("react");
  function GestureHandlerRootView({ children, style }) { return React.createElement("GestureHandlerRootView", { style }, children); }
  return { ...actual, GestureHandlerRootView };
});
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const React = require("react");
const fs = require("fs");
const path = require("path");
const renderer = require("react-test-renderer");
const { State, PanGestureHandler, GestureHandlerRootView } = require("react-native-gesture-handler");
const { Path } = require("react-native-svg");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

function mountPad(onSignatureComplete = jest.fn()) {
  const SignaturePad = require("../src/components/SignaturePad").default;
  let tree;
  renderer.act(() => { tree = renderer.create(React.createElement(SignaturePad, { onSignatureComplete })); });
  const pan = () => tree.root.findByType(PanGestureHandler);
  const paths = () => tree.root.findAllByType(Path).map((p) => p.props.d);
  const save = () => tree.root.findAll((n) => typeof n.props?.onPress === "function" && n.findAll((c) => c.props?.children === "Save Signature").length > 0)[0];
  return { tree, pan, paths, save };
}

const state = (s) => ({ nativeEvent: { state: s } });
const point = (x, y) => ({ nativeEvent: { x, y } });

describe("signature pad: one pointer drag draws a stroke", () => {
  it("BEGAN, drag points, END records the stroke and enables Save Signature", () => {
    const { tree, pan, paths, save } = mountPad();
    expect(save().props.disabled).toBe(true);
    renderer.act(() => {
      pan().props.onHandlerStateChange(state(State.BEGAN));
      pan().props.onGestureEvent(point(10, 10));
      pan().props.onGestureEvent(point(40, 60));
      pan().props.onGestureEvent(point(90, 30));
    });
    expect(paths()).toContain("M10,10 L40,60 L90,30"); // drawn while dragging
    renderer.act(() => { pan().props.onHandlerStateChange(state(State.END)); });
    expect(paths()).toContain("M10,10 L40,60 L90,30"); // kept after the finger lifts
    expect(save().props.disabled).toBe(false);
    renderer.act(() => tree.unmount());
  });

  it("a short drag whose end arrives before a re-render still keeps the stroke", () => {
    const { tree, pan, paths, save } = mountPad();
    renderer.act(() => {
      // All events in one batch: no render between the move and the end.
      pan().props.onHandlerStateChange(state(State.BEGAN));
      pan().props.onGestureEvent(point(20, 20));
      pan().props.onGestureEvent(point(25, 28));
      pan().props.onHandlerStateChange(state(State.END));
    });
    expect(paths()).toContain("M20,20 L25,28");
    expect(save().props.disabled).toBe(false);
    renderer.act(() => tree.unmount());
  });

  it("two separate drags make two strokes; Clear removes them", () => {
    const { tree, pan, paths, save } = mountPad();
    for (const [a, b] of [[[5, 5], [50, 50]], [[60, 10], [80, 90]]]) {
      renderer.act(() => {
        pan().props.onHandlerStateChange(state(State.BEGAN));
        pan().props.onGestureEvent(point(a[0], a[1]));
      });
      renderer.act(() => { pan().props.onGestureEvent(point(b[0], b[1])); });
      renderer.act(() => { pan().props.onHandlerStateChange(state(State.END)); });
    }
    expect(paths()).toEqual(expect.arrayContaining(["M5,5 L50,50", "M60,10 L80,90"]));
    const clear = tree.root.findAll((n) => typeof n.props?.onPress === "function" && n.findAll((c) => c.props?.children === "Clear").length > 0)[0];
    renderer.act(() => { clear.props.onPress(); });
    expect(paths()).toEqual([]);
    expect(save().props.disabled).toBe(true);
    renderer.act(() => tree.unmount());
  });

  it("the pad accepts a drag from the first pixel (minDist 0)", () => {
    const { tree, pan } = mountPad();
    expect(pan().props.minDist).toBe(0);
    renderer.act(() => tree.unmount());
  });
});

describe("signature modal hosts the gesture root (Android Modal is a separate window)", () => {
  it("renders the pad inside a GestureHandlerRootView within the Modal", () => {
    const { SignatureModal } = require("../src/components/JobDetail/SignatureModal");
    const SignaturePad = require("../src/components/SignaturePad").default;
    let tree;
    renderer.act(() => {
      tree = renderer.create(React.createElement(SignatureModal, { visible: true, customerName: "C", savingSignature: false }));
    });
    const roots = tree.root.findAllByType(GestureHandlerRootView);
    expect(roots.length).toBeGreaterThan(0);
    const pad = tree.root.findByType(SignaturePad);
    let node = pad.parent;
    let inside = false;
    while (node) {
      if (node.type === GestureHandlerRootView) { inside = true; break; }
      node = node.parent;
    }
    expect(inside).toBe(true);
    renderer.act(() => tree.unmount());
  });

  it("source: app root has the gesture root; the modal adds its own", () => {
    expect(read("src/app/_layout.jsx")).toMatch(/<GestureHandlerRootView/);
    expect(read("src/components/JobDetail/SignatureModal.jsx")).toMatch(/<GestureHandlerRootView/);
  });
});
