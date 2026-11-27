import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

/** 回到前台时重新取数；不做轮询、不订阅实时推送 */
export function useAppActiveRefresh(onActive: () => void): void {
  const callbackRef = useRef(onActive);
  callbackRef.current = onActive;

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        callbackRef.current();
      }
    });
    return () => {
      subscription.remove();
    };
  }, []);
}