import { createContext, useContext, useEffect, useState, type PropsWithChildren } from 'react';
import { AppState, Platform } from 'react-native';
import { api, apiOrigin, type Session } from './api';

const Revision = createContext(0);

export const useLiveRevision = () => useContext(Revision);

export function LiveProvider({ children, session }: PropsWithChildren<{ session: Session | null }>) {
  const [revision, setRevision] = useState(0);
  const token = session?.token;
  const approvedProfessional = session?.user.role === 'professional' && session.user.status === 'approved';

  useEffect(() => {
    const update = () => setRevision((value) => value + 1);
    if (Platform.OS === 'web' && typeof EventSource !== 'undefined') {
      const stream = new EventSource(apiOrigin + '/api/events', { withCredentials: false });
      stream.addEventListener('change', update);
      stream.addEventListener('profile', update);
      stream.addEventListener('presence', update);
      stream.onmessage = update;
      // The periodic refresh also covers a stream interrupted by the hosting proxy.
      const timer = setInterval(update, 12_000);
      return () => {
        stream.close();
        clearInterval(timer);
      };
    }
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') update();
    }, 4_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!approvedProfessional || !token) return;
    const connectionId = Date.now().toString(36) + Math.random().toString(36).slice(2);
    const announce = () => {
      if (AppState.currentState === 'active' || Platform.OS === 'web') {
        void api('/presence', { method: 'POST', body: { connectionId }, token }).catch(() => {});
      }
    };
    const disconnect = () => {
      void api('/presence', { method: 'DELETE', body: { connectionId }, token }).catch(() => {});
    };
    announce();
    const timer = setInterval(announce, 15_000);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') announce();
      else disconnect();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
      disconnect();
    };
  }, [approvedProfessional, token]);

  return <Revision.Provider value={revision}>{children}</Revision.Provider>;
}
