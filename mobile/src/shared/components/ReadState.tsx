import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { driverTheme } from "../theme/driver-theme";
const {colors,type,spacing,radius} = driverTheme;

export function LoadingSurface({label}:{label:string}) {
  return <View style={ui.panel} accessibilityLiveRegion="polite">
    <ActivityIndicator accessibilityLabel={label} color={colors.primary}/>
    <Text style={ui.text}>{label}</Text>
    <View style={ui.placeholder}/><View style={[ui.placeholder,{width:"60%"}]}/>
  </View>;
}
export function ReadWarning({message}:{message:string}) {
  return <View style={[ui.panel,{backgroundColor:colors.warningSurface}]}>
    <Text accessibilityLiveRegion="polite" style={[ui.text,{color:colors.warning}]}>{message}</Text>
  </View>;
}
const ui = StyleSheet.create({
  panel:{backgroundColor:colors.surface,padding:spacing.md,gap:spacing.sm,borderRadius:radius.card},
  placeholder:{height:12,backgroundColor:colors.neutralSurface,borderRadius:radius.control},
  text:{...type.meta,color:colors.textMuted},
});
