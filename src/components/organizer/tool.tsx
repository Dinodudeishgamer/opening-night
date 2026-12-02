// One line in an organizer card: an icon, what it does, and what happens if
// you do it. Tapping it does it (or opens the sheet that does).
import { Ionicons } from '@expo/vector-icons';
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Font, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export function Tool({
  icon, title, detail, onPress, right, danger, loading,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  detail?: string | null;
  onPress: () => void;
  right?: ReactNode;
  danger?: boolean;
  loading?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={loading}
      accessibilityRole="button"
      style={({ pressed }) => [styles.tool, { borderTopColor: theme.border }, pressed && styles.pressed]}>
      <Ionicons name={icon} size={18} color={danger ? theme.danger : theme.accent} />
      <View style={styles.text}>
        <ThemedText style={[styles.title, danger && { color: theme.danger }]}>{title}</ThemedText>
        {detail ? (
          <ThemedText type="small" themeColor="textSecondary">
            {detail}
          </ThemedText>
        ) : null}
      </View>
      {loading ? <ActivityIndicator color={theme.accent} /> : (right ?? <Ionicons name="chevron-forward" size={16} color={theme.textSecondary} />)}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tool: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, paddingVertical: Spacing.two + 2, borderTopWidth: StyleSheet.hairlineWidth },
  pressed: { opacity: 0.6 },
  text: { flex: 1, gap: 2 },
  title: { fontFamily: Font.semibold, fontSize: 15, lineHeight: 20 },
});
