import type { PropsWithChildren } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useOptionalShopRepository } from "./shop-session";
import { driverTheme } from "../../shared/theme/driver-theme";
import { compactReference } from "../../shared/format-reference";

const { colors, spacing, radius, type } = driverTheme;

export function ShopPage({ title, children, testID, onRefresh, refreshing = false, authority = "FIXTURE QA" }: PropsWithChildren<{
  title: string; testID?: string; onRefresh?: () => void; refreshing?: boolean; authority?: "FIXTURE QA" | "HUB LIVE";
}>) {
  const live = useOptionalShopRepository()?.live;
  return <ScrollView style={styles.screen} contentContainerStyle={styles.content}
    keyboardShouldPersistTaps="handled" testID={testID}
    refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> : undefined}>
    <View style={styles.header}>
      <Text style={styles.brand}>SMART TMS SHOP</Text>
      <Text accessibilityRole="header" style={styles.title}>{title}</Text>
      {(!live || authority !== "FIXTURE QA") && <Text style={styles.badge}>{authority}</Text>}
    </View>
    {children}
  </ScrollView>;
}

export function ShopCard({ children, testID }: PropsWithChildren<{ testID?: string }>) {
  return <View style={styles.card} testID={testID}>{children}</View>;
}

export function ShopReference({ code, prefix = "" }: { code: string; prefix?: string }) {
  return <Text accessibilityRole="header" accessibilityLabel={prefix + code} style={styles.heading}>
    {prefix + compactReference(code)}
  </Text>;
}

export function ShopButton({ label, displayLabel = label, onPress, disabled = false, primary = false }: {
  label: string; displayLabel?: string; onPress: () => void; disabled?: boolean; primary?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [styles.action, primary && styles.primary,
      disabled && styles.disabled, pressed && styles.pressed]}>
    <Text style={[styles.actionText, primary && styles.primaryText]}>{displayLabel}</Text>
  </Pressable>;
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { gap: spacing.md, padding: spacing.md, paddingBottom: spacing.lg },
  header: { alignItems: "flex-start", gap: spacing.xs },
  brand: { ...type.meta, color: colors.info, fontWeight: "700", letterSpacing: 0.6 },
  title: { ...type.title, color: colors.text },
  heading: { ...type.heading, color: colors.text },
  body: { ...type.body, color: colors.text },
  meta: { ...type.meta, color: colors.textMuted },
  badge: { ...type.label, color: colors.info, fontWeight: "700", alignSelf: "flex-start",
    backgroundColor: colors.infoSurface, borderRadius: radius.pill, paddingVertical: 4, paddingHorizontal: 10 },
  card: { backgroundColor: colors.surface, borderRadius: radius.card, borderWidth: 1, borderColor: colors.border,
    padding: spacing.md, gap: spacing.sm },
  hero: { backgroundColor: colors.primary, borderRadius: radius.card, padding: spacing.md, gap: spacing.sm },
  heroTitle: { ...type.title, color: colors.surface },
  heroText: { ...type.body, color: "#E0F2FE" },
  action: { minHeight: driverTheme.touchTarget, minWidth: driverTheme.touchTarget,
    backgroundColor: colors.surface, borderRadius: radius.control, borderColor: colors.border, borderWidth: 1,
    paddingVertical: spacing.sm, paddingHorizontal: spacing.md, alignItems: "center", justifyContent: "center" },
  primary: { backgroundColor: colors.primary, borderColor: colors.primary },
  actionText: { ...type.strong, color: colors.primary, textAlign: "center" },
  primaryText: { color: colors.surface },
  disabled: { opacity: 0.55 },
  pressed: { opacity: 0.8 },
  input: { ...type.body, minHeight: driverTheme.touchTarget, paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radius.control,
    backgroundColor: colors.surface, color: colors.text },
  list: { gap: spacing.sm },
  metricGrid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  metric: { flexGrow: 1, flexBasis: "44%", minWidth: 0, gap: spacing.xs,
    borderRadius: radius.control, padding: spacing.sm, backgroundColor: colors.neutralSurface },
  metricHighlight: { flexBasis: "100%", backgroundColor: colors.infoSurface },
  metricValue: { ...type.heading, color: colors.primary, fontVariant: ["tabular-nums"] },
  timeline: { gap: spacing.xs, backgroundColor: colors.neutralSurface,
    borderRadius: radius.control, padding: spacing.sm },
  tabLabel: { ...type.label, fontWeight: "700", textAlign: "center", paddingHorizontal: 2 },
});
