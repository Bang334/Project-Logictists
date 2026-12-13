import type { PropsWithChildren } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useOptionalShopRepository } from "./shop-session";
import { driverTheme } from "../../shared/theme/driver-theme";
import { compactReference } from "../../shared/format-reference";
import { StitchIcon, type StitchIconName } from "../../shared/components/StitchIcon";

const { colors, spacing, radius, type } = driverTheme;

export function ShopPage({ title, children, testID, onRefresh, refreshing = false, authority = "FIXTURE QA", onBack, onAccount }: PropsWithChildren<{
  title: string; testID?: string; onRefresh?: () => void; refreshing?: boolean; authority?: "FIXTURE QA" | "HUB LIVE";
  onBack?: () => void; onAccount?: () => void;
}>) {
  const live = useOptionalShopRepository()?.live;
  return <View style={styles.screen}>
    <ShopHeader title={title} onBack={onBack} onAccount={onAccount} />
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}
    keyboardShouldPersistTaps="handled" testID={testID}
    refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> : undefined}>
      {(!live || authority !== "FIXTURE QA") && <Text style={styles.badge}>{authority}</Text>}
      {children}
    </ScrollView>
  </View>;
}

export function ShopHeader({ title, onBack, onAccount }: { title: string; onBack?: () => void; onAccount?: () => void }) {
  return <View style={styles.header}>
    {onBack
      ? <Pressable accessibilityRole="button" accessibilityLabel="Quay lại" style={styles.headerButton} onPress={onBack}>
        <StitchIcon name="arrow" />
      </Pressable>
      : <View style={styles.brandMark}><StitchIcon name="hub" color={colors.surface} /></View>}
    <View style={styles.headerText}>
      {!onBack && <Text style={styles.brand}>SMART TMS SHOP</Text>}
      <Text accessibilityRole="header" style={styles.title}>{title}</Text>
    </View>
    {onAccount && <Pressable accessibilityRole="button" accessibilityLabel="Mở tài khoản" onPress={onAccount} style={styles.headerButton}>
      <StitchIcon name="account" />
    </Pressable>}
  </View>;
}

export function ShopCard({ children, testID, onPress, label }: PropsWithChildren<{ testID?: string; onPress?: () => void; label?: string }>) {
  return onPress ? <Pressable style={({ pressed }) => [styles.card, pressed && styles.pressed]} testID={testID}
    accessibilityRole="button" accessibilityLabel={label} onPress={onPress}>{children}</Pressable> :
    <View style={styles.card} testID={testID}>{children}</View>;
}

export function ShopHeading({ icon, title, detail }: { icon: StitchIconName; title: string; detail?: string }) {
  return <View style={styles.headingRow}>
    <View style={styles.iconTile}><StitchIcon name={icon} size={19} /></View>
    <View style={styles.headerText}>
      <Text accessibilityRole="header" style={styles.heading}>{title}</Text>
      {detail && <Text style={styles.meta}>{detail}</Text>}
    </View>
  </View>;
}

export function OrderBadge({ lifecycle, label }: { lifecycle: string; label: string }) {
  const tone = lifecycle === "COMPLETED" ? styles.success
    : lifecycle === "REVIEW" || lifecycle === "RECEIPT" ? styles.waiting : undefined;
  return <Text style={[styles.badge, tone]}>{label}</Text>;
}

