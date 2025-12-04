import { useState, useEffect, useRef } from "react";
import { Alert } from "react-native";

export function useTimeTracking(jobId) {
  const [timeData, setTimeData] = useState({
    activeSession: null,
    allSessions: [],
    totalTime: 0,
    isActive: false,
  });
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const intervalRef = useRef(null);
  // Track the base server-reported total seconds at last fetch and the fetch timestamp
  const baseTotalSecondsRef = useRef(0);
  const baseFetchMsRef = useRef(0);

  // Fetch time tracking data
  const fetchTimeData = async () => {
    try {
      setLoading(true);
      const response = await fetch(`/api/jobs/${jobId}/time-tracking`);

      if (!response.ok) {
        throw new Error("Failed to fetch time tracking data");
      }

      const data = await response.json();
      setTimeData(data);

      // Always trust server-calculated totalTime, including active session progress
      baseTotalSecondsRef.current = Math.max(0, Number(data.totalTime) || 0);
      baseFetchMsRef.current = Date.now();
      setCurrentTime(baseTotalSecondsRef.current);

      if (data.isActive) {
        startLiveTimer();
      } else {
        stopLiveTimer();
      }
    } catch (error) {
      console.error("Error fetching time data:", error);
      Alert.alert("Error", "Failed to load time tracking data");
    } finally {
      setLoading(false);
    }
  };

  // Start live timer for active sessions using wall-clock to avoid drift
  const startLiveTimer = () => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
    }

    intervalRef.current = setInterval(() => {
      const elapsedSinceFetch = Math.floor(
        (Date.now() - baseFetchMsRef.current) / 1000,
      );
      setCurrentTime(baseTotalSecondsRef.current + elapsedSinceFetch);
    }, 1000);
  };

  // Stop live timer
  const stopLiveTimer = () => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  };

  // Clean up timer on unmount
  useEffect(() => {
    return () => {
      stopLiveTimer();
    };
  }, []);

  // Initial data fetch
  useEffect(() => {
    if (jobId) {
      fetchTimeData();
    }
  }, [jobId]);

  // Time tracking actions
  const startTimer = async (notes = "") => {
    try {
      setActionLoading(true);

      const response = await fetch(`/api/jobs/${jobId}/time-tracking`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start", notes }),
      });

      const result = await response.json();

      if (result.success) {
        await fetchTimeData(); // Refresh data and begin accurate ticking
        Alert.alert(
          "Timer Started",
          "Job timer has been started successfully.",
        );
      } else {
        throw new Error(result.error || "Failed to start timer");
      }
    } catch (error) {
      console.error("Error starting timer:", error);
      Alert.alert("Error", error.message || "Failed to start timer");
    } finally {
      setActionLoading(false);
    }
  };

  const stopTimer = async (notes = "") => {
    try {
      setActionLoading(true);

      const response = await fetch(`/api/jobs/${jobId}/time-tracking`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", notes }),
      });

      const result = await response.json();

      if (result.success) {
        stopLiveTimer();
        await fetchTimeData(); // Refresh data

        const hours = Math.floor(result.totalDuration / 3600);
        const minutes = Math.floor((result.totalDuration % 3600) / 60);
        const timeStr = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;

        Alert.alert("Timer Stopped", `Job completed in ${timeStr}.`);
      } else {
        throw new Error(result.error || "Failed to stop timer");
      }
    } catch (error) {
      console.error("Error stopping timer:", error);
      Alert.alert("Error", error.message || "Failed to stop timer");
    } finally {
      setActionLoading(false);
    }
  };

  const pauseTimer = async (notes = "") => {
    try {
      setActionLoading(true);

      const response = await fetch(`/api/jobs/${jobId}/time-tracking`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "pause", notes }),
      });

      const result = await response.json();

      if (result.success) {
        stopLiveTimer();
        await fetchTimeData(); // Refresh data
        Alert.alert("Timer Paused", "Job timer has been paused.");
      } else {
        throw new Error(result.error || "Failed to pause timer");
      }
    } catch (error) {
      console.error("Error pausing timer:", error);
      Alert.alert("Error", error.message || "Failed to pause timer");
    } finally {
      setActionLoading(false);
    }
  };

  // Format time display
  const formatTime = (seconds) => {
    const s = Math.max(0, Number(seconds) || 0);
    const hours = Math.floor(s / 3600);
    const minutes = Math.floor((s % 3600) / 60);
    const secs = s % 60;

    if (hours > 0) {
      return `${hours}:${minutes.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
    }
    return `${minutes}:${secs.toString().padStart(2, "0")}`;
  };

  return {
    // Data
    timeData,
    currentTime,
    formattedTime: formatTime(currentTime),
    isActive: timeData.isActive,

    // Loading states
    loading,
    actionLoading,

    // Actions
    startTimer,
    stopTimer,
    pauseTimer,
    refreshData: fetchTimeData,

    // Utilities
    formatTime,
  };
}
