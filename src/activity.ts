import { useCallback, useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { api, ApiError } from './api';

const activityInterval = 15_000;

export function useUserActivity(token: string | undefined, onSessionInvalid: (token: string, code?: string) => void) {
  const send = useRef<() => void>(() => {});

  useEffect(() => {
    if (!token) return;
    let lastSent = 0;
    let pending: ReturnType<typeof setTimeout> | undefined;
    let active = true;

    const post = () => {
      pending = undefined;
      lastSent = Date.now();
      void api('/activity', { method: 'POST', token }).catch((error: unknown) => {
        if (active && error instanceof ApiError && error.status === 401) onSessionInvalid(token, error.code);
      });
    };
    send.current = () => {
      const remaining = activityInterval - (Date.now() - lastSent);
      if (remaining <= 0) post();
      else if (!pending) pending = setTimeout(post, remaining);
    };

    const record = (event: Event) => {
      if (event.isTrusted) send.current();
    };
    const events = ['pointerdown', 'keydown', 'wheel', 'input'] as const;
    if (Platform.OS === 'web') {
      for (const event of events) document.addEventListener(event, record, { passive: true, capture: true });
    }

    return () => {
      active = false;
      send.current = () => {};
      clearTimeout(pending);
      if (Platform.OS === 'web') {
        for (const event of events) document.removeEventListener(event, record, true);
      }
    };
  }, [token, onSessionInvalid]);

  return useCallback(() => send.current(), []);
}