export function ShopRoute({ source, destination }: { source: string; destination: string }) {
  return <View style={styles.route}>
    <View style={styles.routeMarker}>
      <StitchIcon name="hub" size={16} />
      <View style={styles.routeLine} />
      <StitchIcon name="pin" size={16} color={colors.focus} />
    </View>
    <View style={styles.routeLabels}>
      <View><Text style={styles.eyebrow}>KHO NGUỒN</Text><Text style={styles.body}>{source}</Text></View>
      <View><Text style={styles.eyebrow}>KHO ĐÍCH</Text><Text style={styles.body}>{destination}</Text></View>
    </View>
  </View>;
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
  screen: { flex: 1, backgroundColor: "#FAF8FF" },
  content: { gap: spacing.md, padding: spacing.md, paddingBottom: spacing.lg },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: spacing.md, paddingVertical: spacing.xs,
    gap: spacing.sm, backgroundColor: colors.surface, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: "#C5C5D3" },
  headerText: { flex: 1, minWidth: 0, gap: 2 },
  headerButton: { width: 48, minHeight: 48, alignItems: "center", justifyContent: "center" },
  brandMark: { width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: radius.control, backgroundColor: colors.primary },
  brand: { ...type.label, color: colors.info, fontWeight: "700", letterSpacing: 0.4 },
  title: { fontSize: 20, lineHeight: 26, fontWeight: "700", color: colors.text },
  heading: { ...type.heading, color: colors.text },
  body: { fontSize: 14, lineHeight: 20, color: colors.text },
  meta: { fontSize: 13, lineHeight: 18, color: colors.textMuted },
  eyebrow: { ...type.label, color: colors.info, fontWeight: "700", letterSpacing: 0.5 },
  waiting: { color: colors.warning, backgroundColor: colors.warningSurface },
  success: { color: colors.success, backgroundColor: colors.successSurface },
  badge: { ...type.label, color: colors.info, fontWeight: "700", alignSelf: "flex-start",
    backgroundColor: colors.infoSurface, borderRadius: radius.pill, paddingVertical: 4, paddingHorizontal: 10 },
  card: { backgroundColor: colors.surface, borderRadius: radius.card, borderWidth: 1, borderColor: "#E2E7F5",
    padding: spacing.md, gap: spacing.sm },
  headingRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  iconTile: { width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: radius.control, backgroundColor: "#E8EDFF" },
  hero: { backgroundColor: "#00236F", borderRadius: radius.card, padding: spacing.md, gap: spacing.sm },
  heroTitle: { fontSize: 23, lineHeight: 29, fontWeight: "800", color: colors.surface },
  heroText: { ...type.body, color: "#E0F2FE" },
  action: { minHeight: driverTheme.touchTarget, minWidth: driverTheme.touchTarget,
    backgroundColor: colors.surface, borderRadius: radius.control, borderColor: colors.border, borderWidth: 1,
    paddingVertical: spacing.sm, paddingHorizontal: spacing.md, alignItems: "center", justifyContent: "center" },
  primary: { backgroundColor: colors.primary, borderColor: colors.primary },
  actionText: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: colors.primary, textAlign: "center" },
  primaryText: { color: colors.surface },
  disabled: { opacity: 0.55 },
  pressed: { opacity: 0.8 },
  input: { ...type.body, minHeight: driverTheme.touchTarget, paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radius.control,
    backgroundColor: colors.surface, color: colors.text },
  list: { gap: spacing.sm },
  metricGrid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  metric: { flexGrow: 1, flexBasis: "44%", minWidth: 0, gap: spacing.xs,
    borderRadius: radius.control, padding: spacing.sm, backgroundColor: "#F2F3FF" },
  metricHighlight: { flexBasis: "100%", backgroundColor: colors.infoSurface, flexDirection: "row-reverse",
    alignItems: "center", justifyContent: "space-between" },
  metricValue: { fontSize: 22, lineHeight: 27, fontWeight: "800", color: colors.primary, fontVariant: ["tabular-nums"] },
  timeline: { gap: spacing.xs, backgroundColor: colors.neutralSurface,
    borderRadius: radius.control, padding: spacing.sm },
  route: { flexDirection: "row", gap: spacing.sm, backgroundColor: "#F2F3FF", borderRadius: radius.control, padding: spacing.sm },
  routeMarker: { alignItems: "center", justifyContent: "space-between", paddingVertical: 4, width: 24 },
  routeLine: { flex: 1, minHeight: spacing.md, width: 1, backgroundColor: colors.border, marginVertical: spacing.xs },
  routeLabels: { flex: 1, minWidth: 0, gap: spacing.sm },
  tabLabel: { ...type.label, fontWeight: "700", textAlign: "center", paddingHorizontal: 2 },
});
