import { useState } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Alert,
  Modal,
  ActivityIndicator,
} from "react-native";
import * as ImagePicker from "expo-image-picker";
import useUpload from "@/utils/useUpload";
import { BLEND } from "@/constants/brand";
import { showToast } from "@/utils/toast";

export default function EquipmentAssetsSection({ job }) {
  const clientId = job?.client_id || job?.client?.id || null;

  const [eqName, setEqName] = useState("");
  const [eqType, setEqType] = useState("");
  const [eqMake, setEqMake] = useState("");
  const [eqModel, setEqModel] = useState("");
  const [eqSerial, setEqSerial] = useState("");
  const [savingEq, setSavingEq] = useState(false);
  // NEW: hold AI guesses separate from actual fields
  const [eqGuessMake, setEqGuessMake] = useState(null);
  const [eqGuessModel, setEqGuessModel] = useState(null);

  const [asTag, setAsTag] = useState("");
  const [asType, setAsType] = useState("");
  const [asMake, setAsMake] = useState("");
  const [asModel, setAsModel] = useState("");
  const [asSerial, setAsSerial] = useState("");
  const [savingAs, setSavingAs] = useState(false);
  // NEW: hold AI guesses for asset
  const [asGuessMake, setAsGuessMake] = useState(null);
  const [asGuessModel, setAsGuessModel] = useState(null);

  // NEW: modal-based add flow (match Inventory style)
  const [showEqModal, setShowEqModal] = useState(false);
  const [showAsModal, setShowAsModal] = useState(false);

  // NEW: upload + ai assist state
  const [upload, { loading: uploading }] = useUpload();
  const [aiBusy, setAiBusy] = useState(false);

  const createEquipment = async () => {
    if (!eqName.trim()) {
      Alert.alert("Missing Name", "Please enter a name for the equipment.");
      return;
    }
    setSavingEq(true);
    try {
      const res = await fetch(`/api/inventory/jobsite-equipment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: eqName.trim(),
          equipment_type: eqType.trim() || null,
          make: eqMake.trim() || null,
          model: eqModel.trim() || null,
          serial_number: eqSerial.trim() || null,
          client_id: clientId || null,
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to create equipment");
      setEqName("");
      setEqType("");
      setEqMake("");
      setEqModel("");
      setEqSerial("");
      setEqGuessMake(null);
      setEqGuessModel(null);
      setShowEqModal(false);
      showToast("Equipment created and assigned.");
    } catch (e) {
      console.error(e);
      Alert.alert("Error", e.message || "Failed to create equipment");
    } finally {
      setSavingEq(false);
    }
  };

  const createAsset = async () => {
    if (!asTag.trim() && !asType.trim()) {
      Alert.alert("Missing Info", "Enter an Asset Tag or a Type.");
      return;
    }
    setSavingAs(true);
    try {
      const res = await fetch(`/api/inventory/jobsite-assets`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          asset_tag: asTag.trim() || null,
          asset_type: asType.trim() || null,
          make: asMake.trim() || null,
          model: asModel.trim() || null,
          serial_number: asSerial.trim() || null,
          client_id: clientId || null,
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to create asset");
      setAsTag("");
      setAsType("");
      setAsMake("");
      setAsModel("");
      setAsSerial("");
      setAsGuessMake(null);
      setAsGuessModel(null);
      setShowAsModal(false);
      showToast("Asset created and assigned.");
    } catch (e) {
      console.error(e);
      Alert.alert("Error", e.message || "Failed to create asset");
    } finally {
      setSavingAs(false);
    }
  };

  // NEW: demo helpers
  const prefillDemoEquipment = () => {
    setEqName("Trane XR14 Condenser");
    setEqType("HVAC");
    setEqMake("Trane");
    setEqModel("XR14");
    setEqSerial("TXR14-123456");
    setEqGuessMake(null);
    setEqGuessModel(null);
    setShowEqModal(true);
  };
  const prefillDemoAsset = () => {
    setAsTag("PANEL-7B");
    setAsType("Electrical Panel");
    setAsMake("Square D");
    setAsModel("QO 200A");
    setAsSerial("QO200-7788");
    setAsGuessMake(null);
    setAsGuessModel(null);
    setShowAsModal(true);
  };

  // NEW: camera + AI assist now fills guess fields first
  const openCameraAndIdentify = async (target) => {
    try {
      setAiBusy(true);
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (perm.status !== "granted") {
        Alert.alert(
          "Camera access needed",
          "Please enable camera access to use AI assist.",
        );
        return;
      }
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        quality: 0.9,
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      const { url, error } = await upload({ reactNativeAsset: asset });
      if (error || !url) {
        Alert.alert("Upload failed", error || "Could not upload photo");
        return;
      }
      const endpoint =
        target === "equipment"
          ? "/api/inventory/jobsite-equipment/identify"
          : "/api/inventory/jobsite-assets/identify";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image_url: url }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "AI recognition failed");
      const guess = j?.guess || {};
      if (target === "equipment") {
        setEqGuessMake(guess.make || null);
        setEqGuessModel(guess.model || null);
      } else {
        setAsGuessMake(guess.make || null);
        setAsGuessModel(guess.model || null);
      }
      Alert.alert(
        "AI Assist",
        `Guessed Make: ${guess.make || "?"}\nGuessed Model: ${guess.model || "?"}`,
      );
    } catch (e) {
      console.error(e);
      Alert.alert("AI Error", e.message || "Could not identify from photo");
    } finally {
      setAiBusy(false);
    }
  };

  // NEW: reusable guessed note UI
  const GuessedNote = ({ guessMake, guessModel, onAccept, onClear, color }) => {
    if (!guessMake && !guessModel) return null;
    return (
      <View
        style={{
          marginTop: 6,
          padding: 8,
          borderRadius: 8,
          backgroundColor: "#F3F4F6",
          borderWidth: 1,
          borderColor: "#E5E7EB",
        }}
      >
        <Text style={{ fontSize: 12, color: "#374151", marginBottom: 6 }}>
          AI guessed • Make: {guessMake || "?"} • Model: {guessModel || "?"}
        </Text>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <TouchableOpacity
            onPress={onAccept}
            style={{
              backgroundColor: color,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 6,
            }}
          >
            <Text style={{ color: "#fff", fontWeight: "700", fontSize: 12 }}>
              Accept
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={onClear}
            style={{
              borderWidth: 1,
              borderColor: "#D1D5DB",
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 6,
              backgroundColor: "#fff",
            }}
          >
            <Text style={{ color: "#374151", fontWeight: "600", fontSize: 12 }}>
              Clear
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  return (
    <View
      style={{
        backgroundColor: "#FFFFFF",
        borderRadius: 12,
        padding: 12,
        marginTop: 12,
        borderWidth: 1,
        borderColor: "#E5E7EB",
      }}
    >
      {/* NEW: simple instructions */}
      <View style={{ marginBottom: 8 }}>
        <Text style={{ fontSize: 16, fontWeight: "600", color: "#111827" }}>
          Equipment & Assets
        </Text>
        <Text style={{ fontSize: 12, color: "#6B7280", marginTop: 4 }}>
          Add equipment or site assets to this Service Location. You can type
          the details or take a photo and let AI try to fill the Make and Model
          for you.
        </Text>
        <Text style={{ fontSize: 12, color: "#6B7280" }}>
          Tip: If you’re in a rush, use the Demo buttons to see how saving
          works.
        </Text>
      </View>

      {/* NEW: demo quick-fill row */}
      <View
        style={{
          flexDirection: "row",
          gap: 8,
          flexWrap: "wrap",
          marginBottom: 8,
        }}
      >
        <TouchableOpacity
          onPress={prefillDemoEquipment}
          style={{
            borderWidth: 1,
            borderColor: "#E5E7EB",
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 6,
          }}
        >
          <Text style={{ color: "#111827", fontWeight: "600", fontSize: 12 }}>
            Add Demo Equipment
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={prefillDemoAsset}
          style={{
            borderWidth: 1,
            borderColor: "#E5E7EB",
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 6,
          }}
        >
          <Text style={{ color: "#111827", fontWeight: "600", fontSize: 12 }}>
            Add Demo Asset
          </Text>
        </TouchableOpacity>
      </View>

      {/* Equipment header + Create button */}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <Text
          style={{
            fontSize: 13,
            fontWeight: "600",
            color: "#111827",
            marginTop: 6,
          }}
        >
          Add Equipment
        </Text>
        <TouchableOpacity
          onPress={() => setShowEqModal(true)}
          style={{
            backgroundColor: BLEND.primary,
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 6,
            marginTop: 6,
          }}
        >
          <Text style={{ color: "#FFFFFF", fontWeight: "700", fontSize: 12 }}>
            Create
          </Text>
        </TouchableOpacity>
      </View>

      {/* Asset header + Create button */}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <Text
          style={{
            fontSize: 13,
            fontWeight: "600",
            color: "#111827",
            marginTop: 12,
          }}
        >
          Add Asset
        </Text>
        <TouchableOpacity
          onPress={() => setShowAsModal(true)}
          style={{
            backgroundColor: BLEND.primary,
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 6,
            marginTop: 12,
          }}
        >
          <Text style={{ color: "#FFFFFF", fontWeight: "700", fontSize: 12 }}>
            Create
          </Text>
        </TouchableOpacity>
      </View>

      {/* Equipment Modal */}
      <Modal
        visible={showEqModal}
        animationType="fade"
        transparent
        onRequestClose={() => setShowEqModal(false)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: "rgba(0,0,0,0.35)",
            justifyContent: "center",
            alignItems: "center",
            padding: 16,
          }}
        >
          <View
            style={{
              backgroundColor: "#FFFFFF",
              borderRadius: 12,
              padding: 16,
              width: "100%",
              maxWidth: 520,
            }}
          >
            <Text
              style={{
                fontSize: 16,
                fontWeight: "700",
                color: "#111827",
                marginBottom: 8,
              }}
            >
              New Equipment
            </Text>
            <View style={{ gap: 8 }}>
              <TextInput
                placeholder="Name"
                value={eqName}
                onChangeText={setEqName}
                style={{
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                }}
              />
              <TextInput
                placeholder="Type"
                value={eqType}
                onChangeText={setEqType}
                style={{
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                }}
              />
              <TextInput
                placeholder="Make"
                value={eqMake}
                onChangeText={setEqMake}
                style={{
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                }}
              />
              <TextInput
                placeholder="Model"
                value={eqModel}
                onChangeText={setEqModel}
                style={{
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                }}
              />
              <TextInput
                placeholder="Serial #"
                value={eqSerial}
                onChangeText={setEqSerial}
                style={{
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                }}
              />
              {/* AI controls + guessed note */}
              <TouchableOpacity
                onPress={() => openCameraAndIdentify("equipment")}
                disabled={aiBusy || uploading}
                style={{
                  borderWidth: 1,
                  borderColor: BLEND.primary,
                  borderRadius: 8,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  alignSelf: "flex-start",
                }}
              >
                <Text style={{ color: BLEND.primary, fontWeight: "700" }}>
                  {aiBusy ? "Scanning…" : "Take Photo (AI)"}
                </Text>
              </TouchableOpacity>
              {(aiBusy || uploading) && (
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                >
                  <ActivityIndicator />
                  <Text style={{ color: "#6B7280", fontSize: 12 }}>
                    Analyzing photo…
                  </Text>
                </View>
              )}
              <GuessedNote
                guessMake={eqGuessMake}
                guessModel={eqGuessModel}
                color={BLEND.primary}
                onAccept={() => {
                  if (eqGuessMake) setEqMake(eqGuessMake);
                  if (eqGuessModel) setEqModel(eqGuessModel);
                  setEqGuessMake(null);
                  setEqGuessModel(null);
                }}
                onClear={() => {
                  setEqGuessMake(null);
                  setEqGuessModel(null);
                }}
              />
            </View>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "flex-end",
                marginTop: 12,
                gap: 8,
              }}
            >
              <TouchableOpacity
                onPress={() => setShowEqModal(false)}
                style={{
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  borderRadius: 8,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                }}
              >
                <Text style={{ color: "#374151", fontWeight: "600" }}>
                  Cancel
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={createEquipment}
                disabled={savingEq}
                style={{
                  backgroundColor: BLEND.primary,
                  borderRadius: 8,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                }}
              >
                <Text style={{ color: "#FFFFFF", fontWeight: "700" }}>
                  {savingEq ? "Saving…" : "Create"}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Asset Modal */}
      <Modal
        visible={showAsModal}
        animationType="fade"
        transparent
        onRequestClose={() => setShowAsModal(false)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: "rgba(0,0,0,0.35)",
            justifyContent: "center",
            alignItems: "center",
            padding: 16,
          }}
        >
          <View
            style={{
              backgroundColor: "#FFFFFF",
              borderRadius: 12,
              padding: 16,
              width: "100%",
              maxWidth: 520,
            }}
          >
            <Text
              style={{
                fontSize: 16,
                fontWeight: "700",
                color: "#111827",
                marginBottom: 8,
              }}
            >
              New Asset
            </Text>
            <View style={{ gap: 8 }}>
              <TextInput
                placeholder="Asset Tag"
                value={asTag}
                onChangeText={setAsTag}
                style={{
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                }}
              />
              <TextInput
                placeholder="Type"
                value={asType}
                onChangeText={setAsType}
                style={{
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                }}
              />
              <TextInput
                placeholder="Make"
                value={asMake}
                onChangeText={setAsMake}
                style={{
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                }}
              />
              <TextInput
                placeholder="Model"
                value={asModel}
                onChangeText={setAsModel}
                style={{
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                }}
              />
              <TextInput
                placeholder="Serial #"
                value={asSerial}
                onChangeText={setAsSerial}
                style={{
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                }}
              />
              {/* AI controls + guessed note */}
              <TouchableOpacity
                onPress={() => openCameraAndIdentify("asset")}
                disabled={aiBusy || uploading}
                style={{
                  borderWidth: 1,
                  borderColor: BLEND.primary,
                  borderRadius: 8,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  alignSelf: "flex-start",
                }}
              >
                <Text style={{ color: BLEND.primary, fontWeight: "700" }}>
                  {aiBusy ? "Scanning…" : "Take Photo (AI)"}
                </Text>
              </TouchableOpacity>
              {(aiBusy || uploading) && (
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                >
                  <ActivityIndicator />
                  <Text style={{ color: "#6B7280", fontSize: 12 }}>
                    Analyzing photo…
                  </Text>
                </View>
              )}
              <GuessedNote
                guessMake={asGuessMake}
                guessModel={asGuessModel}
                color={BLEND.primary}
                onAccept={() => {
                  if (asGuessMake) setAsMake(asGuessMake);
                  if (asGuessModel) setAsModel(asGuessModel);
                  setAsGuessMake(null);
                  setAsGuessModel(null);
                }}
                onClear={() => {
                  setAsGuessMake(null);
                  setAsGuessModel(null);
                }}
              />
            </View>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "flex-end",
                marginTop: 12,
                gap: 8,
              }}
            >
              <TouchableOpacity
                onPress={() => setShowAsModal(false)}
                style={{
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  borderRadius: 8,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                }}
              >
                <Text style={{ color: "#374151", fontWeight: "600" }}>
                  Cancel
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={createAsset}
                disabled={savingAs}
                style={{
                  backgroundColor: BLEND.primary,
                  borderRadius: 8,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                }}
              >
                <Text style={{ color: "#FFFFFF", fontWeight: "700" }}>
                  {savingAs ? "Saving…" : "Create"}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}
