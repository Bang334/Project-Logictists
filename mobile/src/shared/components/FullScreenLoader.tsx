import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { driverTheme } from '../theme/driver-theme';

const { colors, spacing } = driverTheme;

export function FullScreenLoader() {
  return (
    <View style={styles.container}>
      <ActivityIndicator size="large" color={colors.primary} />
      <Text style={styles.text}>Đang kiểm tra phiên đăng nhập...</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    backgroundColor: colors.background,
  },
  text: { color: colors.textMuted },
});
