import { useEffect, useRef, type PropsWithChildren } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { driverTheme } from "../shared/theme/driver-theme";
import { compactReference } from "../shared/format-reference";
import { StitchIcon } from "../shared/components/StitchIcon";
import { assignmentStatusLabel, displayTime, tripStatusLabel, type AssignmentCard } from "./model";

const { colors, radius, spacing, touchTarget, type } = driverTheme;

export function Screen({ title, children, onRefresh, refreshing = false, page }: PropsWithChildren<{
  title: string;
  onRefresh?: () => void;
  refreshing?: boolean;
  page?: number;
}>) {
  const scroll = useRef<ScrollView>(null);
  const previousPage = useRef(page);
  useEffect(() => {
    if (previousPage.current !== undefined && page !== undefined && previousPage.current !== page) {
      scroll.current?.scrollTo({ y: 0, animated: false });
    }
    previousPage.current = page;
  }, [page]);
  return (
    <ScrollView
      ref={scroll}
      style={styles.screen}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshControl={onRefresh && <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <Text accessibilityRole="header" style={styles.title}>{title}</Text>
      {children}
    </ScrollView>
  );
}

export function Card({ children }: PropsWithChildren) {
  return <View style={styles.card}>{children}</View>;
}

export function Action({ label, displayLabel = label, onPress, disabled = false, primary = false, selected, danger = false, segment = false }: {
  label: string;
  displayLabel?: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
  selected?: boolean;
  danger?: boolean;
  segment?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        segment && styles.segment,
        primary && styles.primaryAction,
        danger && styles.dangerAction,
        (disabled || pressed) && styles.dimmed,
      ]}
    >
      <Text style={[styles.actionLabel, (primary || danger) && styles.primaryLabel]}>{displayLabel}</Text>
    </Pressable>
  );
}

export function StatusLabels({ assignmentStatus, tripStatus }: Pick<AssignmentCard, "assignmentStatus" | "tripStatus">) {
  const assignment = assignmentStatusLabel(assignmentStatus);
  const trip = tripStatusLabel(tripStatus);
  const assignmentTone = assignmentStatus === "REJECTED" ? styles.dangerBadge
    : assignmentStatus === "ACCEPTED" ? styles.successBadge : styles.warningBadge;
  return (
    <View style={styles.row}>
      <Text accessibilityLabel={"Phân công: " + assignment} style={[styles.badge, assignmentTone]}>{assignment}</Text>
      <Text accessibilityLabel={"Chuyến: " + trip} style={[styles.badge, tripStatus === "COMPLETED" ? styles.successBadge : styles.infoBadge]}>
        {trip}
      </Text>
    </View>
  );
}

export function AssignmentTile({ item, onOpen, showAssignmentTime = false, compact = false, emphasis }: {
  item: AssignmentCard;
  onOpen: (assignmentId: string) => void;
  showAssignmentTime?: boolean;
  compact?: boolean;
  emphasis?: "current" | "upcoming";
}) {
  if (compact) {
    return <Pressable style={({ pressed }) => [styles.card, styles.productCard, emphasis === "current" && styles.currentTrip,
      emphasis === "upcoming" && styles.upcomingTrip, pressed && styles.dimmed]}
      accessibilityRole="button" accessibilityLabel={"Xem " + item.tripNumber} onPress={() => onOpen(item.assignmentId)}>
      <View style={styles.row}>
        <View style={styles.productIcon}><StitchIcon name="truck" /></View>
        <View style={styles.productStack}>
          <Text style={styles.heading}>{compactReference(item.tripNumber)}</Text>
          <Text style={styles.meta}>{item.vehicle.plateNumber} · {item.vehicle.model}</Text>
        </View>
        <StitchIcon name={emphasis === "current" ? "arrow" : "chevron"} size={16} />
      </View>
      <StatusLabels assignmentStatus={item.assignmentStatus} tripStatus={item.tripStatus} />
      <View style={styles.row}><StitchIcon name="clock" size={16} />
        <Text style={[styles.meta, styles.productStack]}>
          {displayTime(showAssignmentTime ? item.startTime : item.plannedStartTime)}
          {" → "}
          {displayTime(showAssignmentTime ? item.endTime : item.plannedEndTime)}
        </Text>
      </View>
      {item.start && <Text style={styles.meta}>Điểm đầu · {item.start.address}</Text>}
      {item.end && <Text style={styles.meta}>Điểm cuối · {item.end.address}</Text>}
    </Pressable>;
  }
  return (
    <Card>
      <Text style={styles.heading}>{item.tripNumber}</Text>
      <StatusLabels assignmentStatus={item.assignmentStatus} tripStatus={item.tripStatus} />
      <Text style={styles.body}>{item.vehicle.plateNumber} · {item.vehicle.model}</Text>
      <Text style={styles.meta}>
        {showAssignmentTime ? "Phân công " : "Dự kiến "}
        {displayTime(showAssignmentTime ? item.startTime : item.plannedStartTime)}
        {" → "}
        {displayTime(showAssignmentTime ? item.endTime : item.plannedEndTime)}
      </Text>
      {item.start && <Text style={styles.meta}>Điểm đầu · {item.start.address}</Text>}
      {item.end && <Text style={styles.meta}>Điểm cuối · {item.end.address}</Text>}
      <Action label={"Xem " + item.tripNumber} onPress={() => onOpen(item.assignmentId)} />
    </Card>
  );
}

export const styles = StyleSheet.create({
  currentTrip: { borderColor: colors.focus, backgroundColor: colors.infoSurface },
  upcomingTrip: { borderLeftColor: colors.border, backgroundColor: colors.surface },
  screen: { flex: 1, backgroundColor: colors.background },
  content: { paddingHorizontal: spacing.md, paddingTop: spacing.md, paddingBottom: spacing.xl, gap: spacing.md },
  title: { ...type.title, color: colors.text },
  heading: { ...type.heading, color: colors.text },
  body: { ...type.body, color: colors.text },
  meta: { ...type.meta, color: colors.textMuted },
  card: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.card, padding: spacing.md, gap: spacing.sm },
  dateStrip: { gap: spacing.sm, paddingBottom: spacing.xs },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.sm },
  productCard: { borderLeftWidth: 3, borderLeftColor: colors.focus, borderColor: "#E2E7F5" },
  productIcon: { width: 36, height: 36, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: "#E8EDFF" },
  productStack: { flex: 1, minWidth: 0 },
  action: {
    minHeight: touchTarget, maxWidth: "100%", justifyContent: "center", paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radius.control,
    backgroundColor: colors.surface,
  },
  primaryAction: { backgroundColor: colors.primary, borderColor: colors.primary },
  segment: { flex: 1, minWidth: 0, paddingHorizontal: spacing.xs },
  dangerAction: { backgroundColor: colors.danger, borderColor: colors.danger },
  actionLabel: { ...type.strong, color: colors.primary, textAlign: "center" },
  primaryLabel: { color: colors.surface },
  dimmed: { opacity: 0.55 },
  badge: { ...type.meta, borderRadius: radius.control, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  infoBadge: { color: colors.info, backgroundColor: colors.infoSurface },
  warningBadge: { color: colors.warning, backgroundColor: colors.warningSurface },
  successBadge: { color: colors.success, backgroundColor: colors.successSurface },
  dangerBadge: { color: colors.danger, backgroundColor: colors.dangerSurface },
  input: {
    ...type.body, minHeight: touchTarget, color: colors.text, borderColor: colors.border, borderWidth: 1,
    borderRadius: radius.control, paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
  },
});
