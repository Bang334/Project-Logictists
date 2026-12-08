import type { PropsWithChildren, ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { driverTheme } from "../../shared/theme/driver-theme";
import { compactReference } from "../../shared/format-reference";

const { colors, radius, spacing, touchTarget, type } = driverTheme;

export function DriverHeader({ title, onBack, backLabel = "Quay lại", reference }: {
  title: string; onBack?: () => void; backLabel?: string; reference?: string;
}) {
  return <View style={styles.header}>
    {onBack && <Pressable accessibilityRole="button" accessibilityLabel={backLabel} onPress={onBack}
      style={({ pressed }) => [styles.back, pressed && styles.pressed]}>
      <Text accessible={false} style={styles.arrow}>‹</Text>
    </Pressable>}
    <View style={styles.headerText}>
      <Text accessibilityRole="header" style={styles.title}>{title}</Text>
      {reference && <Text accessibilityLabel={reference} style={styles.reference}>{compactReference(reference)}</Text>}
    </View>
  </View>;
}

export function DriverSection({ title, accessory, children }: PropsWithChildren<{ title: string; accessory?: ReactNode }>) {
  return <View style={styles.section}>
    <View style={styles.sectionTitle}>
      <Text accessibilityRole="header" style={styles.heading}>{title}</Text>
      {accessory}
    </View>
    {children}
  </View>;
}

export function DriverEntry({ title, detail, symbol, onPress, disabled = false, accessibilityLabel = title }: {
  title: string; detail?: string; symbol: string; onPress: () => void; disabled?: boolean; accessibilityLabel?: string;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityHint={detail}
    accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.entry, (pressed || disabled) && styles.pressed]}>
    <View style={styles.icon} importantForAccessibility="no-hide-descendants">
      <Text style={styles.iconText}>{symbol}</Text>
    </View>
    <View style={styles.headerText}>
      <Text style={styles.entryTitle}>{title}</Text>
      {detail && <Text style={styles.reference}>{detail}</Text>}
    </View>
    <Text accessible={false} style={styles.chevron}>›</Text>
  </Pressable>;
}

export function DriverActionBar({ children }: PropsWithChildren) {
  return <SafeAreaView edges={["bottom"]} style={styles.dock}><View style={styles.dockContent}>{children}</View></SafeAreaView>;
}

const workspaceTabs = [
  { kind: "home", label: "Trang chủ", icon: "⌂" },
  { kind: "schedule", label: "Lịch phân công", icon: "▦" },
  { kind: "account", label: "Tài khoản", icon: "◉" },
] as const;
export type WorkspaceTab = (typeof workspaceTabs)[number]["kind"];

export function DriverWorkspaceNav({ selected, onSelect }: { selected: WorkspaceTab; onSelect(tab: WorkspaceTab): void }) {
  return <SafeAreaView edges={["bottom"]} style={styles.dock}>
    <View style={styles.tabs}>
      {workspaceTabs.map(tab => <Pressable key={tab.kind} accessibilityRole="tab"
        accessibilityLabel={tab.label} accessibilityState={{ selected: tab.kind === selected }}
        onPress={() => onSelect(tab.kind)} style={[styles.tab, tab.kind === selected && styles.activeTab]}>
        <Text accessible={false} style={styles.iconText}>{tab.icon}</Text>
        <Text style={styles.tabLabel}>{tab.label}</Text>
      </Pressable>)}
    </View>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  headerText: { flex: 1, minWidth: 0 },
  back: { width: touchTarget, minHeight: touchTarget, borderRadius: radius.control, backgroundColor: colors.neutralSurface,
    alignItems: "center", justifyContent: "center" },
  pressed: { opacity: 0.6 },
  arrow: { fontSize: 30, color: colors.primary },
  title: { ...type.heading, color: colors.primary },
  reference: { ...type.label, color: colors.textMuted },
  section: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.card,
    backgroundColor: colors.surface, overflow: "hidden" },
  sectionTitle: { padding: spacing.md, gap: spacing.xs, backgroundColor: colors.neutralSurface },
  heading: { ...type.strong, color: colors.primary },
  entry: { flexDirection: "row", alignItems: "center", gap: spacing.sm, padding: spacing.sm, minHeight: touchTarget,
    borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  icon: { width: 32, minHeight: 32, borderRadius: radius.control, justifyContent: "center",
    alignItems: "center", backgroundColor: colors.infoSurface },
  iconText: { fontSize: 17, fontWeight: "700", color: colors.info },
  entryTitle: { ...type.body, fontWeight: "700", color: colors.text },
  chevron: { fontSize: 23, color: colors.textMuted },
  dock: { backgroundColor: colors.surface, borderTopWidth: 1, borderColor: colors.border },
  dockContent: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm, gap: spacing.sm },
  tabs: { flexDirection: "row", padding: spacing.xs, gap: spacing.xs },
  tab: { flex: 1, minWidth: 0, minHeight: touchTarget, alignItems: "center", justifyContent: "center",
    padding: spacing.xs, borderRadius: radius.control },
  activeTab: { backgroundColor: colors.infoSurface },
  tabLabel: { ...type.label, textAlign: "center", color: colors.primary, fontWeight: "700" },
});
