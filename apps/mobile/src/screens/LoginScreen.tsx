import { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { LoginResult } from '@factory-cloud-datasnyc/shared';
import { apiClient } from '../api/client';
import { saveStoredSession } from '../auth/tokenStore';
import { Banner } from '../components/Banner';
import { describeError, toApiError } from '../lib/apiError';
import { isAdminRole, MOBILE_ROLE_DENIED_MESSAGE, MOBILE_ROLE_DENIED_TITLE } from '../lib/roleAccess';
import { colors, serifTitle } from '../theme';

const BRAND_MARK = require('../../assets/brand-mark.png');

export interface LoginScreenProps {
  onLoggedIn: (result: LoginResult, persistent: boolean) => void;
  notice?: string | null;
  storageAvailable: boolean;
}

interface LoginError {
  title: string;
  message: string;
}

export function LoginScreen({ onLoggedIn, notice, storageAvailable }: LoginScreenProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<LoginError | null>(null);

  const submit = async () => {
    if (submitting) {
      return;
    }
    const name = username.trim();
    if (name.length === 0 || password.length === 0) {
      setError({ title: '请填写完整', message: '请输入用户名和密码。' });
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await apiClient.login(name, password);
      if (!isAdminRole(result.user.role)) {
        // 后端已按 client 类型返回 403；这里再校验角色，绝不落盘 logger 会话
        setError({ title: MOBILE_ROLE_DENIED_TITLE, message: MOBILE_ROLE_DENIED_MESSAGE });
        setSubmitting(false);
        return;
      }
      const persistent = await saveStoredSession({ token: result.token, user: result.user });
      onLoggedIn(result, persistent);
    } catch (caught) {
      const apiError = toApiError(caught);
      if (apiError.code === 'UNAUTHORIZED') {
        setError({ title: '登录失败', message: '用户名或密码不正确。' });
      } else if (apiError.code === 'FORBIDDEN') {
        setError({ title: MOBILE_ROLE_DENIED_TITLE, message: MOBILE_ROLE_DENIED_MESSAGE });
      } else {
        const info = describeError(apiError);
        setError({ title: info.title, message: info.message });
      }
      setSubmitting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <View style={styles.brandRow}>
          <View style={styles.mark}>
            <Image
              source={BRAND_MARK}
              style={styles.markImage}
              resizeMode="cover"
              accessibilityLabel="工厂物料"
            />
          </View>
          <View style={styles.brandText}>
            <Text style={styles.suite}>FACTORY MATERIAL · ANDROID</Text>
            <Text style={styles.product}>工厂物料入出库管理</Text>
          </View>
        </View>

        <Text style={styles.title}>老板 / 管理员登录</Text>
        <Text style={styles.description}>
          仅限老板或管理员账号登录。登录后可查看今日统计、流水和物料结存，并按账号权限管理职工与后台账号。
        </Text>

        {!storageAvailable ? (
          <View style={styles.storageNotice}>
            <Banner
              tone="warn"
              title="登录状态仅保存在内存"
              message="当前设备无法使用安全存储，关闭 App 后需要重新登录。"
            />
          </View>
        ) : null}

        <View style={styles.form}>
          <View style={styles.field}>
            <Text style={styles.label}>用户名</Text>
            <TextInput
              value={username}
              onChangeText={setUsername}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="username"
              textContentType="username"
              placeholder="请输入用户名"
              placeholderTextColor={colors.ink4}
              style={styles.input}
              accessibilityLabel="用户名"
              editable={!submitting}
            />
          </View>
          <View style={styles.field}>
            <Text style={styles.label}>密码</Text>
            <TextInput
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="current-password"
              textContentType="password"
              placeholder="请输入密码"
              placeholderTextColor={colors.ink4}
              style={styles.input}
              accessibilityLabel="密码"
              editable={!submitting}
              onSubmitEditing={() => {
                void submit();
              }}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: submitting }}
            disabled={submitting}
            onPress={() => {
              void submit();
            }}
            style={[styles.submit, submitting ? styles.submitDisabled : null]}
          >
            {submitting ? (
              <ActivityIndicator size="small" color={colors.surface} />
            ) : (
              <Text style={styles.submitText}>登录</Text>
            )}
          </Pressable>
          {error ? <Banner tone="danger" title={error.title} message={error.message} /> : null}
          {notice ? <Banner tone="warn" title="请重新登录" message={notice} /> : null}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  container: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingBottom: 28,
    backgroundColor: colors.canvas,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 26,
  },
  mark: {
    width: 42,
    height: 42,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: colors.side,
    borderWidth: 1,
    borderColor: 'rgba(204, 120, 92, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  markImage: {
    width: '100%',
    height: '100%',
  },
  brandText: {
    gap: 2,
  },
  suite: {
    fontSize: 10.5,
    color: colors.ink3,
  },
  product: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.ink2,
  },
  title: {
    ...serifTitle,
    fontSize: 22,
    fontWeight: '500',
    letterSpacing: -0.2,
    color: colors.ink,
  },
  description: {
    marginTop: 6,
    fontSize: 12,
    lineHeight: 19,
    color: colors.ink3,
  },
  storageNotice: {
    marginTop: 14,
  },
  form: {
    marginTop: 20,
    gap: 12,
  },
  field: {
    gap: 6,
  },
  label: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.ink2,
  },
  input: {
    height: 44,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: 8,
    backgroundColor: colors.surface,
    fontSize: 14,
    color: colors.ink,
  },
  submit: {
    height: 44,
    borderRadius: 8,
    backgroundColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitDisabled: {
    opacity: 0.6,
  },
  submitText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.surface,
  },
});