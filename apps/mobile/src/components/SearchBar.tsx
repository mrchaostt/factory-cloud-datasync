import Feather from '@expo/vector-icons/Feather';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { SearchDirection, SearchValues } from '../types';
import { colors, radius } from '../theme';

export interface SearchBarProps {
  appliedKeyword: string;
  direction: SearchDirection;
  showDirection?: boolean;
  placeholder?: string;
  onSubmit: (values: SearchValues) => void;
}

const DIRECTIONS: Array<{ value: SearchDirection; label: string }> = [
  { value: '', label: '全部' },
  { value: 'in', label: '入库' },
  { value: 'out', label: '出库' },
];

export function SearchBar({
  appliedKeyword,
  direction,
  showDirection = true,
  placeholder = '搜索物料名称',
  onSubmit,
}: SearchBarProps) {
  const [keyword, setKeyword] = useState(appliedKeyword);

  useEffect(() => {
    setKeyword(appliedKeyword);
  }, [appliedKeyword]);

  const submit = () => {
    onSubmit({ keyword: keyword.trim(), direction });
  };

  const changeDirection = (next: SearchDirection) => {
    onSubmit({ keyword: keyword.trim(), direction: next });
  };

  return (
    <View style={styles.container}>
      <View style={styles.row}>
        <View style={styles.inputWrap}>
          <Feather name="search" size={15} color={colors.ink4} style={styles.searchIcon} />
          <TextInput
            value={keyword}
            onChangeText={setKeyword}
            onSubmitEditing={submit}
            placeholder={placeholder}
            placeholderTextColor={colors.ink4}
            returnKeyType="search"
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
            accessibilityLabel={placeholder}
          />
        </View>
        <Pressable accessibilityRole="button" onPress={submit} style={styles.queryButton}>
          <Text style={styles.queryText}>查询</Text>
        </Pressable>
      </View>
      {showDirection ? (
        <View style={styles.segment}>
          {DIRECTIONS.map((option) => {
            const active = option.value === direction;
            return (
              <Pressable
                key={option.label}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => changeDirection(option.value)}
                style={[styles.segmentButton, active ? styles.segmentButtonActive : null]}
              >
                <Text style={[styles.segmentText, active ? styles.segmentTextActive : null]}>
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    gap: 8,
  },
  inputWrap: {
    flex: 1,
    position: 'relative',
    justifyContent: 'center',
  },
  searchIcon: {
    position: 'absolute',
    left: 9,
    zIndex: 1,
  },
  input: {
    height: 36,
    paddingLeft: 30,
    paddingRight: 10,
    paddingVertical: 0,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    color: colors.ink,
    fontSize: 13.5,
    textAlignVertical: 'center',
  },
  queryButton: {
    height: 36,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  queryText: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.ink,
  },
  segment: {
    flexDirection: 'row',
    gap: 3,
    padding: 3,
    borderRadius: 8,
    backgroundColor: '#eaedf1',
  },
  segmentButton: {
    flex: 1,
    height: 28,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentButtonActive: {
    backgroundColor: colors.surface,
    elevation: 1,
  },
  segmentText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.ink2,
  },
  segmentTextActive: {
    color: colors.ink,
    fontWeight: '600',
  },
});