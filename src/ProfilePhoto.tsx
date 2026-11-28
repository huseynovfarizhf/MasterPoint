import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { ImagePlus, Trash2 } from 'lucide-react-native';
import { api, ApiError, imageUri, type Session } from './api';
import { colors, type T } from './theme';

const fileLimit = 3 * 1024 * 1024;
const pixelLimit = 20_000_000;
type AvatarUpdate = { avatar: string | null };
type Operation = 'choose' | 'upload' | 'remove';

type PhotoProps = { session: Session; t: T; onAvatarChange: (avatar: string | null) => void };

export function ProfilePhoto(props: PhotoProps) {
  const { user } = props.session;
  if (user.status !== 'approved' || (user.role !== 'customer' && user.role !== 'professional')) return null;
  return <AvatarEditor key={props.session.token} {...props} />;
}

function AvatarEditor({ session, t, onAvatarChange }: PhotoProps) {
  const [avatar, setAvatar] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const selection = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);

  useEffect(() => {
    const request = new AbortController();
    setLoading(true);
    setLoadError(false);
    void api<AvatarUpdate>('/me/avatar', { token: session.token, signal: request.signal }).then(({ avatar }) => {
      if (!request.signal.aborted) setAvatar(avatar);
    }).catch(() => {
      if (!request.signal.aborted) setLoadError(true);
    }).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });
    return () => {
      request.abort();
      selection.current?.abort();
      selection.current = null;
      mutation.current?.abort();
      mutation.current = null;
    };
  }, [attempt, session.token]);

  useEffect(() => { onAvatarChange(avatar); }, [avatar, onAvatarChange]);

  async function choosePhoto() {
    if (selection.current || mutation.current) return;
    const request = new AbortController();
    selection.current = request;
    setOperation('choose');
    setError('');
    setNotice('');
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        allowsMultipleSelection: false,
        quality: 0.78,
        base64: true,
        exif: false,
      });
      const asset = result.assets?.[0];
      if (!asset) return;
      if (Platform.OS === 'web' && asset.uri.startsWith('blob:')) URL.revokeObjectURL(asset.uri);
      if (request.signal.aborted) return;
      const { base64, width, height } = asset;
      const format = base64?.startsWith('/9j/') ? 'jpeg' : base64?.startsWith('iVBOR') ? 'png'
        : base64?.startsWith('UklGR') ? 'webp' : null;
      if (!base64 || !format) {
        setError('avatar.invalid');
        return;
      }
      const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
      if (Math.floor(base64.length * 0.75) - padding > fileLimit || width * height > pixelLimit) {
        setError('avatar.tooLarge');
        return;
      }
      setConfirmRemoval(false);
      setDraft(`data:image/${format};base64,${base64}`);
    } catch {
      if (!request.signal.aborted) setError('avatar.pickFailed');
    } finally {
      if (selection.current === request) {
        selection.current = null;
        setOperation(null);
      }
    }
  }

  async function savePhoto(remove: boolean) {
    if (mutation.current || selection.current || (!remove && !draft)) return;
    const request = new AbortController();
    mutation.current = request;
    setOperation(remove ? 'remove' : 'upload');
    setError('');
    setNotice('');
    try {
      const { avatar: next } = await api<AvatarUpdate>('/me/avatar', {
        method: remove ? 'DELETE' : 'PUT',
        body: remove ? undefined : { image: draft },
        token: session.token,
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      if ((remove && next !== null) || (!remove && (typeof next !== 'string' || !next))) throw new Error('Photo update not confirmed');
      setAvatar(next);
      setDraft(null);
      setLoadError(false);
      setConfirmRemoval(false);
      setNotice(remove ? 'avatar.removed' : 'avatar.saved');
    } catch (failure) {
      if (!request.signal.aborted) setError(photoError(failure, remove));
    } finally {
      if (mutation.current === request) {
        mutation.current = null;
        setOperation(null);
      }
    }
  }

  const source = draft ?? avatar;
  const pending = loading || operation !== null;
  const cancel = () => {
    setConfirmRemoval(false);
    setDraft(null);
    setError('');
  };
  return (
    <View style={styles.card}>
      <View style={styles.identity}>
        {source ? (
          <Image source={{ uri: imageUri(source) }} style={styles.avatar}
            accessibilityLabel={draft ? t('avatar.preview') : t('avatar.title')} accessible />
        ) : (
          <View style={[styles.avatar, styles.initials]} accessible={false}>
            <Text style={styles.initialsText}>
              {Array.from(session.user.firstName)[0]}{Array.from(session.user.lastName)[0]}
            </Text>
          </View>
        )}
        <View style={styles.copy}>
          <Text accessibilityRole="header" style={styles.title}>{t('avatar.title')}</Text>
          <Text style={styles.description}>{t(draft ? 'avatar.preview' : 'avatar.requirements')}</Text>
        </View>
      </View>

      {loading && <ActivityIndicator accessibilityLabel={t('loading')} color={colors.primary} />}
      {loadError && (
        <View style={styles.loadIssue}>
          <Text accessibilityRole="alert" style={styles.error}>{t('avatar.loadFailed')}</Text>
          <PhotoButton label={t('retry')} onPress={() => setAttempt((current) => current + 1)} disabled={pending} />
        </View>
      )}
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{t(error)}</Text>}
      {!!notice && <Text accessibilityLiveRegion="polite" style={styles.success}>{t(notice)}</Text>}
      {confirmRemoval && <Text style={styles.description}>{t('avatar.removePrompt')}</Text>}
      {!loading && (
        <View style={styles.actions}>
          {confirmRemoval || draft ? (
            <>
              <PhotoButton label={t('cancel')} onPress={cancel} disabled={pending} />
              <PhotoButton label={t(confirmRemoval ? 'avatar.remove' : 'avatar.save')} onPress={() => void savePhoto(confirmRemoval)}
                disabled={pending} busy={operation === 'upload' || operation === 'remove'}
                tone={confirmRemoval ? 'warning' : 'primary'} />
            </>
          ) : (
            <>
              <PhotoButton label={t(avatar ? 'avatar.change' : 'avatar.choose')} onPress={() => void choosePhoto()}
                disabled={pending} busy={operation === 'choose'} Icon={ImagePlus} />
              {!!avatar && <PhotoButton label={t('avatar.remove')} disabled={pending} Icon={Trash2}
                onPress={() => { setConfirmRemoval(true); setNotice(''); setError(''); }} />}
            </>
          )}
        </View>
      )}
    </View>
  );
}

