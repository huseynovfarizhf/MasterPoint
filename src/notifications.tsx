import { useCallback, useEffect, useRef, useState } from 'react';
import Constants from 'expo-constants';
import { isDevice } from 'expo-device';
import { AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Bell, BellOff, MessageCircle, X } from 'lucide-react-native';
import { api } from './api';
import type { Locale } from './i18n';
import { readPreference, writePreference } from './storage';
import { colors, type T } from './theme';

const messagesChannel = 'messages';
const projectId = Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId;
const nativePushAvailable = Platform.OS !== 'web' && isDevice && Constants.executionEnvironment !== 'storeClient' && Boolean(projectId);

type PushChoice = {
  enabled: boolean;
  deviceId: string;
};

type Transport = typeof import('expo-notifications');
let transport: Promise<Transport> | undefined;

function loadTransport() {
  transport ??= import('expo-notifications').then((module) => {
    module.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false,
      }),
    });
    return module;
  });
  return transport;
}

async function registerForPush(token: string, deviceId: string, locale: Locale, ask: boolean) {
  if (!nativePushAvailable || !projectId) return false;
  const { enabled } = await api<{ enabled: boolean }>('/push/status', { token });
  if (!enabled) return false;
  const notifications = await loadTransport();
  if (Platform.OS === 'android') {
    await notifications.setNotificationChannelAsync(messagesChannel, {
      name: 'UstaTap', importance: notifications.AndroidImportance.DEFAULT,
    });
  }
  let permission = await notifications.getPermissionsAsync();
  if (!permission.granted && ask) permission = await notifications.requestPermissionsAsync();
  if (!permission.granted && permission.ios?.status !== notifications.IosAuthorizationStatus.PROVISIONAL) return false;
  const pushToken = await notifications.getExpoPushTokenAsync({ projectId });
  await api('/push/devices/' + deviceId, { method: 'PUT', token, body: { token: pushToken.data, locale } });
  return true;
}

export function useMessageNotifications(
  token: string | undefined, userId: string | undefined, locale: Locale, onOpen: (id: string) => void,
) {
  const [choice, setChoice] = useState<PushChoice | null>(null);
  const [webEnabled, setWebEnabled] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [available, setAvailable] = useState(false);
  const open = useRef(onOpen);
  const currentToken = useRef(token);
  currentToken.current = token;
  const nativeKey = userId ? 'message-push.' + userId : '';
  const browserKey = userId ? 'message-browser.' + userId : '';
  const browserAvailable = Platform.OS === 'web' && typeof Notification !== 'undefined' && globalThis.isSecureContext;
  open.current = onOpen;

  useEffect(() => {
    setChoice(null);
    setWebEnabled(false);
    setError(false);
    setBusy(false);
    setAvailable(false);
    if (!token || !userId) return;
    let active = true;

    if (browserAvailable) {
      setAvailable(true);
      void readPreference(browserKey, false).then((enabled) => {
        if (active) setWebEnabled(enabled && Notification.permission === 'granted');
      });
    } else if (nativePushAvailable) {
      void Promise.all([
        readPreference<PushChoice | null>(nativeKey, null),
        api<{ enabled: boolean }>('/push/status', { token }),
      ]).then(([stored, status]) => {
        if (!active) return;
        setChoice(stored);
        setAvailable(status.enabled);
      }).catch(() => {});
    }
    return () => { active = false; };
  }, [token, userId, browserAvailable, browserKey, nativeKey]);

  const enabled = browserAvailable ? webEnabled : Boolean(choice?.enabled);
  const deviceId = choice?.deviceId;
  useEffect(() => {
    if (!token || !deviceId || !enabled || !nativePushAvailable) return;
    const refresh = () => void registerForPush(token, deviceId, locale, false).catch(() => {});
    refresh();
    // Re-register on return from settings or a token rotation.
    const listener = AppState.addEventListener('change', (state) => { if (state === 'active') refresh(); });
    return () => listener.remove();
  }, [token, deviceId, enabled, locale]);

  useEffect(() => {
    if (!nativePushAvailable || !token || !enabled) return;
    let active = true;
    let remove: (() => void) | undefined;
    let lastOpened: string | undefined;

    void loadTransport().then((notifications) => {
      if (!active) return;
      const respond = (response: import('expo-notifications').NotificationResponse) => {
        const { data } = response.notification.request.content;
        const requestId = response.notification.request.identifier;
        if (data?.type !== 'chat' || typeof data.conversationId !== 'string' || requestId === lastOpened) return;
        lastOpened = requestId;
        void notifications.clearLastNotificationResponseAsync().catch(() => {});
        open.current(data.conversationId);
      };
      const listener = notifications.addNotificationResponseReceivedListener(respond);
      remove = () => listener.remove();
      const response = notifications.getLastNotificationResponse();
      if (response) respond(response);
    }).catch(() => {});

    return () => { active = false; remove?.(); };
  }, [token, enabled]);

  const toggle = async () => {
    if (!token || !userId || busy) return;
    const next = !enabled;
    setBusy(true);
    setError(false);

    try {
      if (browserAvailable) {
        if (next && await Notification.requestPermission() !== 'granted') {
          if (currentToken.current === token) setError(true);
          return;
        }
        await writePreference(browserKey, next);
        if (currentToken.current === token) setWebEnabled(next);
      } else {
        let id = deviceId ?? await readPreference<string | null>('notification-install', null);
        if (!id) {
          id = 'install-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
          await writePreference('notification-install', id);
        }
        if (next && !await registerForPush(token, id, locale, true)) {
          if (currentToken.current === token) setError(true);
          return;
        }
        if (!next) await api('/push/devices/' + id, { method: 'DELETE', token });
        const setting = { deviceId: id, enabled: next };
        await writePreference(nativeKey, setting);
        if (currentToken.current === token) setChoice(setting);
      }
    } catch {
      if (currentToken.current === token) setError(true);
    } finally {
      if (currentToken.current === token) setBusy(false);
    }
  };

  const systemNotice = useCallback((title: string, body: string, conversationId: string) => {
    if (!webEnabled || !browserAvailable || !document.hidden || Notification.permission !== 'granted') return;
    try {
      const notice = new Notification(title, { body, tag: 'ustatap-message-' + conversationId });
      notice.onclick = () => {
        window.focus();
        open.current(conversationId);
        notice.close();
      };
    } catch {
      // The in-app banner remains available on browsers with a restricted notification API.
    }
  }, [browserAvailable, webEnabled]);

  return { available, enabled, busy, error, toggle, systemNotice };
}

