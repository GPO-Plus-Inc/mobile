import {
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
} from "react-native";
import { Clock, Watch, Timer } from "lucide-react-native";
import { useState, useEffect } from "react";
import { BLEND } from "@/constants/brand";

export function TimerSection({
  formattedTime,
  isActive,
  actionLoading,
  onStart,
  onStop,
  onPause,
  totalSessions = 0,
}) {
  const [currentTime, setCurrentTime] = useState(new Date());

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
      second: "2-digit",
      hour12: true,
    });
  };

  return (
    <View
      style={{
        backgroundColor: "white",
        marginTop: 24,
        marginBottom: 16,
        borderRadius: 16,
        padding: 20,
        borderWidth: 1,
        borderColor: "#E5E7EB",
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.1,
        shadowRadius: 8,
        elevation: 4,
      }}
    >
      {/* Header */}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 20,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Timer size={20} color="#374151" />
          <Text
            style={{
              fontSize: 18,
              fontWeight: "600",
              color: "#374151",
              marginLeft: 8,
            }}
          >
            Time Tracking
          </Text>
        </View>

        {totalSessions > 0 && (
          <Text
            style={{
              fontSize: 12,
              color: "#6B7280",
              backgroundColor: "#F3F4F6",
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 8,
            }}
          >
            {totalSessions} session{totalSessions > 1 ? "s" : ""}
          </Text>
        )}
      </View>

      {/* Dual Clock Display */}
      <View
        style={{
          backgroundColor: isActive ? BLEND.headerRaised : "#F8FAFC",
          borderRadius: 16,
          padding: 24,
          marginBottom: 20,
          borderWidth: 2,
          borderColor: isActive ? BLEND.primary : "#E2E8F0",
        }}
      >
        {/* Current Time Display */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            marginBottom: 16,
            paddingBottom: 16,
            borderBottomWidth: 1,
            borderBottomColor: isActive ? BLEND.primary : "#E2E8F0",
          }}
        >
          <Watch size={20} color={isActive ? BLEND.onHeaderMuted : "#64748B"} />
          <Text
            style={{
              fontSize: 16,
              fontWeight: "500",
              color: isActive ? BLEND.onHeaderMuted : "#64748B",
              marginLeft: 8,
              marginRight: 16,
            }}
          >
            Current Time:
          </Text>
          <Text
            style={{
              fontSize: 20,
              fontWeight: "700",
              color: isActive ? "#FFFFFF" : "#1E293B",
              fontVariant: ["tabular-nums"],
            }}
          >
            {formatCurrentTime(currentTime)}
          </Text>
        </View>

        {/* Job Timer Display */}
        <View
          style={{
            alignItems: "center",
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              marginBottom: 8,
            }}
          >
            <Clock size={32} color={isActive ? "#FFFFFF" : "#374151"} />
            <Text
              style={{
                fontSize: 48,
                fontWeight: "800",
                color: isActive ? "#FFFFFF" : "#374151",
                marginLeft: 16,
                fontVariant: ["tabular-nums"],
                letterSpacing: 2,
              }}
            >
              {formattedTime}
            </Text>
          </View>

          <Text
            style={{
              fontSize: 16,
              color: isActive ? BLEND.onHeaderMuted : "#6B7280",
              fontWeight: "600",
              textTransform: "uppercase",
              letterSpacing: 1,
            }}
          >
            {isActive ? "⏱️ Timer Running" : "⏸️ Timer Stopped"}
          </Text>

          {isActive && (
            <Text
              style={{
                fontSize: 12,
                color: BLEND.onHeaderMuted,
                marginTop: 4,
                fontStyle: "italic",
              }}
            >
              Time on this job
            </Text>
          )}
        </View>
      </View>

      {/* Controls removed: Timer now follows job Start/Complete */}
      <View
        style={{
          padding: 12,
          backgroundColor: BLEND.primaryTint,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: BLEND.primaryTintBorder,
        }}
      >
        <Text
          style={{
            fontSize: 12,
            color: BLEND.primaryPressed,
            textAlign: "center",
          }}
        >
          The timer starts when you Start the job and stops when you Complete
          the job.
        </Text>
      </View>
    </View>
  );
}
