import { Platform, type TextStyle, type ViewStyle } from 'react-native';

/** design/prototype/css/tokens.css 的设计令牌，React Native 侧同值映射 */
export const colors = {
  ink: '#141413',
  ink2: '#3d3d3a',
  ink3: '#6c6a64',
  ink4: '#8e8b82',
  line: '#e6dfd8',
  line2: '#d5cdc3',
  surface: '#ffffff',
  surface2: '#f5f0e8',
  surface3: '#efe9de',
  canvas: '#faf9f5',
  side: '#181715',
  side2: '#252320',
  brand: '#cc785c',
  brand2: '#a9583e',
  brandTint: '#f9ede8',
  in: '#2e7d5b',
  inTint: '#edf6f1',
  inLine: '#c0dfd0',
  out: '#a85520',
  outTint: '#fbf0e6',
  outLine: '#eccdb5',
  danger: '#c64545',
  dangerTint: '#fceeee',
  dangerLine: '#f1c6c6',
  warn: '#9e6d0b',
  warnTint: '#fcf5e3',
  warnLine: '#ecdca8',
} as const;

export const radius = {
  sm: 8,
  lg: 12,
} as const;

export const cardShadow: ViewStyle =
  Platform.select<ViewStyle>({
    ios: {
      shadowColor: '#141413',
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

export const serifTitle: TextStyle =
  Platform.select<TextStyle>({
    ios: { fontFamily: 'Georgia' },
    android: { fontFamily: 'serif' },
    default: { fontFamily: 'Georgia, serif' },
  }) ?? {};