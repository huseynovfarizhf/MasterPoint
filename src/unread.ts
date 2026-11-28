import { useEffect, useRef, useState } from 'react';
import { api } from './api';

export function useUnreadMessages(token: string | undefined, revision: number, total?: number, sequence?: number) {
  const [unread, setUnread] = useState<number>(0);
  const appliedSequence = useRef<number | undefined>(undefined);
  useEffect(() => {
    setUnread(0);
    appliedSequence.current = undefined;
  }, [token]);

  useEffect(() => {
    if (!token) return;
    if (sequence !== undefined && sequence !== appliedSequence.current && total !== undefined) {
      appliedSequence.current = sequence;
      setUnread(total);
      return;
    }
    const controller = new AbortController();
    void api<{ total: number }>('/chat/unread', { token, signal: controller.signal })
      .then(({ total: count }) => {
        if (!controller.signal.aborted) setUnread(count);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [token, revision, total, sequence]);

  return token ? unread : 0;
}