function photoError(error: unknown, remove: boolean) {
  if (error instanceof ApiError) {
    if (error.code === 'community_rules_required') return 'error.communityRulesRequired';
    if (error.code === 'invalid_image') return 'avatar.invalid';
    if (error.status === 413) return 'avatar.tooLarge';
    if (error.status === 429) return 'avatar.rateLimited';
  }
  return remove ? 'avatar.removeFailed' : 'avatar.saveFailed';
}

function PhotoButton({ label, onPress, disabled, busy, tone = 'quiet', Icon }: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  tone?: 'quiet' | 'primary' | 'warning';
  Icon?: typeof ImagePlus;
}) {
  const color = tone === 'quiet' ? colors.primary : '#fff';
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled, busy }} disabled={disabled}
      onPress={onPress} style={({ pressed }) => [styles.button, styles[tone], (pressed || disabled) && styles.inactive]}>
      {busy ? <ActivityIndicator color={color} /> : Icon ? <Icon size={17} color={color} /> : null}
      <Text style={[styles.buttonLabel, { color }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 18, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, padding: 15, gap: 12 },
  identity: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatar: { width: 67, height: 67, borderRadius: 34, backgroundColor: colors.blueTint, resizeMode: 'cover' },
  initials: { alignItems: 'center', justifyContent: 'center' },
  initialsText: { fontSize: 21, fontWeight: '800', color: colors.primary },
  copy: { flex: 1, gap: 4 },
  title: { fontSize: 16, fontWeight: '800', color: colors.ink },
  description: { color: colors.muted, lineHeight: 18, fontSize: 13 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  loadIssue: { gap: 7, alignItems: 'flex-start' },
  button: { flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 11, paddingVertical: 7,
    gap: 7, borderRadius: 10, borderWidth: 1, borderColor: 'transparent', maxWidth: '100%' },
  buttonLabel: { fontSize: 13, fontWeight: '800', flexShrink: 1 },
  quiet: { borderColor: colors.line, backgroundColor: colors.surface },
  primary: { backgroundColor: colors.primary },
  warning: { backgroundColor: colors.red },
  inactive: { opacity: 0.62 },
  error: { color: colors.red, fontSize: 13, lineHeight: 18 },
  success: { color: colors.green, fontSize: 13, lineHeight: 18 },
});
