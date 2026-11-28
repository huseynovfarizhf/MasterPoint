import { createContext, useContext, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { AppState, Platform } from 'react-native';
import { fetch as expoFetch } from 'expo/fetch';
import { api, apiOrigin, type Session } from './api';
import { eventStreamParser } from './eventStream';

type Topic = 'public' | 'chat' | 'admin' | 'session';
type IncomingMessage = { conversationId: string; sequence: number };
type IncomingComplaint = { complaintId?: string; openCount: number; sequence: number };
type LiveState = {
  public: number;
  chat: number;
  admin: number;
  session: number;
  incomingMessage?: IncomingMessage;
  incomingComplaint?: IncomingComplaint;
  unreadTotal?: number;
  unreadSequence?: number;
  chatToken?: string;
};

const initialLive: LiveState = { public: 0, chat: 0, admin: 0, session: 0 };
const Revision = createContext(initialLive);

export const useLiveRevision = (topic: Topic = 'public') => useContext(Revision)[topic];
export const useLatestComplaint = () => useContext(Revision).incomingComplaint;

export function LiveProvider({ children, value }: PropsWithChildren<{ value: LiveState }>) {
  return <Revision.Provider value={value}>{children}</Revision.Provider>;
}

function advance(previous: LiveState): LiveState {
  return { ...previous, public: previous.public + 1, chat: previous.chat + 1, admin: previous.admin + 1, session: previous.session + 1 };
}

function useForeground() {
  const [foreground, setForeground] = useState(() =>
    Platform.OS === 'web' ? !document.hidden : AppState.currentState !== 'background',
  );

  useEffect(() => {
    if (Platform.OS === 'web') {
      const change = () => setForeground(!document.hidden);
      document.addEventListener('visibilitychange', change);
      return () => document.removeEventListener('visibilitychange', change);
    }
    const subscription = AppState.addEventListener('change', (state) => setForeground(state === 'active'));
    return () => subscription.remove();
  }, []);

  return foreground;
}

export function useLiveConnection(session: Session | null, onSessionInvalid: (token: string, code?: string) => void) {
  const liveRole = session?.user.status === 'approved';
  const token = liveRole ? session?.token : undefined;
  const participant = session?.user.role === 'customer' || session?.user.role === 'professional';
  const foreground = useForeground();
  const nativeActive = foreground || Platform.OS === 'web';
  const isForeground = useRef(foreground);
  isForeground.current = foreground;
  const [live, setLive] = useState<LiveState>(initialLive);
  const nextSequence = useRef(0);

  useEffect(() => {
    setLive(initialLive);
  }, [session?.token]);

  useEffect(() => {
    // Keeping the authenticated web stream open in a hidden tab permits desktop notifications.
    if (!nativeActive) return;
    if (Platform.OS !== 'web' && !apiOrigin) return;
    let stopped = false;
    let activeRequest: AbortController | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let usable = false;
    let retry = 600;

    const dial = async () => {
      if (stopped) return;
      const controller = new AbortController();
      activeRequest = controller;
      const streamFetch = Platform.OS === 'web' ? globalThis.fetch : expoFetch;
      const headers: Record<string, string> = { Accept: 'text/event-stream' };
      if (token) headers.Authorization = 'Bearer ' + token;
      let keepalive = setTimeout(() => controller.abort(), 40_000);
      usable = false;

      try {
        const response = await streamFetch(apiOrigin + '/api/events', {
          headers, signal: controller.signal, credentials: 'omit',
        });
        if (response.status === 401 && token) {
          const error = await response.json().catch(() => null);
          if (!stopped) onSessionInvalid(token, error?.code);
          return;
        }
        if (!response.ok || !response.body) throw new Error('Event stream unavailable');
        const parser = eventStreamParser(({ name, data }) => {
          if (stopped) return;
          if (name === 'ready') {
            retry = 600;
            usable = true;
            setLive(advance);
          } else if (name === 'profile' || name === 'presence' || name === 'change') {
            setLive((old) => ({ ...old, public: old.public + 1 }));
          } else if (name === 'registrations' || name === 'admin') {
            setLive((old) => ({ ...old, admin: old.admin + 1 }));
          } else if (name === 'complaints') {
            const incoming = data.reason === 'new' && typeof data.openCount === 'number' && Number.isSafeInteger(data.openCount)
              ? { sequence: ++nextSequence.current, openCount: data.openCount,
                  complaintId: typeof data.complaintId === 'string' ? data.complaintId : undefined }
              : undefined;
            setLive((old) => ({
              ...old, admin: old.admin + 1, incomingComplaint: incoming ?? old.incomingComplaint,
            }));
          } else if (name === 'session') {
            if ((data.reason === 'expired' || data.code === 'session_expired') && token) onSessionInvalid(token, 'session_expired');
            else if (data.reason === 'revoked' && token) onSessionInvalid(token);
            else setLive((old) => ({ ...old, session: old.session + 1 }));
          } else if (name === 'chat') {
            const sequence = ++nextSequence.current;
            setLive((old) => ({
              ...old,
              chat: old.chat + 1,
              chatToken: token,
              ...(typeof data.unreadTotal === 'number' ? { unreadTotal: data.unreadTotal, unreadSequence: sequence } : {}),
              ...(data.incoming === true && typeof data.conversationId === 'string' ?
                { incomingMessage: { conversationId: data.conversationId, sequence } } : {}),
            }));
          }
        });
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        try {
          while (!stopped) {
            const chunk = await reader.read();
            if (chunk.done) break;
            clearTimeout(keepalive);
            keepalive = setTimeout(() => controller.abort(), 40_000);
            parser(decoder.decode(chunk.value, { stream: true }));
          }
        } finally {
          reader.releaseLock();
        }
      } catch {
        // Resume after temporary network interruptions or a buffering proxy.
      } finally {
        clearTimeout(keepalive);
        usable = false;
      }

      if (!stopped) {
        reconnect = setTimeout(() => void dial(), retry);
        retry = Math.min(retry * 2, 12_000);
      }
    };

    void dial();
    const fallback = setInterval(() => {
      if (!usable && isForeground.current) setLive(advance);
    }, 8_000);
    return () => {
      stopped = true;
      activeRequest?.abort();
      clearTimeout(reconnect);
      clearInterval(fallback);
    };
  }, [token, nativeActive, onSessionInvalid]);

  useEffect(() => {
    if (!participant || !token || !foreground) return;
    const connectionId = 'app-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    const announce = () => {
      void api('/presence', { method: 'POST', body: { connectionId }, token }).catch(() => {});
    };
    announce();
    const timer = setInterval(announce, 12_000);
    return () => {
      clearInterval(timer);
      void api('/presence', { method: 'DELETE', body: { connectionId }, token }).catch(() => {});
    };
  }, [participant, token, foreground]);

  return { live, foreground };
}
