import { View, Text, TouchableOpacity } from "react-native";
import { Clock, Timer, Play, Square } from "lucide-react-native";
import { useState, useEffect } from "react";
import { BLEND } from "@/constants/brand";

export function FloatingTimer({
  formattedTime,
  isActive,
  onPress,
  position = "top-right", // "top-right", "top-left", "bottom-right", "bottom-left"
}) {
  const [currentTime, setCurrentTime] = useState(new Date());

  // Update current time every second
  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);

    return () => clearInterval(interval);
  }, []);

  const formatCurrentTime = (date) => {
    return date.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  };

  const getPositionStyle = () => {
    const baseStyle = {
      position: "absolute",
      zIndex: 1000,
    };

    switch (position) {
      case "top-left":
        return { ...baseStyle, top: 60, left: 16 };
      case "top-right":
        return { ...baseStyle, top: 60, right: 16 };
      case "bottom-left":
        return { ...baseStyle, bottom: 100, left: 16 };
      case "bottom-right":
        return { ...baseStyle, bottom: 100, right: 16 };
      default:
        return { ...baseStyle, top: 60, right: 16 };
    }
  };

  if (!formattedTime && !isActive) {
    return null; // Don't show if no timer is active
  }

  return (
    <TouchableOpacity
      onPress={onPress}
      style={{
        ...getPositionStyle(),
        backgroundColor: isActive ? BLEND.headerRaised : "#374151",
        borderRadius: 16,
        padding: 12,
        minWidth: 120,
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.3,
        shadowRadius: 8,
        elevation: 8,
        borderWidth: 2,
        borderColor: isActive ? BLEND.primary : "#6B7280",
      }}
    >
      {/* Current Time */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          marginBottom: 8,
        }}
      >
        <Clock size={12} color={BLEND.onHeaderMuted} />
        <Text
          style={{
            fontSize: 11,
            color: BLEND.onHeaderMuted,
            fontWeight: "500",
            marginLeft: 4,
            fontVariant: ["tabular-nums"],
          }}
        >
          {formatCurrentTime(currentTime)}
        </Text>
      </View>

      {/* Job Timer */}
      <View
        style={{
          alignItems: "center",
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            marginBottom: 4,
          }}
        >
          {isActive ? (
            <Timer size={14} color="#FFFFFF" />
          ) : (
            <Play size={14} color="#FFFFFF" />
          )}
          <Text
            style={{
              fontSize: 16,
              fontWeight: "800",
              color: "#FFFFFF",
              marginLeft: 6,
              fontVariant: ["tabular-nums"],
            }}
          >
            {formattedTime || "0:00"}
          </Text>
        </View>

        <View
          style={{
            paddingHorizontal: 6,
            paddingVertical: 2,
            backgroundColor: isActive ? "#10B981" : "#6B7280",
            borderRadius: 8,
          }}
        >
          <Text
            style={{
              fontSize: 8,
              color: "#FFFFFF",
              fontWeight: "700",
              textTransform: "uppercase",
            }}
          >
            {isActive ? "LIVE" : "PAUSED"}
          </Text>
        </View>
      </View>

      {/* Tap indicator */}
      <View
        style={{
          marginTop: 6,
          alignItems: "center",
        }}
      >
        <Text
          style={{
            fontSize: 8,
            color: "#94A3B8",
            fontStyle: "italic",
          }}
        >
          Tap for details
        </Text>
      </View>
    </TouchableOpacity>
  );
}
