import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, AppState, BackHandler, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { ArrowLeft, ArrowRight, Check, CheckCheck, ChevronRight, Ellipsis, Flag, MessageCircle, Send, ShieldBan, X } from 'lucide-react-native';
import { ApiError, api, type Availability, type Catalog, type Session } from './api';
import { availabilityColors } from './discovery';
import type { Locale } from './i18n';
import { useLiveRevision } from './live';
import { colors, type T } from './theme';

type Presence = Availability | 'offline';
type Participant = {
  name: string;
  online: boolean;
  availability?: Availability | null;
  effectiveAvailability?: Presence;
};

type Conversation = {
  id: string;
  lastMessage?: string;
  unreadCount: number;
  updatedAt?: string;
} & Participant;

type Message = { id: string; senderId: string; body: string; createdAt: string; readAt?: string | null };
type Thread = { messages: Message[]; blocked: boolean; blockedByMe: boolean } & Participant;

export type ChatScreenProps = {
  session: Session | null;
  onRequireAccount: () => void;
  conversationId?: string;
  selectionRevision?: number;
  visible?: boolean;
  embedded?: boolean;
  catalog: Catalog;
  t: T;
  locale: Locale;
};

export function ChatScreen({
  session, onRequireAccount, conversationId, selectionRevision, visible = true, embedded = false, t, locale,
}: ChatScreenProps) {
  if (!session || session.user.status !== 'approved' || session.user.role === 'admin') {
    return (
      <ScrollView style={styles.grow} contentContainerStyle={[styles.page, embedded && styles.embeddedPage]}>
        <View style={styles.width}>
          {!embedded && <Text accessibilityRole="header" style={styles.heading}>{t('chat.title')}</Text>}
          <View style={styles.empty}>
            <View style={styles.iconBox}><MessageCircle size={27} color={colors.primary} /></View>
            <Text style={[styles.title, styles.emptyTitle]}>{t(session ? 'chat.unavailable' : 'chat.prompt')}</Text>
            {!session && (
              <Pressable accessibilityRole="button" style={styles.primary} onPress={onRequireAccount}>
                <Text style={styles.primaryLabel}>{t('chat.signIn')}</Text>
                <ArrowRight size={17} color="#fff" />
              </Pressable>
            )}
          </View>
        </View>
      </ScrollView>
    );
  }
  return <Inbox key={session.user.id} session={session} conversationId={conversationId}
    selectionRevision={selectionRevision} visible={visible} embedded={embedded} t={t} locale={locale} />;
}

