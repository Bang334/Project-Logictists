import { Tabs } from "expo-router";
import { Text, useWindowDimensions, View } from "react-native";
import type { ColorValue } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { styles } from "../../../features/shop/shop-ui";
import { driverTheme } from "../../../shared/theme/driver-theme";
import { StitchIcon, type StitchIconName } from "../../../shared/components/StitchIcon";

function tab(title: string, testID: string, icon: StitchIconName) {
  return {
    title,
    tabBarAccessibilityLabel: title,
    tabBarButtonTestID: testID,
    tabBarIcon: ({ color, focused }: { color: ColorValue; focused: boolean }) => <View style={{
      borderRadius: 18, minWidth: 42, height: 28, alignItems: "center", justifyContent: "center",
      backgroundColor: focused ? "#DAE2FD" : "transparent",
    }}><StitchIcon name={icon} color={color} /></View>,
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
    tabBarHideOnKeyboard: true,
    tabBarStyle: { height: Math.max(56, 32 + labelHeight) + bottom },
    tabBarItemStyle: { minHeight: driverTheme.touchTarget, justifyContent: "center" },
    tabBarLabel: ({ color, children }) => <Text style={[styles.tabLabel, { color }]}>{children}</Text>,
  }}>
    <Tabs.Screen name="index" options={tab("Trang chủ", "shop-home-tab", "home")} />
    <Tabs.Screen name="orders" options={tab("Đơn hàng", "shop-orders-tab", "orders")} />
    <Tabs.Screen name="create" options={tab("Tạo yêu cầu", "shop-create-tab", "plus")} />
    <Tabs.Screen name="account" options={tab("Tài khoản", "shop-account-tab", "account")} />
  </Tabs>;
}
