import { Alert, Linking } from "react-native";
type Point = { latitude: number; longitude: number };
export function directionsUrl(point?: Point | null) {
  if (!point) return;
  const { latitude, longitude } = point;
  if (!Number.isFinite(latitude) || Math.abs(latitude)>90 || !Number.isFinite(longitude) ||
    Math.abs(longitude)>180 || (latitude===0 && longitude===0)) return;
  return "https://www.google.com/maps/dir/?api=1&destination=" +
    encodeURIComponent(latitude+","+longitude)+"&travelmode=driving";
}
export async function directions(point?: Point | null) {
  const url = directionsUrl(point);
  if (!url) return;
  try { await Linking.openURL(url); } // Android resolves Google Maps or the default browser.
  catch { Alert.alert("Không mở được bản đồ", "Kiểm tra Google Maps hoặc trình duyệt trên thiết bị."); }
}
