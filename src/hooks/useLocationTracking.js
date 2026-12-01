import { useState, useEffect, useRef } from "react";
import { v1 } from "@/api/v1";
import * as Location from "expo-location";
import { Alert } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { isLocalWipeInProgress } from "@/utils/wipeGate";
import { BACKGROUND_LOCATION_TASK } from "@/constants/location";

export function useLocationTracking(jobId = null, trackingEnabled = false) {
  const [location, setLocation] = useState(null);
  const [isTracking, setIsTracking] = useState(false);
  const [hasPermission, setHasPermission] = useState(false);
  const [error, setError] = useState(null);

  // New state for manual controls
  const [manualOverride, setManualOverride] = useState(false);
  const [privacyMode, setPrivacyMode] = useState(false);
  const [batteryMode, setBatteryMode] = useState(false);
  const [locationSettings, setLocationSettings] = useState({
    manualControlEnabled: false,
    privacyModeEnabled: false,
    lowBatteryMode: false,
  });

  const locationSubscription = useRef(null);
  const backgroundLocationTask = useRef(null);

  // Load settings from storage on mount
  useEffect(() => {
    loadLocationSettings();
  }, []);

  const loadLocationSettings = async () => {
    try {
      const settings = await AsyncStorage.getItem("locationSettings");
      if (settings) {
        const parsed = JSON.parse(settings);
        setLocationSettings(parsed);
        setManualOverride(parsed.manualControlEnabled);
        setPrivacyMode(parsed.privacyModeEnabled);
        setBatteryMode(parsed.lowBatteryMode);
      }
    } catch (error) {
      console.error("Error loading location settings:", error);
    }
  };

  const saveLocationSettings = async (newSettings) => {
    try {
      const updatedSettings = { ...locationSettings, ...newSettings };
      setLocationSettings(updatedSettings);
      if (isLocalWipeInProgress()) return;
      await AsyncStorage.setItem(
        "locationSettings",
        JSON.stringify(updatedSettings),
      );
    } catch (error) {
      console.error("Error saving location settings:", error);
    }
  };

  // New manual control functions
  const toggleManualControl = async (enabled) => {
    setManualOverride(enabled);
    await saveLocationSettings({ manualControlEnabled: enabled });

    if (enabled) {
      Alert.alert(
        "Manual Location Control Enabled",
        "You now have full control over GPS tracking. The timer will not automatically start/stop location tracking.",
        [{ text: "OK" }],
      );
    }
  };

  const togglePrivacyMode = async (enabled) => {
    setPrivacyMode(enabled);
    await saveLocationSettings({ privacyModeEnabled: enabled });

    if (enabled) {
      // Stop tracking immediately when privacy mode is enabled
      await stopTracking();
      Alert.alert(
        "Privacy Mode Enabled",
        "Location tracking has been paused. Your location will not be recorded until you disable privacy mode.",
        [{ text: "OK" }],
      );
    } else {
      Alert.alert(
        "Privacy Mode Disabled",
        "Location tracking will resume based on your current settings.",
        [{ text: "OK" }],
      );
    }
  };

  const toggleBatteryMode = async (enabled) => {
    setBatteryMode(enabled);
    await saveLocationSettings({ lowBatteryMode: enabled });

    if (enabled) {
      Alert.alert(
        "Low Battery Mode Enabled",
        "Location accuracy reduced to save battery. GPS will update less frequently and use lower precision.",
        [{ text: "OK" }],
      );
      // Restart tracking with new settings if currently tracking
      if (isTracking) {
        await stopTracking();
        await startTracking();
      }
    } else if (isTracking) {
      // Restart with high accuracy
      await stopTracking();
      await startTracking();
    }
  };

  // Get location tracking configuration based on battery mode
  const getLocationConfig = () => {
    if (batteryMode) {
      return {
        foreground: {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: 120000, // 2 minutes
          distanceInterval: 50, // 50 meters
        },
        background: {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: 300000, // 5 minutes
          distanceInterval: 100, // 100 meters
        },
      };
    } else {
      return {
        foreground: {
          accuracy: Location.Accuracy.High,
          timeInterval: 30000, // 30 seconds
          distanceInterval: 10, // 10 meters
        },
        background: {
          accuracy: Location.Accuracy.High,
          timeInterval: 60000, // 1 minute
          distanceInterval: 20, // 20 meters
        },
      };
    }
  };

  // Request location permissions
  const requestPermissions = async () => {
    try {
      // Request foreground permissions
      const { status: foregroundStatus } =
        await Location.requestForegroundPermissionsAsync();
      if (foregroundStatus !== "granted") {
        Alert.alert(
          "Location Permission Required",
          "This app needs location access to track your position during jobs. While your account is active, your location history has no expiry. It is deleted when your account is deleted.",
          [{ text: "OK" }],
        );
        return false;
      }

      // Request background permissions for continuous tracking
      const { status: backgroundStatus } =
        await Location.requestBackgroundPermissionsAsync();
      if (backgroundStatus !== "granted") {
        Alert.alert(
          "Background Location",
          'For the best experience, allow location access "Always" so we can track your progress even when the app is in the background. While your account is active, your location history has no expiry. It is deleted when your account is deleted.',
          [{ text: "OK" }],
        );
      }

      setHasPermission(true);
      return true;
    } catch (error) {
      console.error("Error requesting location permissions:", error);
      setError("Failed to get location permissions");
      return false;
    }
  };

  // Get current location once
  const getCurrentLocation = async () => {
    if (privacyMode) {
      console.log("Privacy mode enabled - skipping location request");
      return null;
    }

    if (!hasPermission) {
      const granted = await requestPermissions();
      if (!granted) return null;
    }

    try {
      const config = getLocationConfig();
      const location = await Location.getCurrentPositionAsync({
        accuracy: config.foreground.accuracy,
      });

      setLocation(location);

      // Send location to server if job is active
      if (jobId) {
        await sendLocationUpdate(location.coords, jobId);
      }

      return location;
    } catch (error) {
      console.error("Error getting current location:", error);
      setError("Failed to get current location");
      return null;
    }
  };

  // Send location update to server
  const sendLocationUpdate = async (coords, currentJobId = jobId) => {
    try {
      const locationData = {
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: coords.accuracy,
        jobId: currentJobId,
        batteryMode: batteryMode,
        timestamp: new Date().toISOString(),
      };

      const response = await v1.postLocation(locationData);

      if (!response.ok) {
        throw new Error("Failed to update location");
      }
    } catch (error) {
      console.error("Error sending location update:", error);
      // Store location update for offline sync
      // This will be handled by the offline functionality in the calling component
      // The location data will be automatically queued if the app detects offline status
    }
  };

  // Start continuous location tracking
  const startTracking = async (currentJobId = jobId) => {
    if (isTracking || privacyMode) return;

    if (!hasPermission) {
      const granted = await requestPermissions();
      if (!granted) return;
    }

    try {
      setIsTracking(true);
      setError(null);

      const config = getLocationConfig();

      // Start location subscription for real-time updates
      locationSubscription.current = await Location.watchPositionAsync(
        {
          accuracy: config.foreground.accuracy,
          timeInterval: config.foreground.timeInterval,
          distanceInterval: config.foreground.distanceInterval,
        },
        (newLocation) => {
          setLocation(newLocation);

          // Send location update to server
          if (currentJobId) {
            sendLocationUpdate(newLocation.coords, currentJobId);
          }
        },
      );

      // Start background location task
      backgroundLocationTask.current = await Location.startLocationUpdatesAsync(
        BACKGROUND_LOCATION_TASK,
        {
          accuracy: config.background.accuracy,
          timeInterval: config.background.timeInterval,
          distanceInterval: config.background.distanceInterval,
          showsBackgroundLocationIndicator: true,
        },
      );
    } catch (error) {
      console.error("Error starting location tracking:", error);
      setError("Failed to start location tracking");
      setIsTracking(false);
    }
  };

  // Stop location tracking
  const stopTracking = async () => {
    if (!isTracking) return;

    try {
      if (locationSubscription.current) {
        locationSubscription.current.remove();
        locationSubscription.current = null;
      }

      if (backgroundLocationTask.current) {
        await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
        backgroundLocationTask.current = null;
      }

      setIsTracking(false);
    } catch (error) {
      console.error("Error stopping location tracking:", error);
    }
  };

  // Enhanced auto-start/stop logic with manual override and privacy mode
  useEffect(() => {
    // Don't auto-control if manual override is enabled or privacy mode is on
    if (manualOverride || privacyMode) {
      return;
    }

    if (trackingEnabled && !isTracking) {
      startTracking();
    } else if (!trackingEnabled && isTracking) {
      stopTracking();
    }
  }, [trackingEnabled, isTracking, manualOverride, privacyMode]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (locationSubscription.current) {
        locationSubscription.current.remove();
      }
      if (backgroundLocationTask.current) {
        Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(
          console.error,
        );
      }
    };
  }, []);

  return {
    location,
    isTracking,
    hasPermission,
    error,
    // New control states
    manualOverride,
    privacyMode,
    batteryMode,
    locationSettings,
    // Existing functions
    requestPermissions,
    getCurrentLocation,
    startTracking,
    stopTracking,
    // New control functions
    toggleManualControl,
    togglePrivacyMode,
    toggleBatteryMode,
    // Additional info
    getLocationConfig,
  };
}
