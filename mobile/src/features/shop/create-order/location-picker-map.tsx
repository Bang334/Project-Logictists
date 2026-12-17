import { Camera, GeoJSONSource, Layer, Map } from "@maplibre/maplibre-react-native";
import { useEffect, useState } from "react";
import { Modal, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ShopButton, styles } from "../shop-ui";
import { driverTheme } from "../../../shared/theme/driver-theme";
import { validCoordinates } from "./hub-core";
import type { Place } from "./place-picker";

export default function LocationPickerMap({ address, initial, close, confirm }: {
  address: string; initial?: Place; close: () => void; confirm: (place: Place) => void;
}) {
  const [point, setPoint] = useState(initial);
  const [attempt, retry] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [center] = useState<[number, number]>(() => initial ? [initial.longitude, initial.latitude] : [107.5, 16]);
  useEffect(() => {
    if (status !== "loading") return;
    const timer = setTimeout(() => setStatus("failed"), 15000);
    return () => clearTimeout(timer);
  }, [status, attempt]);
  return <Modal visible onRequestClose={close} animationType="slide">
    <SafeAreaView style={{ flex: 1, backgroundColor: driverTheme.colors.surface }}>
      <View style={{ padding: 12 }}>
        <Text style={styles.heading}>Chọn vị trí</Text>
        <Text numberOfLines={3} style={styles.body}>{address || "Chọn vị trí rồi nhập địa chỉ chi tiết"}</Text>
        {!initial && !point && <Text style={styles.meta}>Chưa định vị địa chỉ. Phóng to rồi chạm bản đồ để đặt ghim chính xác.</Text>}
      </View>
      {status === "failed" ? <View style={{ flex: 1, justifyContent: "center", padding: 16, gap: 12 }}>
        <Text style={styles.body}>Không tải được bản đồ. Kiểm tra kết nối mạng hoặc quay lại chọn kho thủ công.</Text>
        <ShopButton label="Tải lại bản đồ" onPress={() => { retry(n => n + 1); setStatus("loading"); }} />
      </View> : <Map key={attempt} style={{ flex: 1 }} androidView="texture" attribution
        mapStyle="https://tiles.openfreemap.org/styles/liberty"
        onDidFinishLoadingMap={() => setStatus("ready")} onDidFailLoadingMap={() => setStatus("failed")}
        onPress={({ nativeEvent: { lngLat: [longitude, latitude] } }) => {
          const pin = { latitude, longitude, label: "Ghim bản đồ" };
          if (status === "ready" && validCoordinates(pin)) setPoint(pin);
        }}>
        <Camera center={center} zoom={initial ? 16 : 4} />
        {point && <GeoJSONSource id="selected-point" data={{ type: "Point", coordinates: [point.longitude, point.latitude] }}>
          <Layer id="pin" type="circle" paint={{ "circle-color": driverTheme.colors.primary,
            "circle-radius": 9, "circle-stroke-width": 3, "circle-stroke-color": "#fff" }} />
        </GeoJSONSource>}
      </Map>}
      <ScrollView style={{ flexGrow: 0, maxHeight: "42%" }} contentContainerStyle={{ padding: 12, gap: 8 }}>
        <Text accessibilityLiveRegion="polite" style={styles.body}>{status === "loading" ? "Đang tải bản đồ…" :
          point ? point.label + " · Chạm để đổi vị trí" : "Phóng to và chạm vào bản đồ để đặt ghim."}</Text>
        <Text style={styles.meta}>Bản đồ trực tuyến · OpenFreeMap © OpenMapTiles © OpenStreetMap contributors</Text>
        <ShopButton primary label="Xác nhận vị trí" disabled={!point || status !== "ready"} onPress={() => point && confirm(point)} />
        <ShopButton label="Quay lại" onPress={close} />
      </ScrollView>
    </SafeAreaView>
  </Modal>;
}
