import React, { useState, useRef, useCallback } from "react";
import { View, Text, TouchableOpacity, Dimensions } from "react-native";
import { PanGestureHandler, State } from "react-native-gesture-handler";
import Svg, { Path, Rect } from "react-native-svg";
import { pngDataUrlFromBase64 } from "@/utils/uploadRules";

const { width: screenWidth } = Dimensions.get("window");
const SIGNATURE_WIDTH = screenWidth - 40;
const SIGNATURE_HEIGHT = 200;
// Export at 2x for a crisp but small PNG (well under the 1 MB v1.2 limit).
const EXPORT_SCALE = 2;

function svgToPng(svg) {
  return new Promise((resolve, reject) => {
    if (!svg || typeof svg.toDataURL !== "function")
      return reject(new Error("Signature export is not available"));
    svg.toDataURL(
      (b64) => {
        try {
          resolve(pngDataUrlFromBase64(b64).dataUrl);
        } catch (e) {
          reject(e);
        }
      },
      {
        width: SIGNATURE_WIDTH * EXPORT_SCALE,
        height: SIGNATURE_HEIGHT * EXPORT_SCALE,
      },
    );
  });
}

export default function SignaturePad({ onSignatureComplete, onClear }) {
  const [paths, setPaths] = useState([]);
  const [currentPath, setCurrentPath] = useState("");
  const pathIdRef = useRef(0);
  const svgRef = useRef(null);

  const onGestureEvent = useCallback((event) => {
    const { x, y } = event.nativeEvent;

    // Clamp coordinates to signature pad bounds
    const clampedX = Math.max(0, Math.min(x, SIGNATURE_WIDTH));
    const clampedY = Math.max(0, Math.min(y, SIGNATURE_HEIGHT));

    setCurrentPath((prevPath) => {
      if (prevPath === "") {
        return `M${clampedX},${clampedY}`;
      } else {
        return `${prevPath} L${clampedX},${clampedY}`;
      }
    });
  }, []);

  const onHandlerStateChange = useCallback(
    (event) => {
      const { state } = event.nativeEvent;

      if (state === State.BEGAN) {
        setCurrentPath("");
      } else if (state === State.END || state === State.CANCELLED) {
        if (currentPath && currentPath !== "") {
          pathIdRef.current += 1;
          setPaths((prevPaths) => [
            ...prevPaths,
            { id: pathIdRef.current, data: currentPath },
          ]);
          setCurrentPath("");
        }
      }
    },
    [currentPath],
  );

  const clearSignature = useCallback(() => {
    setPaths([]);
    setCurrentPath("");
    pathIdRef.current = 0;
    onClear?.();
  }, [onClear]);

  const saveSignature = useCallback(async () => {
    if (paths.length === 0 && currentPath === "") {
      return null;
    }

    try {
      // The Svg already draws the in-progress path; export it, then convert to export a real PNG.
      const dataUrl = await svgToPng(svgRef.current);

      onSignatureComplete?.(dataUrl);
      return dataUrl;
    } catch (error) {
      console.error("Failed to save signature:", error);
      throw error;
    }
  }, [paths, currentPath, onSignatureComplete]);

  const isEmpty = paths.length === 0 && currentPath === "";

  return (
    <View style={{ alignItems: "center" }}>
      <View
        style={{
          width: SIGNATURE_WIDTH,
          height: SIGNATURE_HEIGHT,
          borderWidth: 1,
          borderColor: "#D1D5DB",
          borderRadius: 8,
          backgroundColor: "#FFFFFF",
          overflow: "hidden",
        }}
      >
        <PanGestureHandler
          onGestureEvent={onGestureEvent}
          onHandlerStateChange={onHandlerStateChange}
          minDist={0}
          shouldCancelWhenOutside={false}
          activeOffsetX={[-999, 999]}
          activeOffsetY={[-999, 999]}
        >
          <View style={{ width: "100%", height: "100%" }}>
            <Svg
              ref={svgRef}
              width={SIGNATURE_WIDTH}
              height={SIGNATURE_HEIGHT}
              style={{ position: "absolute" }}
            >
              {/* White background so the PNG is not transparent-on-black */}
              <Rect
                x={0}
                y={0}
                width={SIGNATURE_WIDTH}
                height={SIGNATURE_HEIGHT}
                fill="#FFFFFF"
              />

              {/* Render completed paths */}
              {paths.map((path) => (
                <Path
                  key={path.id}
                  d={path.data}
                  stroke="#000000"
                  strokeWidth={2}
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}

              {/* Render current path being drawn */}
              {currentPath && currentPath !== "" && (
                <Path
                  key="current"
                  d={currentPath}
                  stroke="#000000"
                  strokeWidth={2}
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </Svg>

            {/* Placeholder text when empty */}
            {isEmpty && (
              <View
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  bottom: 0,
                  justifyContent: "center",
                  alignItems: "center",
                  pointerEvents: "none",
                }}
              >
                <Text
                  style={{
                    color: "#9CA3AF",
                    fontSize: 16,
                    textAlign: "center",
                  }}
                >
                  Sign here with your finger or stylus
                </Text>
              </View>
            )}
          </View>
        </PanGestureHandler>
      </View>

      {/* Action Buttons */}
      <View
        style={{
          flexDirection: "row",
          marginTop: 16,
          gap: 12,
        }}
      >
        <TouchableOpacity
          onPress={clearSignature}
          style={{
            flex: 1,
            backgroundColor: "#6B7280",
            paddingVertical: 12,
            paddingHorizontal: 20,
            borderRadius: 8,
            alignItems: "center",
          }}
        >
          <Text
            style={{
              color: "#FFFFFF",
              fontWeight: "600",
              fontSize: 16,
            }}
          >
            Clear
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={saveSignature}
          disabled={isEmpty}
          style={{
            flex: 1,
            backgroundColor: isEmpty ? "#D1D5DB" : "#10B981",
            paddingVertical: 12,
            paddingHorizontal: 20,
            borderRadius: 8,
            alignItems: "center",
          }}
        >
          <Text
            style={{
              color: "#FFFFFF",
              fontWeight: "600",
              fontSize: 16,
            }}
          >
            Save Signature
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}
