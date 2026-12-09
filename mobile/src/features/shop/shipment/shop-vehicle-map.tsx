import { Camera, GeoJSONSource, Layer, Map } from "@maplibre/maplibre-react-native";
import { useState } from "react";
import { StyleSheet, Text } from "react-native";
import { driverTheme } from "../../../shared/theme/driver-theme";
import { styles } from "../shop-ui";

export default function ShopVehicleMap({ position, stale }: {
  position: { longitude: number; latitude: number };
  stale: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const center: [number, number] = [position.longitude, position.latitude];
  return failed ? <Text style={styles.meta}>Không tải được bản đồ nền.</Text> :
    <Map style={local.map} mapStyle="https://tiles.openfreemap.org/styles/liberty" androidView="texture"
      onDidFailLoadingMap={() => setFailed(true)}>
      <Camera center={center} zoom={12} />
      <GeoJSONSource id="shop-vehicle" data={{ type: "Point", coordinates: center }}>
        <Layer id="shop-vehicle-point" type="circle" paint={{
          "circle-color": stale ? driverTheme.colors.warning : driverTheme.colors.focus,
          "circle-radius": 8, "circle-stroke-color": "#fff", "circle-stroke-width": 3,
        }} />
      </GeoJSONSource>
    </Map>;
}
const local = StyleSheet.create({ map: { height: 200, width: "100%" } });
