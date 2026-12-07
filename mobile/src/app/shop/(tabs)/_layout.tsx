import { Tabs } from "expo-router";
import { Text, useWindowDimensions } from "react-native";
import type { ColorValue } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { styles } from "../../../features/shop/shop-ui";
import { driverTheme } from "../../../shared/theme/driver-theme";

function tab(title: string, testID: string, glyph: string) {
  return {
    title,
    tabBarAccessibilityLabel: title,
    tabBarButtonTestID: testID,
    tabBarIcon: ({ color }: { color: ColorValue }) => <Text
      accessible={false} importantForAccessibility="no-hide-descendants"
      style={{ color, fontSize: 20, lineHeight: 22 }} allowFontScaling={false}>{glyph}</Text>,
  };
}

export default function ShopTabs() {
  const { fontScale } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const labelHeight = (fontScale > 1.2 ? 32 : 16) * fontScale;
  return <Tabs backBehavior="history" screenOptions={{
    headerShown: false,
    tabBarLabelPosition: "below-icon",
    tabBarActiveTintColor: driverTheme.colors.primary,
    tabBarInactiveTintColor: driverTheme.colors.textMuted,
    tabBarActiveBackgroundColor: driverTheme.colors.infoSurface,
    tabBarStyle: { height: Math.max(56, 32 + labelHeight) + bottom },
    tabBarItemStyle: { minHeight: driverTheme.touchTarget, justifyContent: "center" },
    tabBarLabel: ({ color, children }) => <Text style={[styles.tabLabel, { color }]}>{children}</Text>,
  }}>
    <Tabs.Screen name="index" options={tab("Trang chủ", "shop-home-tab", "⌂")} />
    <Tabs.Screen name="orders" options={tab("Đơn hàng", "shop-orders-tab", "▤")} />
    <Tabs.Screen name="create" options={tab("Tạo yêu cầu", "shop-create-tab", "+")} />
    <Tabs.Screen name="account" options={tab("Tài khoản", "shop-account-tab", "◉")} />
  </Tabs>;
}