function Inbox({ session, conversationId, selectionRevision, visible, embedded, t, locale }: {
  session: Session; conversationId?: string; selectionRevision?: number; visible: boolean; embedded: boolean; t: T; locale: Locale;
}) {
  const [selected, setSelected] = useState(conversationId);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [items, setItems] = useState<Conversation[] | null>(null);
  const [error, setError] = useState(false);
  const revision = useLiveRevision('chat');
  const active = useForeground(visible);
  const refresh = useCallback(async (signal: AbortSignal) => {
    try {
      const result = await api<{ items: Conversation[] }>('/chat', { token: session.token, signal });
      if (signal.aborted) return;
      setItems(result.items);
      setError(false);
    } catch {
      if (!signal.aborted) setError(true);
    }
  }, [session.token]);

  useEffect(() => {
    setSelected(conversationId);
  }, [conversationId, selectionRevision]);

  useChatRefresh(refresh, 4500, active && !selected, revision);

  if (selected) {
    return <ConversationView key={selected} id={selected} session={session}
      body={drafts[selected] ?? ''} setBody={(update) => setDrafts((previous) => ({
        ...previous,
        [selected]: typeof update === 'function' ? update(previous[selected] ?? '') : update,
      }))} back={() => setSelected(undefined)} active={active} visible={visible}
      embedded={embedded} revision={revision} t={t} locale={locale} />;
  }

  return (
    <ScrollView style={styles.grow} contentContainerStyle={[styles.page, embedded && styles.embeddedPage]}>
      <View style={styles.width}>
        {!embedded && <>
          <Text accessibilityRole="header" style={styles.heading}>{t('chat.title')}</Text>
          <Text style={styles.muted}>{t('chat.intro')}</Text>
        </>}
        {error ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{t('chat.reconnecting')}</Text> : null}
        {!items && !error ? <ActivityIndicator style={styles.loading} color={colors.primary} /> : null}
        {items?.length === 0 ? (
          <View style={styles.empty}>
            <View style={styles.iconBox}><MessageCircle size={27} color={colors.primary} /></View>
            <Text style={[styles.title, styles.emptyTitle]}>{t('chat.emptyTitle')}</Text>
            <Text style={[styles.muted, styles.emptyTitle]}>{t('chat.emptyBody')}</Text>
          </View>
        ) : null}
        {items?.length ? (
          <View style={styles.inbox}>
            {items.map((conversation, index) => (
              <Pressable key={conversation.id} accessibilityRole="button" onPress={() => setSelected(conversation.id)}
                style={({ pressed }) => [styles.conversation, index !== items.length - 1 && styles.divider, pressed && styles.pressed]}>
                <Avatar name={conversation.name} status={presenceOf(conversation)} />
                <View style={styles.grow}>
                  <Text style={styles.title} numberOfLines={1}>{conversation.name}</Text>
                  {conversation.lastMessage ? <Text style={styles.muted} numberOfLines={1}>{conversation.lastMessage}</Text> : null}
                  <ParticipantStatus participant={conversation} t={t} />
                </View>
                {conversation.unreadCount > 0 ? <View style={styles.unread}>
                  <Text style={styles.unreadLabel}>{conversation.unreadCount.toLocaleString(locale)}</Text>
                </View> : null}
                <ChevronRight size={18} color={colors.muted} />
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

function ConversationView({ id, session, t, locale, back, body, setBody, active, visible, embedded, revision }: {
  id: string; session: Session; t: T; locale: Locale; back: () => void; body: string;
  setBody: (value: string | ((draft: string) => string)) => void;
  active: boolean; visible: boolean; embedded: boolean; revision: number;
}) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const [inaccessible, setInaccessible] = useState(false);
  const [sendingError, setSendingError] = useState('');
  const [actionsOpen, setActionsOpen] = useState(false);
  const [dialog, setDialog] = useState<'block' | 'report' | null>(null);
  const [reason, setReason] = useState('');
  const [actionPending, setActionPending] = useState(false);
  const [actionNotice, setActionNotice] = useState('');
  const threadScroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const shouldScroll = useRef(true);
  const lastPoll = useRef(0);
  const path = `/chat/${encodeURIComponent(id)}`;
  const refresh = useCallback(async (signal: AbortSignal) => {
    const sentAt = lastPoll.current;
    try {
      const result = await api<Thread>(path + '?markRead=0', { token: session.token, signal });
      if (signal.aborted) return;
      if (lastPoll.current === sentAt) setThread(result);
      setError(false);
    } catch (failure) {
      if (signal.aborted) return;
      if (failure instanceof ApiError && [401, 403, 404].includes(failure.status)) {
        setThread(null);
        setInaccessible(true);
      } else {
        setError(true);
      }
    }
  }, [path, session.token]);
  useChatRefresh(refresh, 2400, active && !inaccessible, revision);
  const receipts = useReadReceipts(path, session, thread, active && !inaccessible);
  const newestSent = thread?.messages.findLast((message) => message.senderId === session.user.id);

  useEffect(() => {
    if (Platform.OS !== 'android' || !visible) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      back();
      return true;
    });
    return () => subscription.remove();
  }, [back, visible]);

  async function send() {
    const text = body.trim();
    if (!text || sending || !thread || thread.blocked) return;
    setSending(true);
    setSendingError('');
    try {
      const message = await api<Message>(path, {
        method: 'POST', token: session.token, body: { body: text },
      });
      lastPoll.current += 1;
      shouldScroll.current = true;
      setThread((current) => current && !current.messages.some(({ id }) => id === message.id)
        ? { ...current, messages: [...current.messages, message] } : current);
      setBody((draft) => draft.trim() === text ? '' : draft);
    } catch (failure) {
      setSendingError(failure instanceof ApiError && failure.code === 'community_rules_required'
        ? 'error.communityRulesRequired' : 'chat.sendError');
      if (failure instanceof ApiError && failure.code === 'conversation_blocked') {
        setThread((current) => current ? { ...current, blocked: true } : current);
      }
    } finally {
      setSending(false);
    }
  }

  async function setBlock(blocked: boolean) {
    if (actionPending) return;
    setActionPending(true);
    setActionNotice('');
    try {
      const result = await api<Pick<Thread, 'blocked' | 'blockedByMe'>>(path + '/block', {
        method: blocked ? 'POST' : 'DELETE', token: session.token,
      });
      lastPoll.current += 1;
      setThread((current) => current ? { ...current, ...result } : current);
      setDialog(null);
      setActionsOpen(false);
    } catch {
      setActionNotice('chat.actionError');
    } finally {
      setActionPending(false);
    }
  }

  async function sendReport() {
    if (reason.trim().length < 3 || actionPending) return;
    setActionPending(true);
    setActionNotice('');
    try {
      await api(path + '/report', {
        method: 'POST', token: session.token, body: { reason: reason.trim() },
      });
      setDialog(null);
      setActionNotice('chat.reportSuccess');
    } catch {
      setActionNotice('chat.actionError');
    } finally {
      setActionPending(false);
    }
  }

  return (
    <KeyboardAvoidingView style={[styles.threadPage, embedded && styles.embeddedThread]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.width, styles.room, embedded && styles.embeddedRoom]}>
        <View style={styles.threadHeader}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('chat.back')} style={styles.back} onPress={back}>
            <ArrowLeft size={22} color={colors.primary} />
          </Pressable>
          {thread ? <Avatar name={thread.name} status={presenceOf(thread)} /> : null}
          <View style={styles.grow}>
            <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>{thread?.name ?? t('chat.title')}</Text>
            {thread ? <ParticipantStatus participant={thread} t={t} /> : null}
          </View>
          {thread ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t('chat.actions')}
              accessibilityState={{ expanded: actionsOpen }} style={styles.back}
              onPress={() => { setActionsOpen(!actionsOpen); setActionNotice(''); }}>
              <Ellipsis size={23} color={colors.primary} />
            </Pressable>
          ) : null}
        </View>
        {thread && actionsOpen ? (
          <View style={styles.moderationActions}>
            <Pressable accessibilityRole="button" style={styles.moderationButton} disabled={actionPending}
              onPress={() => { setActionsOpen(false); setReason(''); setActionNotice(''); setDialog('report'); }}>
              <Flag size={17} color={colors.red} />
              <Text style={styles.moderationLabel}>{t('chat.report')}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={styles.moderationButton} disabled={actionPending}
              onPress={() => {
                if (thread.blockedByMe) void setBlock(false);
                else { setActionsOpen(false); setActionNotice(''); setDialog('block'); }
              }}>
              <ShieldBan size={17} color={colors.red} />
              <Text style={styles.moderationLabel}>{t(thread.blockedByMe ? 'chat.unblock' : 'chat.block')}</Text>
            </Pressable>
          </View>
        ) : null}
        {inaccessible ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{t('chat.accessLost')}</Text> : null}
        {error && !inaccessible ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{t('chat.reconnecting')}</Text> : null}
        {sendingError ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{t(sendingError)}</Text> : null}
        {!dialog && actionNotice ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{t(actionNotice)}</Text> : null}
        <ScrollView keyboardShouldPersistTaps="handled" ref={threadScroll}
          style={styles.grow} contentContainerStyle={styles.messages}
          onLayout={({ nativeEvent }) => receipts.updateViewportHeight(nativeEvent.layout.height)}
          onScroll={({ nativeEvent }) => {
            const { contentOffset, layoutMeasurement, contentSize } = nativeEvent;
            shouldScroll.current = contentOffset.y + layoutMeasurement.height > contentSize.height - 72;
            receipts.updateViewport(contentOffset.y, layoutMeasurement.height);
          }}
          scrollEventThrottle={75}
          onContentSizeChange={() => {
            if (shouldScroll.current) threadScroll.current?.scrollToEnd({ animated: false });
          }}>
          {!thread && !error && !inaccessible ? <View style={styles.waiting}>
            <ActivityIndicator color={colors.primary} />
            <Text style={styles.muted}>{t('chat.reading')}</Text>
          </View> : null}
          {thread && !thread.messages.length ? <Text style={styles.emptyMessage}>{t('chat.noMessages')}</Text> : null}
          {thread?.messages.map((message) => {
            const mine = message.senderId === session.user.id;
            return (
              <View key={message.id} style={[styles.bubble, mine ? styles.mine : styles.theirs]}
                onLayout={!mine && !message.readAt ? ({ nativeEvent }) => {
                  receipts.updateBubble(message.id, nativeEvent.layout.y, nativeEvent.layout.height);
                } : undefined}>
                <Text selectable style={mine ? styles.mineBody : styles.messageBody}>{message.body}</Text>
                <View style={[styles.messageMeta, mine && styles.messageMetaMine]}>
                  <Text style={mine ? styles.mineTime : styles.meta}>{displayTime(message.createdAt, locale, t)}</Text>
                  {newestSent?.id === message.id && (
                    <View accessible accessibilityLabel={t(message.readAt ? 'chat.readStatus' : 'chat.sentStatus')} style={styles.receipt}>
                      {message.readAt ? <CheckCheck size={14} color="#E8EEFF" /> : <Check size={14} color="#E8EEFF" />}
                    </View>
                  )}
                </View>
              </View>
            );
          })}
        </ScrollView>
        {thread?.blocked ? <Text accessibilityLiveRegion="polite" style={styles.notice}>
          {t(thread.blockedByMe ? 'chat.blockedByMe' : 'chat.blocked')}
        </Text> : null}
        {!thread?.blocked && !inaccessible ? <View style={styles.composer}>
          <TextInput accessibilityLabel={t('chat.placeholder')} multiline value={body}
            onChangeText={setBody} maxLength={2000} style={styles.composerInput}
            placeholder={t('chat.placeholder')} placeholderTextColor={colors.muted} />
          <Pressable accessibilityRole="button" accessibilityLabel={t('chat.send')}
            accessibilityState={{ disabled: !body.trim() || sending || !thread, busy: sending }}
            disabled={!body.trim() || sending || !thread} onPress={send}
            style={[styles.send, (!body.trim() || !thread) && styles.pressed]}>
            {sending ? <ActivityIndicator color="#fff" /> : <Send size={20} color="#fff" />}
          </Pressable>
        </View> : null}
      </View>
      <Modal visible={visible && dialog !== null} transparent animationType="fade"
        onRequestClose={() => { if (!actionPending) setDialog(null); }}>
        <View style={styles.modalShade}>
          <View accessibilityViewIsModal style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text accessibilityRole="header" style={[styles.title, styles.grow]}>{t(dialog === 'block' ? 'chat.blockTitle' : 'chat.report')}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={t('chat.cancel')} style={styles.back}
                disabled={actionPending} onPress={() => setDialog(null)}>
                <X size={20} color={colors.primary} />
              </Pressable>
            </View>
            {dialog === 'block'
              ? <Text style={styles.muted}>{t('chat.blockBody')}</Text>
              : <TextInput accessibilityLabel={t('chat.reportReason')} multiline value={reason}
                onChangeText={setReason} maxLength={1000} style={[styles.composerInput, styles.reasonInput]}
                placeholder={t('chat.reportReason')} placeholderTextColor={colors.muted} />}
            {actionNotice ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{t(actionNotice)}</Text> : null}
            <Pressable accessibilityRole="button" style={[
              styles.primary, (actionPending || (dialog === 'report' && reason.trim().length < 3)) && styles.pressed,
            ]}
              disabled={actionPending || (dialog === 'report' && reason.trim().length < 3)}
              onPress={dialog === 'block' ? () => { void setBlock(true); } : sendReport}>
              {actionPending ? <ActivityIndicator color="#fff" /> : null}
              <Text style={styles.primaryLabel}>{t(dialog === 'block' ? 'chat.block' : 'chat.send')}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

function isForeground() {
  if (Platform.OS === 'web' && typeof document !== 'undefined') return document.visibilityState === 'visible';
  return AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
}

function useForeground(visible: boolean) {
  const [foreground, setForeground] = useState(isForeground);
  useEffect(() => {
    const update = () => setForeground(isForeground());
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', update);
      return () => document.removeEventListener('visibilitychange', update);
    }
    const subscription = AppState.addEventListener('change', update);
    return () => subscription.remove();
  }, []);
  return visible && foreground;
}

function useChatRefresh(load: (signal: AbortSignal) => Promise<void>, delay: number, enabled: boolean, revision: number) {
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function tick() {
      if (controller.signal.aborted) return;
      if (isForeground()) await load(controller.signal);
      if (!controller.signal.aborted) timer = setTimeout(tick, delay);
    }
    void tick();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [delay, enabled, load, revision]);
}

