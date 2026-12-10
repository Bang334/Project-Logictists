import { Image, type ColorValue } from "react-native";
import { driverTheme } from "../theme/driver-theme";

const artwork = {
  home: require("../../../assets/stitch-icons/home.png"),
  orders: require("../../../assets/stitch-icons/orders.png"),
  plus: require("../../../assets/stitch-icons/plus.png"),
  account: require("../../../assets/stitch-icons/account.png"),
  hub: require("../../../assets/stitch-icons/hub.png"),
  parcel: require("../../../assets/stitch-icons/parcel.png"),
  truck: require("../../../assets/stitch-icons/truck.png"),
  clock: require("../../../assets/stitch-icons/clock.png"),
  search: require("../../../assets/stitch-icons/search.png"),
  arrow: require("../../../assets/stitch-icons/arrow.png"),
  chevron: require("../../../assets/stitch-icons/chevron.png"),
  check: require("../../../assets/stitch-icons/check.png"),
  alert: require("../../../assets/stitch-icons/alert.png"),
  map: require("../../../assets/stitch-icons/map.png"),
  pin: require("../../../assets/stitch-icons/pin.png"),
  photo: require("../../../assets/stitch-icons/photo.png"),
  sync: require("../../../assets/stitch-icons/sync.png"),
} as const;

export type StitchIconName = keyof typeof artwork;
export function StitchIcon({ name, size = 20, color = driverTheme.colors.primary }: {
  name: StitchIconName; size?: number; color?: ColorValue;
}) {
  return <Image source={artwork[name]} accessible={false} importantForAccessibility="no"
    resizeMode="contain" fadeDuration={0} style={{ width: size, height: size, tintColor: color }} />;
}