export function NotificationSettings({
  t, enabled, busy, error, toggle,
}: { t: T; enabled: boolean; busy: boolean; error: boolean; toggle: () => void }) {
  return (
    <View style={styles.settings}>
      <Pressable accessibilityRole="switch" accessibilityState={{ checked: enabled, disabled: busy }} disabled={busy}
        onPress={toggle} style={({ pressed }) => [styles.settingButton, pressed && styles.pressed]}>
        {enabled ? <Bell size={16} color={colors.primary} /> : <BellOff size={16} color={colors.muted} />}
        <Text style={styles.settingText}>{t('alerts.settings')}</Text>
        <Text style={styles.settingState}>{t(enabled ? 'alerts.enabled' : 'alerts.disabled')}</Text>
      </Pressable>
      {error && <Text accessibilityRole="alert" style={styles.error}>{t('alerts.permission')}</Text>}
    </View>
  );
}

export function MessageNotice({ t, onOpen, onDismiss, top }: {
  t: T; onOpen: () => void; onDismiss: () => void; top: number;
}) {
  return (
    <View style={[styles.notice, { top }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={t('alerts.open')} onPress={onOpen} style={styles.noticePress}>
        <View style={styles.icon}><MessageCircle size={19} color={colors.primary} /></View>
        <View style={styles.noticeText}>
          <Text accessibilityLiveRegion="polite" style={styles.noticeTitle}>{t('alerts.message')}</Text>
          <Text style={styles.noticeBody}>{t('alerts.open')}</Text>
        </View>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={t('alerts.dismiss')} onPress={onDismiss} style={styles.dismiss}>
        <X size={17} color={colors.muted} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  settings: { alignSelf: 'center', width: '100%', maxWidth: 630, paddingHorizontal: 16, paddingVertical: 7 },
  settingButton: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 42, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  settingText: { color: colors.ink, fontSize: 13, fontWeight: '700', flex: 1 },
  settingState: { color: colors.primary, fontWeight: '700', fontSize: 12 },
  error: { color: colors.red, fontSize: 12, marginTop: 4 },
  pressed: { opacity: 0.75 },
  notice: { position: 'absolute', right: 12, maxWidth: '92%', width: 310, flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.line, borderWidth: 1, borderRadius: 13, zIndex: 55, elevation: 10, boxShadow: '0px 8px 24px #15213B25' },
  noticePress: { flex: 1, minHeight: 65, padding: 10, flexDirection: 'row', alignItems: 'center', gap: 9 },
  icon: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: colors.blueTint },
  noticeText: { flex: 1 },
  noticeTitle: { color: colors.ink, fontWeight: '800', fontSize: 14 },
  noticeBody: { color: colors.muted, fontSize: 12, marginTop: 2 },
  dismiss: { paddingHorizontal: 10, alignSelf: 'stretch', justifyContent: 'center' },
});
