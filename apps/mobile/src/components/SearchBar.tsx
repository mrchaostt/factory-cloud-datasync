import Feather from '@expo/vector-icons/Feather';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { SearchDirection, SearchValues } from '../types';
import { colors, radius } from '../theme';

export interface SearchBarProps {
  appliedKeyword: string;
  direction: SearchDirection;
  appliedFrom?: string;
  appliedTo?: string;
  showDirection?: boolean;
  showDateRange?: boolean;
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
  appliedFrom = '',
  appliedTo = '',
  showDirection = true,
  showDateRange = false,
  placeholder = '搜索物料名称',
  onSubmit,
}: SearchBarProps) {
  const [keyword, setKeyword] = useState(appliedKeyword);
  const [from, setFrom] = useState(appliedFrom);
  const [to, setTo] = useState(appliedTo);

  useEffect(() => {
    setKeyword(appliedKeyword);
  }, [appliedKeyword]);

  useEffect(() => {
    setFrom(appliedFrom);
  }, [appliedFrom]);

  useEffect(() => {
    setTo(appliedTo);
  }, [appliedTo]);

  const submit = () => {
    onSubmit({ keyword: keyword.trim(), direction, from: from.trim(), to: to.trim() });
  };

  const changeDirection = (next: SearchDirection) => {
    onSubmit({ keyword: keyword.trim(), direction: next, from: from.trim(), to: to.trim() });
  };

  const clearDates = () => {
    setFrom('');
    setTo('');
    onSubmit({ keyword: keyword.trim(), direction, from: '', to: '' });
  };

  const hasDate = from.trim().length > 0 || to.trim().length > 0;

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
      {showDateRange ? (
        <View style={styles.dateRow}>
          <TextInput
            value={from}
            onChangeText={setFrom}
            onSubmitEditing={submit}
            placeholder="开始 YYYY-MM-DD"
            placeholderTextColor={colors.ink4}
            returnKeyType="search"
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={10}
            style={styles.dateInput}
            accessibilityLabel="开始日期"
            testID="search-from-input"
          />
          <Text style={styles.dateSeparator}>至</Text>
          <TextInput
            value={to}
            onChangeText={setTo}
            onSubmitEditing={submit}
            placeholder="结束 YYYY-MM-DD"
            placeholderTextColor={colors.ink4}
            returnKeyType="search"
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={10}
            style={styles.dateInput}
            accessibilityLabel="结束日期"
            testID="search-to-input"
          />
          {hasDate ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="清空日期"
              testID="search-date-clear"
              onPress={clearDates}
              style={styles.clearButton}
            >
              <Text style={styles.clearText}>清空</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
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
  dateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dateInput: {
    flex: 1,
    height: 34,
    paddingHorizontal: 9,
    paddingVertical: 0,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    color: colors.ink,
    fontSize: 12.5,
    textAlignVertical: 'center',
  },
  dateSeparator: {
    fontSize: 12,
    color: colors.ink3,
  },
  clearButton: {
    height: 34,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearText: {
    fontSize: 12,
    color: colors.ink2,
  },
  segment: {
    flexDirection: 'row',
    gap: 3,
    padding: 3,
    borderRadius: 8,
    backgroundColor: colors.surface3,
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