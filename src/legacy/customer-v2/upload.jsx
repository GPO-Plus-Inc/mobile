import { useState, useCallback, useEffect } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Image,
  Alert,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import * as ImagePicker from "expo-image-picker";
import { useQuery } from "@tanstack/react-query";
import useUpload from "@/utils/useUpload";
import { useAuth } from "@/utils/auth/useAuth";
import { useLocalSearchParams } from "expo-router"; // NEW: demo support

export default function CustomerUploadPhotos() {
  const insets = useSafeAreaInsets();
  const { isReady, auth, signIn } = useAuth();
  const { demo: demoParam } = useLocalSearchParams();
  const demo =
    String(demoParam || "").toLowerCase() === "1" ||
    String(demoParam || "").toLowerCase() === "true";

  const [selectedJob, setSelectedJob] = useState(null);
  const [images, setImages] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [upload, { loading: uploading }] = useUpload();

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["customer-jobs"],
    queryFn: async () => {
      const res = await fetch("/api/customer/jobs");
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to load jobs");
      return j;
    },
    enabled: !!auth && !demo,
  });

  const jobs = demo
    ? [
        {
          id: 5001,
          title: "Quarterly Maintenance",
          client_name: "Acme HQ",
          status: "scheduled",
        },
        {
          id: 5002,
          title: "Emergency Repair",
          client_name: "Acme Warehouse",
          status: "in_progress",
        },
      ]
    : data?.jobs || [];

  // Auto-select first job in demo for faster flow
  useEffect(() => {
    if (demo && jobs.length > 0 && !selectedJob) {
      setSelectedJob(jobs[0].id);
    }
  }, [demo, jobs, selectedJob]);

  const pickImages = useCallback(async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsMultipleSelection: true,
      quality: 0.9,
    });
    if (!result.canceled) {
      setImages((prev) => [...prev, ...result.assets]);
    }
  }, []);

  const removeImage = useCallback((uri) => {
    setImages((prev) => prev.filter((a) => a.uri !== uri));
  }, []);

  const submit = useCallback(async () => {
    if (!selectedJob) {
      Alert.alert("Pick a job", "Please select a job first");
      return;
    }
    if (images.length === 0) {
      Alert.alert("Add photos", "Please add at least one photo");
      return;
    }
    if (demo) {
      Alert.alert(
        "Demo",
        "Photos attached locally to your selected job (demo only)",
      );
      setImages([]);
      return;
    }
    try {
      setSubmitting(true);
      // Upload all images serially (keeps it simple)
      const urls = [];
      for (const asset of images) {
        const { url, error: upErr } = await upload({ reactNativeAsset: asset });
        if (upErr) {
          console.error(upErr);
          Alert.alert("Upload failed", "One of the photos could not upload");
          setSubmitting(false);
          return;
        }
        urls.push(url);
      }

      // Post attachments to job messages
      const res = await fetch(`/api/customer/jobs/${selectedJob}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Photos uploaded", attachments: urls }),
      });
      const j = await res.json();
      if (!res.ok) {
        console.error(j);
        Alert.alert("Error", j.error || "Could not upload photos");
        setSubmitting(false);
        return;
      }
      setImages([]);
      Alert.alert("Success", "Photos uploaded to your job");
    } catch (e) {
      console.error(e);
      Alert.alert("Error", "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  }, [images, selectedJob, upload, demo]);

  if (!isReady) return null;
  if (!auth && !demo) {
    return (
      <View
        style={{
          flex: 1,
          paddingTop: insets.top,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <StatusBar style="dark" />
        <TouchableOpacity
          onPress={() => signIn()}
          style={{
            backgroundColor: "#DC2626",
            paddingHorizontal: 24,
            paddingVertical: 12,
            borderRadius: 10,
          }}
        >
          <Text style={{ color: "#fff", fontWeight: "600" }}>Sign In</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: "#fff" }}>
      <StatusBar style="dark" />
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top, padding: 16 }}
      >
        <Text style={{ fontSize: 20, fontWeight: "700", marginBottom: 12 }}>
          Upload Photos{demo ? " • Demo" : ""}
        </Text>

        {/* Job picker */}
        <Text style={{ marginBottom: 6, color: "#374151" }}>Select a Job</Text>
        {isLoading && !demo ? (
          <ActivityIndicator />
        ) : error && !demo ? (
          <Text style={{ color: "#B91C1C" }}>Failed to load jobs</Text>
        ) : jobs.length === 0 ? (
          <Text style={{ color: "#6B7280", marginBottom: 12 }}>
            No recent jobs. You can request service to create one.
          </Text>
        ) : (
          <View style={{ marginBottom: 12 }}>
            {jobs.slice(0, 10).map((job) => (
              <TouchableOpacity
                key={job.id}
                onPress={() => setSelectedJob(job.id)}
                style={{
                  paddingVertical: 10,
                  paddingHorizontal: 12,
                  borderWidth: 1,
                  borderColor: selectedJob === job.id ? "#DC2626" : "#E5E7EB",
                  borderRadius: 10,
                  marginBottom: 8,
                  backgroundColor:
                    selectedJob === job.id ? "#FEF2F2" : "#FFFFFF",
                }}
              >
                <Text style={{ fontWeight: "600", color: "#111827" }}>
                  {job.title || "Untitled Job"}
                </Text>
                <Text style={{ color: "#6B7280", marginTop: 2 }}>
                  {job.client_name} • {job.status?.replace("_", " ")}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        {/* Images grid */}
        <Text style={{ marginBottom: 6, color: "#374151" }}>Photos</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {images.map((img) => (
            <View key={img.uri} style={{ position: "relative" }}>
              <Image
                source={{ uri: img.uri }}
                style={{ width: 96, height: 96, borderRadius: 8 }}
              />
              <TouchableOpacity
                onPress={() => removeImage(img.uri)}
                style={{
                  position: "absolute",
                  top: 4,
                  right: 4,
                  backgroundColor: "rgba(0,0,0,0.6)",
                  paddingHorizontal: 6,
                  paddingVertical: 2,
                  borderRadius: 6,
                }}
              >
                <Text style={{ color: "#fff", fontSize: 12 }}>Remove</Text>
              </TouchableOpacity>
            </View>
          ))}
        </View>

        <TouchableOpacity
          onPress={pickImages}
          disabled={uploading}
          style={{
            marginTop: 12,
            borderWidth: 1,
            borderColor: "#E5E7EB",
            paddingHorizontal: 16,
            paddingVertical: 10,
            borderRadius: 10,
            alignSelf: "flex-start",
          }}
        >
          <Text style={{ color: "#111827", fontWeight: "600" }}>
            {uploading ? "Adding..." : "Add Photos"}
          </Text>
        </TouchableOpacity>

        {/* Submit */}
        <TouchableOpacity
          onPress={submit}
          disabled={submitting || uploading}
          style={{
            marginTop: 20,
            backgroundColor: submitting || uploading ? "#FCA5A5" : "#DC2626",
            paddingHorizontal: 20,
            paddingVertical: 12,
            borderRadius: 10,
            alignSelf: "flex-start",
          }}
        >
          <Text style={{ color: "#fff", fontWeight: "700" }}>
            {submitting
              ? "Uploading..."
              : demo
                ? "Upload to Job (demo)"
                : "Upload to Job"}
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
}
