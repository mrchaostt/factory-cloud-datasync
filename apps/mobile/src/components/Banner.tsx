import Feather from '@expo/vector-icons/Feather';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '../theme';

export type BannerTone = 'info' | 'danger' | 'warn' | 'success';

export interface BannerAction {
  label: string;
  onPress: () => void;
  primary?: boolean;
}

export interface BannerProps {
  tone?: BannerTone;
  title: string;
  message?: string;
  actions?: BannerAction[];
}

const TONES: Record<
  BannerTone,
  { border: string; background: string; foreground: string; glyph: 'info' | 'alert-triangle' | 'alert-circle' | 'check-circle' }
> = {
  info: { border: colors.brand2, background: colors.brandTint, foreground: colors.brand, glyph: 'info' },
  danger: { border: colors.danger, background: colors.dangerTint, foreground: colors.danger, glyph: 'alert-triangle' },
  warn: { border: colors.warn, background: colors.warnTint, foreground: colors.warn, glyph: 'alert-circle' },
  success: { border: colors.in, background: colors.inTint, foreground: colors.in, glyph: 'check-circle' },
};

export function Banner({ tone = 'info', title, message, actions }: BannerProps) {
  const palette = TONES[tone];
  return (
    <View
      accessibilityRole="alert"
      style={[styles.container, { borderLeftColor: palette.border, backgroundColor: palette.background }]}
    >
      <Feather name={palette.glyph} size={16} color={palette.foreground} style={styles.icon} />
      <View style={styles.body}>
        <Text style={styles.title}>{title}</Text>
        {message ? <Text style={styles.message}>{message}</Text> : null}
        {actions && actions.length > 0 ? (
          <View style={styles.actions}>
            {actions.map((action) => (
              <Pressable
                key={action.label}
                accessibilityRole="button"
                onPress={action.onPress}
                style={[styles.action, action.primary ? styles.actionPrimary : null]}
              >
                <Text style={[styles.actionText, action.primary ? styles.actionTextPrimary : null]}>
                  {action.label}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    gap: 9,
    paddingVertical: 11,
    paddingHorizontal: 11,
    borderWidth: 1,
    borderLeftWidth: 3,
    borderColor: colors.line,
    borderRadius: radius.sm,
  },
  icon: {
    marginTop: 1,
  },
  body: {
    flex: 1,
    gap: 4,
  },
  title: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.ink,
  },
  message: {
    fontSize: 12.5,
    lineHeight: 19,
    color: colors.ink2,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 6,
  },
  action: {
    height: 30,
    paddingHorizontal: 12,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.line2,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionPrimary: {
    backgroundColor: colors.brand,
    borderColor: colors.brand,
  },
  actionText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.ink,
  },
  actionTextPrimary: {
    color: colors.surface,
  },
});