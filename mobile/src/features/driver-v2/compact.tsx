import { useState, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { driverTheme } from "../../shared/theme/driver-theme";

const { colors: c } = driverTheme;
export const shortHub = (address?: string) => address?.split(",")[0].trim() || "Chưa rõ kho";
export const clock = (value: string | number) => new Date(value).toLocaleTimeString("vi-VN",
  { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function Row({ title, hint, press, selected, label = title, end, disabled }: {
  title: string; hint?: string; press(): void; selected?: boolean; label?: string; end?: ReactNode; disabled?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint}
    accessibilityState={{ selected, disabled }} disabled={disabled} onPress={press}
    style={({ pressed }) => [ux.line, selected && ux.blue, (pressed || disabled) && {opacity: 0.6}]}>
    <View style={ux.flex}><Text style={ux.bold}>{title}</Text>{!!hint && <Text style={ux.meta}>{hint}</Text>}</View>
    {end ?? <Text style={ux.bold}>{selected ? "−" : "›"}</Text>}
  </Pressable>;
}
export function Fold({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <View style={ux.surface}><Row title={title} selected={open} press={() => setOpen(!open)} />{open && children}</View>;
}
export function Sheet({ title, close, children, onShow }: { title: string; close(): void; onShow?(): void; children: ReactNode }) {
  return <Modal onShow={onShow} transparent animationType="slide" onRequestClose={close}>
    <SafeAreaView style={{ flex:1, justifyContent:"flex-end", backgroundColor:"#0F172A66" }}>
      <View style={[ux.surface,{ maxHeight:"85%", padding:16 }]}>
        <Row title={title} label="Đóng bộ chọn" end={<Text style={ux.bold}>Đóng</Text>} press={close} />
        <ScrollView keyboardShouldPersistTaps="handled">{children}</ScrollView>
      </View>
    </SafeAreaView>
  </Modal>;
}
export const ux = StyleSheet.create({
  surface:{ backgroundColor:"#FFFFFF", borderRadius:16, padding:8, gap:4 },
  blue:{ backgroundColor:c.infoSurface, borderRadius:12 },
  line:{ flexDirection:"row", alignItems:"center", gap:8, minHeight:48, paddingHorizontal:8, paddingVertical:4 },
  flex:{ flex:1, minWidth:0, gap:4 },
  flag:{ alignSelf:"flex-start", color:c.info, fontWeight:"700", fontSize:12, lineHeight:16, paddingHorizontal:8,
    paddingVertical:4, backgroundColor:c.infoSurface,borderRadius:12 },
  bold:{ fontWeight:"700", color:c.primary, fontSize:15, lineHeight:20 },
  meta:{ color:c.textMuted, fontSize:13, lineHeight:18, fontVariant:["tabular-nums"] },
  body:{ fontSize:14,lineHeight:20,color:c.text },
  group:{ backgroundColor:c.background, borderRadius:12, padding:12,gap:4 },
  row:{ flexDirection:"row",flexWrap:"wrap",gap:8,alignItems:"center" },
});