function useReadReceipts(path: string, session: Session, thread: Thread | null, active: boolean) {
  const messages = useRef<Message[]>([]);
  const viewport = useRef({ top: 0, height: 0 });
  const boxes = useRef(new Map<string, { top: number; height: number }>());
  const marked = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const request = useRef<AbortController | null>(null);
  const { token, user: { id } } = session;

  const queueRead = useCallback(function queue() {
    if (!active || timer.current !== null || request.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      const { top, height } = viewport.current;
      if (!isForeground() || height <= 0) return;
      const messageIds = messages.current.filter((message) => {
        if (message.senderId === id || message.readAt || marked.current.has(message.id)) return false;
        const box = boxes.current.get(message.id);
        return box && box.height > 0 && box.top < top + height && box.top + box.height > top;
      }).map((message) => message.id);
      if (!messageIds.length) return;

      const controller = new AbortController();
      request.current = controller;
      void api(path + '/read', {
        method: 'POST', token, body: { messageIds }, signal: controller.signal,
      }).then(() => {
        if (controller.signal.aborted) return;
        messageIds.forEach((messageId) => marked.current.add(messageId));
        request.current = null;
        queue();
      }, () => {
        if (request.current === controller) request.current = null;
      });
    }, 120);
  }, [active, id, path, token]);

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    request.current?.abort();
    request.current = null;
  }, [queueRead]);

  useEffect(() => {
    messages.current = thread?.messages ?? [];
    const ids = new Set(messages.current.map((message) => message.id));
    for (const id of boxes.current.keys()) if (!ids.has(id)) boxes.current.delete(id);
    for (const id of marked.current) if (!ids.has(id)) marked.current.delete(id);
    queueRead();
  }, [thread, queueRead]);

  return {
    updateViewportHeight(height: number) {
      viewport.current.height = height;
      queueRead();
    },
    updateViewport(top: number, height: number) {
      viewport.current = { top, height };
      queueRead();
    },
    updateBubble(id: string, top: number, height: number) {
      boxes.current.set(id, { top, height });
      queueRead();
    },
  };
}

