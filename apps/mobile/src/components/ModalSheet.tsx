import Feather from '@expo/vector-icons/Feather';
import type { ReactNode } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '../theme';

export interface ModalSheetProps {
  visible: boolean;
  title: string;
  onClose: () => void;
  testID?: string;
  children: ReactNode;
}

/** 手机端统一弹窗：透明遮罩 + 居中卡片，关闭按钮显式可点，不依赖手势。 */
export function ModalSheet({ visible, title, onClose, testID, children }: ModalSheetProps) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card} testID={testID}>
          <View style={styles.head}>
            <Text style={styles.title}>{title}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭弹窗"
              onPress={onClose}
              style={styles.close}
            >
              <Feather name="x" size={16} color={colors.ink3} />
            </Pressable>
          </View>
          {children}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    backgroundColor: 'rgba(20, 20, 19, 0.45)',
  },
  card: {
    gap: 12,
    paddingVertical: 16,
    paddingHorizontal: 16,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
    color: colors.ink,
  },
  close: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
