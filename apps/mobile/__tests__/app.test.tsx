import { expect, jest, test } from '@jest/globals';
import { render, waitFor } from '@testing-library/react-native';
import App from '../App';
import { clearStoredSession, loadStoredSession } from '../src/auth/tokenStore';

jest.mock('../src/api/client', () => ({
  apiClient: {},
  setApiToken: jest.fn(),
}));

jest.mock('../src/auth/tokenStore', () => ({
  loadStoredSession: jest.fn(async () => ({
    session: {
      token: 'logger-token',
      user: { id: 'u-logger', displayName: '张录入', role: 'logger' },
    },
    persistent: true,
  })),
  saveStoredSession: jest.fn(async () => true),
  clearStoredSession: jest.fn(async () => undefined),
}));

jest.mock('../src/lib/excelDelivery', () => ({
  deliverExcelFile: jest.fn(async () => undefined),
}));

jest.mock('@expo/vector-icons/Feather', () => {
  const React = require('react');
  const { View } = require('react-native');
  return function FeatherMock() {
    return React.createElement(View);
  };
});

jest.mock('react-native-safe-area-context', () => {
  const React = require('react');
  const { View } = require('react-native');
  const insets = { top: 0, bottom: 0, left: 0, right: 0 };
  return {
    SafeAreaProvider: ({ children }: { children?: React.ReactNode }) =>
      React.createElement(View, null, children),
    SafeAreaView: ({ children, style }: { children?: React.ReactNode; style?: unknown }) =>
      React.createElement(View, { style }, children),
    useSafeAreaInsets: () => insets,
    useSafeAreaFrame: () => ({ x: 0, y: 0, width: 390, height: 844 }),
  };
});

test('启动时发现缓存的 logger 会话会清除缓存并回到老板登录页', async () => {
  const view = await render(<App />);
  expect(await view.findByText('手机端仅限老板账号（admin）登录。')).toBeTruthy();
  expect(await view.findByText('老板登录')).toBeTruthy();
  await waitFor(() => expect(jest.mocked(clearStoredSession)).toHaveBeenCalledTimes(1));
  expect(jest.mocked(loadStoredSession)).toHaveBeenCalledTimes(1);
  expect(view.queryByText('今日入库')).toBeNull();
});