function presenceOf(participant: Participant): Presence {
  return participant.effectiveAvailability ?? (participant.online ? participant.availability ?? 'online' : 'offline');
}

function ParticipantStatus({ participant, t }: { participant: Participant; t: T }) {
  const status = presenceOf(participant);
  const label = status === 'online' ? 'chat.live' : status === 'offline' ? 'chat.offline' : 'status.' + status;
  const manual = participant.availability && participant.availability !== status ? availabilityColors[participant.availability] : undefined;
  return (
    <View style={styles.participantStatus}>
      <Text style={[styles.meta, status !== 'offline' && { color: availabilityColors[status].ink }]} numberOfLines={1}>
        {t(label)}
      </Text>
      {manual && (
        <Text style={[styles.manualStatus, { color: manual.ink, backgroundColor: manual.background }]}
          numberOfLines={1}>{t('status.' + participant.availability)}</Text>
      )}
    </View>
  );
}

function Avatar({ name, status }: { name: string; status: Presence }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0]).join('');
  return (
    <View accessible={false} style={styles.avatar}>
      <Text style={styles.avatarText}>{initials}</Text>
      <View style={[styles.presence, { backgroundColor: status === 'offline' ? colors.muted : availabilityColors[status].dot }]} />
    </View>
  );
}

function displayTime(timestamp: string, locale: Locale, t: T) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return '';
  const now = new Date();
  const time = date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  return date.toDateString() === now.toDateString()
    ? t('chat.todayAt', { time })
    : `${date.toLocaleDateString(locale, { day: 'numeric', month: 'short' })} · ${time}`;
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, padding: 18, paddingTop: 26, alignItems: 'center' },
  embeddedPage: { padding: 12 },
  width: { width: '100%', maxWidth: 1160, gap: 14 },
  heading: { color: colors.ink, fontSize: 31, fontWeight: '800', letterSpacing: -0.8 },
  title: { color: colors.ink, fontSize: 16, fontWeight: '800', lineHeight: 22 },
  muted: { color: colors.muted, fontSize: 14, lineHeight: 21 },
  meta: { color: colors.muted, fontSize: 11, lineHeight: 17 },
  participantStatus: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6, rowGap: 2 },
  manualStatus: { borderRadius: 5, paddingHorizontal: 5, fontSize: 11, lineHeight: 17 },
  grow: { flex: 1, minWidth: 0 },
  empty: { backgroundColor: colors.surface, borderColor: colors.line, borderWidth: 1, borderRadius: 18, padding: 25, alignItems: 'center', gap: 11 },
  emptyTitle: { textAlign: 'center' },
  iconBox: { width: 58, height: 58, alignItems: 'center', justifyContent: 'center', borderRadius: 17, backgroundColor: colors.blueTint },
  primary: { paddingHorizontal: 16, paddingVertical: 12, borderRadius: 11, backgroundColor: colors.primary, flexDirection: 'row', gap: 8, alignItems: 'center', marginTop: 4 },
  primaryLabel: { color: '#fff', fontWeight: '800', fontSize: 14 },
  notice: { backgroundColor: '#FFF2DB', color: '#69420B', padding: 10, borderRadius: 9, textAlign: 'center', fontSize: 13 },
  loading: { margin: 18 },
  inbox: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, borderRadius: 17, overflow: 'hidden' },
  conversation: { minHeight: 70, paddingHorizontal: 15, paddingVertical: 11, flexDirection: 'row', alignItems: 'center', gap: 11 },
  divider: { borderBottomWidth: 1, borderBottomColor: colors.line },
  pressed: { opacity: 0.55 },
  avatar: { width: 46, height: 46, borderRadius: 23, backgroundColor: colors.blueTint, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.primary, fontWeight: '800', fontSize: 15 },
  presence: { width: 13, height: 13, borderRadius: 7, borderWidth: 2, borderColor: colors.surface, position: 'absolute', right: 0, bottom: 0 },
  unread: { minWidth: 24, paddingHorizontal: 7, paddingVertical: 4, borderRadius: 14, alignItems: 'center', backgroundColor: colors.primary },
  unreadLabel: { color: '#fff', fontSize: 11, fontWeight: '800' },
  threadPage: { flex: 1, alignItems: 'center', padding: 12 },
  embeddedThread: { padding: 0, alignItems: 'stretch', minHeight: 0 },
  room: { flex: 1, minHeight: 0, gap: 0, borderRadius: 18, backgroundColor: colors.surface, borderColor: colors.line, borderWidth: 1, overflow: 'hidden' },
  embeddedRoom: { maxWidth: undefined, borderRadius: 0, borderWidth: 0 },
  threadHeader: { flexDirection: 'row', alignItems: 'center', padding: 10, gap: 9, borderBottomColor: colors.line, borderBottomWidth: 1 },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: colors.blueTint },
  moderationActions: { padding: 9, flexDirection: 'row', flexWrap: 'wrap', gap: 8, borderBottomWidth: 1, borderBottomColor: colors.line },
  moderationButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 11, backgroundColor: '#FFF1F1', borderRadius: 10 },
  moderationLabel: { fontSize: 13, fontWeight: '700', color: colors.red },
  modalShade: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 18, backgroundColor: 'rgba(12, 28, 54, 0.52)' },
  modalCard: { width: '100%', maxWidth: 440, backgroundColor: colors.surface, borderRadius: 18, gap: 13, padding: 19 },
  modalHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  reasonInput: { flex: 0, minHeight: 105, textAlignVertical: 'top' },
  messages: { flexGrow: 1, padding: 14, gap: 10 },
  waiting: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 7 },
  emptyMessage: { textAlign: 'center', fontSize: 14, color: colors.muted, marginTop: 18 },
  bubble: { maxWidth: '85%', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 15, gap: 4 },
  mine: { alignSelf: 'flex-end', backgroundColor: colors.primary, borderBottomRightRadius: 4 },
  theirs: { alignSelf: 'flex-start', backgroundColor: colors.blueTint, borderBottomLeftRadius: 4 },
  mineBody: { color: '#fff', fontSize: 15, lineHeight: 21 },
  mineTime: { color: '#E8EEFF', fontSize: 11, lineHeight: 17, textAlign: 'right' },
  messageMeta: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  messageMetaMine: { justifyContent: 'flex-end' },
  receipt: { minWidth: 15, alignItems: 'center' },
  messageBody: { color: colors.ink, fontSize: 15, lineHeight: 21 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 10, borderTopWidth: 1, borderTopColor: colors.line },
  composerInput: { flex: 1, minHeight: 45, maxHeight: 110, paddingHorizontal: 12, paddingVertical: 11, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.canvas, borderRadius: 10, color: colors.ink, fontSize: 16 },
  send: { width: 46, height: 46, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary, borderRadius: 11 },
});
