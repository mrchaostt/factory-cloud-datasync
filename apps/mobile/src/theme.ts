import { Platform, type TextStyle, type ViewStyle } from 'react-native';

/** design/prototype/css/tokens.css 的设计令牌，React Native 侧同值映射 */
export const colors = {
  ink: '#151b21',
  ink2: '#47525d',
  ink3: '#78838e',
  ink4: '#a3adb7',
  line: '#e0e5ea',
  line2: '#ccd4db',
  surface: '#ffffff',
  surface2: '#f7f9fa',
  canvas: '#e8ecf0',
  side: '#16394f',
  brand: '#1c4a6e',
  brand2: '#2b6690',
  brandTint: '#e9f1f7',
  in: '#0d6a4d',
  inTint: '#e4f3ed',
  out: '#a0520c',
  outTint: '#fdf1e2',
  danger: '#b02a20',
  dangerTint: '#fdecea',
  warn: '#8a5a00',
  warnTint: '#fdf5e2',
} as const;

export const radius = {
  sm: 6,
  lg: 10,
} as const;

export const cardShadow: ViewStyle =
  Platform.select<ViewStyle>({
    ios: {
      shadowColor: '#151b21',
      shadowOpacity: 0.06,
      shadowRadius: 3,
      shadowOffset: { width: 0, height: 1 },
    },
    android: { elevation: 1 },
    default: {},
  }) ?? {};

export const numberText: TextStyle = {
  fontVariant: ['tabular-nums'],
};