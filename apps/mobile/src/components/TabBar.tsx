import Feather from '@expo/vector-icons/Feather';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { PageKey } from '../types';
import { colors } from '../theme';

interface TabDefinition {
  key: PageKey;
  label: string;
  icon: 'home' | 'list' | 'box' | 'users' | 'settings';
}

const TABS: TabDefinition[] = [
  { key: 'home', label: '首页', icon: 'home' },
  { key: 'movements', label: '流水', icon: 'list' },
  { key: 'stock', label: '结存', icon: 'box' },
  { key: 'workers', label: '职工', icon: 'users' },
  { key: 'manage', label: '管理', icon: 'settings' },
];

export interface TabBarProps {
  active: PageKey;
  onChange: (page: PageKey) => void;
}

export function TabBar({ active, onChange }: TabBarProps) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 6) }]}>
      {TABS.map((tab) => {
        const selected = tab.key === active;
        return (
          <Pressable
            key={tab.key}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={tab.label}
            onPress={() => onChange(tab.key)}
            style={styles.tab}
          >
            <Feather name={tab.icon} size={19} color={selected ? colors.brand : colors.ink3} />
            <Text style={[styles.label, selected ? styles.labelActive : null]}>{tab.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    paddingTop: 6,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    minHeight: 50,
  },
  label: {
    fontSize: 10.5,
    color: colors.ink3,
  },
  labelActive: {
    color: colors.brand,
    fontWeight: '600',
  },
});