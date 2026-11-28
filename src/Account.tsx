import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator, Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text,
  TextInput, View, type TextInputProps,
} from 'react-native';
import {
  ArrowLeft, ArrowRight, BriefcaseBusiness, Check, ChevronDown, CircleUserRound,
  Clock3, ImagePlus, LogOut, Mail, Plus, Shield, Smartphone, Trash2, Wifi, X,
} from 'lucide-react-native';
import * as ImagePicker from 'expo-image-picker';
import { ApiError, api, imageUri, type Catalog, type Project, type Session, type User } from './api';
import type { Locale } from './i18n';
import { useLiveRevision } from './live';
import { PhoneInput, phoneCountryName } from './PhoneInput';
import { ProfilePhoto } from './ProfilePhoto';
import { saveLatestAvailability } from './availabilityAutosave';
import { parseSelectedPhone, readPhone } from './phone';
import { colors, type T } from './theme';

export { ChatScreen } from './AccountChat';

type Role = 'customer' | 'professional';
type Method = 'email' | 'phone';
type Availability = 'online' | 'away' | 'busy' | 'offline';
type Visibility = 'online' | 'away' | 'offline';
type SavedVisibility = Pick<User, 'visibility' | 'effectiveAvailability' | 'online' | 'activityAt' | 'idleExpiresAt'>;
type AuthMode = 'login' | 'register' | 'verify' | 'recover' | 'reset';

type EditorProfile = {
  cityId: string;
  localityId: string;
  categoryId: string;
  bio: string;
  price: number | null;
  phone?: string | null;
  whatsapp?: string | null;
  experience?: number | null;
  availability: Availability;
  online?: boolean;
  effectiveAvailability?: Availability;
};

type Package = { id: string; extraSlots: number; price?: number | null; active?: boolean };
type PaymentRequest = { id: string; packageId: string; status: string; reference: string; reviewNote?: string | null };
type Dashboard = {
  profile: EditorProfile | null;
  projects: Project[];
  usedSlots: number;
  maxSlots: number;
  packages: Package[];
  paymentRequests: PaymentRequest[];
  activePackageId: string;
};

type VerificationChallenge = { verificationRequired: true; demoCode?: string };

type AccountScreenProps = {
  session: Session | null;
  onSession: (session: Session | null) => void;
  onVisibilitySaved?: (token: string, changed: SavedVisibility) => void;
  catalog: Catalog;
  t: T;
  locale: Locale;
  initialMode?: 'login' | 'register';
  initialRole?: Role;
  manualUpgradesEnabled?: boolean;
};

const emptyProfile: EditorProfile = {
  cityId: '', localityId: '', categoryId: '', bio: '', price: null, availability: 'online',
};
const availabilityOptions = ['online', 'offline', 'away', 'busy'] as const;
const visibilityOptions = ['online', 'offline', 'away'] as const;
const nameOf = (user: User) => `${user.firstName} ${user.lastName}`.trim();

export function AccountScreen({
  session, onSession, onVisibilitySaved, catalog, t, locale, initialMode, initialRole, manualUpgradesEnabled,
}: AccountScreenProps) {
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
      {session ? (
        <SignedInAccount
          key={session.user.id} session={session} onSession={onSession} onVisibilitySaved={onVisibilitySaved}
          catalog={catalog} t={t} locale={locale}
          manualUpgradesEnabled={manualUpgradesEnabled}
        />
      ) : (
        <AuthForm t={t} locale={locale} onSession={onSession} initialMode={initialMode} initialRole={initialRole} />
      )}
    </ScrollView>
  );
}

function AuthForm({ t, locale, onSession, initialMode, initialRole }: Pick<AccountScreenProps,
  't' | 'locale' | 'onSession' | 'initialMode' | 'initialRole'>) {
  const [mode, setMode] = useState<AuthMode>(initialMode ?? 'login');
  const [method, setMethod] = useState<Method>('email');
  const [role, setRole] = useState<Role>(initialRole ?? 'customer');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState(() => readPhone());
  const [challengeIdentifier, setChallengeIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [demoCode, setDemoCode] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [resent, setResent] = useState(false);
  const [passwordReset, setPasswordReset] = useState(false);

  useEffect(() => {
    setMode(initialMode ?? 'login');
    setNotice('');
  }, [initialMode]);

  useEffect(() => {
    setRole(initialRole ?? 'customer');
  }, [initialRole]);

  function changeMode(next: AuthMode) {
    setMode(next);
    setNotice('');
    setPasswordReset(false);
  }

  function openVerification(challenge: VerificationChallenge, contact: string) {
    setChallengeIdentifier(contact);
    setDemoCode(challenge.demoCode);
    setCode('');
    setMode('verify');
  }

  async function resendCode() {
    if (busy) return;
    setBusy(true);
    setNotice('');
    setResent(false);
    try {
      const challenge = await api<VerificationChallenge>('/auth/resend', {
        method: 'POST', body: { identifier: challengeIdentifier, password },
      });
      openVerification(challenge, challengeIdentifier);
      setResent(true);
    } catch (error) {
      setNotice(accountError(error));
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (busy) return;
    setNotice('');
    setResent(false);
    const requiresCode = mode === 'verify' || mode === 'reset';
    const contact = requiresCode ? challengeIdentifier : method === 'email'
      ? email.trim()
      : parseSelectedPhone(phone, mode === 'register')?.number;
    if (!requiresCode && method === 'phone' && phone.national.trim() && !contact) {
      setNotice('phone.invalidNumber');
      return;
    }
    const requiresPassword = mode !== 'verify' && mode !== 'recover';
    const missingRequiredInfo = !contact || (requiresCode && !/^\d{6}$/.test(code)) || (requiresPassword && !password);
    if (missingRequiredInfo || (mode === 'register' && (!firstName.trim() || !lastName.trim()))) {
      setNotice('account.required');
      return;
    }
    if ((mode === 'register' || mode === 'reset') && password.length < 8) {
      setNotice('account.passwordHint');
      return;
    }
    setBusy(true);
    try {
      if (mode === 'recover') {
        const recovery = await api<{ demoCode?: string }>('/auth/recover', {
          method: 'POST', body: { identifier: contact },
        });
        setChallengeIdentifier(contact);
        setDemoCode(recovery.demoCode);
        setCode('');
        setPassword('');
        setMode('reset');
      } else if (mode === 'reset') {
        await api('/auth/reset', { method: 'POST', body: { identifier: contact, code, password } });
        setPassword('');
        setCode('');
        setDemoCode(undefined);
        setMode('login');
        setPasswordReset(true);
      } else if (mode === 'register') {
        const challenge = await api<VerificationChallenge>('/auth/register', {
          method: 'POST',
          body: { firstName: firstName.trim(), lastName: lastName.trim(), role, method, identifier: contact, password },
        });
        openVerification(challenge, contact);
      } else {
        const next = await api<Session | VerificationChallenge>(mode === 'verify' ? '/auth/verify' : '/auth/login', {
          method: 'POST',
          body: mode === 'verify' ? { identifier: contact, code } : { identifier: contact, password },
        });
        if ('verificationRequired' in next) openVerification(next, contact);
        else onSession(next);
      }
    } catch (error) {
      setNotice(accountError(error, requiresCode ? 'account.badCode' : 'account.accountErrors'));
    } finally {
      setBusy(false);
    }
  }

  const authTitle = t(mode === 'verify' ? 'account.verify' : mode === 'recover' ? 'account.recover' :
    mode === 'reset' ? 'account.reset' : 'account.welcome');
  const authDescription = mode === 'verify' ? t('account.verifyIntro', { identifier: challengeIdentifier }) :
    t(mode === 'recover' ? 'account.recoverIntro' : mode === 'reset' ? 'account.resetIntro' : 'account.intro');
  const contactField = method === 'phone' ? (
    <PhoneInput label={t('account.phone')} value={phone} onChange={(value) => {
      setPhone(value);
      setNotice('');
    }} t={t} locale={locale} disabled={busy} />
  ) : (
    <Field label={t('account.email')} placeholder={t('account.emailHint')} value={email}
      onChangeText={(value) => { setEmail(value); setNotice(''); }} autoCapitalize="none" autoCorrect={false}
      keyboardType="email-address" maxLength={254} autoComplete="email" editable={!busy} />
  );
  const noticeText = notice ? t(notice, { country: phoneCountryName(phone.country, locale) }) : '';
  const contactMethod = (
    <Segments values={['email', 'phone']} selected={method}
      labels={[t('account.email'), t('account.phone')]} icons={[Mail, Smartphone]} onChange={(next) => {
        setMethod(next);
        setNotice('');
      }} />
  );

  return (
    <View style={styles.authWidth}>
      <View style={styles.authHero}>
        <View style={styles.heroIcon}><CircleUserRound size={30} color="#fff" /></View>
        <Text accessibilityRole="header" style={styles.heroTitle}>{authTitle}</Text>
        <Text style={styles.heroDescription}>{authDescription}</Text>
      </View>
      <View style={[styles.card, styles.authCard]}>
        {mode === 'verify' || mode === 'reset' ? (
          <>
            {demoCode ? <Notice text={t('account.demoCode', { code: demoCode })} kind="info" /> : null}
            {resent ? <Notice text={t('account.codeResent')} kind="success" /> : null}
            <Field label={t('account.code')} value={code} onChangeText={setCode} maxLength={6}
              keyboardType="number-pad" autoComplete="one-time-code"
              onSubmitEditing={mode === 'verify' ? submit : undefined} />
            {mode === 'reset' ? <Field label={t('account.newPassword')} value={password}
              onChangeText={setPassword} secureTextEntry autoComplete="new-password"
              placeholder={t('account.passwordHint')} maxLength={128} onSubmitEditing={submit} /> : null}
            <Notice text={noticeText} />
            <Action label={authTitle} onPress={submit} busy={busy} icon={<Check color="#fff" size={18} />} />
            <View style={styles.actions}>
              {mode === 'verify' ? <Action label={t('account.resend')} onPress={resendCode}
                variant="secondary" disabled={busy} /> : null}
              <Action label={t('account.back')} onPress={() => changeMode(mode === 'reset' ? 'recover' : 'login')}
                variant="secondary" disabled={busy} />
            </View>
          </>
        ) : mode === 'recover' ? (
          <>
            {contactMethod}
            {contactField}
            <Notice text={noticeText} />
            <Action label={t('account.requestReset')} onPress={submit} busy={busy} />
            <Action label={t('account.back')} onPress={() => changeMode('login')} variant="secondary" disabled={busy} />
          </>
        ) : (
          <>
            <Segments values={['login', 'register']} selected={mode}
              labels={[t('account.signIn'), t('account.register')]} onChange={changeMode} />
            {contactMethod}
            {mode === 'register' ? (
              <>
                <View style={styles.fieldRow}>
                  <Field label={t('account.firstName')} value={firstName} autoComplete="given-name"
                    onChangeText={setFirstName} maxLength={60} />
                  <Field label={t('account.lastName')} value={lastName} autoComplete="family-name"
                    onChangeText={setLastName} maxLength={60} />
                </View>
                <View style={styles.field}>
                  <Text style={styles.label}>{t('account.role')}</Text>
                  <Segments values={['customer', 'professional']} selected={role}
                    labels={[t('account.customer'), t('account.professional')]}
                    icons={[CircleUserRound, BriefcaseBusiness]} onChange={setRole} />
                </View>
              </>
            ) : null}
            {contactField}
            <Field label={t('account.password')} value={password} onChangeText={setPassword}
              secureTextEntry autoCapitalize="none" maxLength={128} onSubmitEditing={submit}
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              placeholder={mode === 'register' ? t('account.passwordHint') : undefined} />
            <Notice text={noticeText} />
            {passwordReset ? <Notice text={t('account.passwordReset')} kind="success" /> : null}
            <Action
              label={t(mode === 'login' ? 'account.signIn' : 'account.register')}
              onPress={submit} busy={busy} icon={<ArrowRight color="#fff" size={18} />}
            />
            {mode === 'login' ? <Action label={t('account.forgot')} onPress={() => changeMode('recover')}
              variant="secondary" disabled={busy} /> : null}
          </>
        )}
      </View>
    </View>
  );
}

function SignedInAccount({ session, onSession, onVisibilitySaved, catalog, t, locale, manualUpgradesEnabled }: Omit<AccountScreenProps,
  'initialMode' | 'initialRole' | 'session'> & { session: Session }) {
  const { user, token } = session;
  const [avatar, setAvatar] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const status = user.status;
  const approved = status === 'approved';

  async function refresh() {
    setBusy(true);
    setNotice('');
    try {
      onSession({ token, user: await api<User>('/me', { token }) });
    } catch (error) {
      setNotice(accountError(error));
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    try {
      await api('/auth/logout', { method: 'POST', token });
    } finally {
      onSession(null);
      setBusy(false);
    }
  }

  async function deleteAccount() {
    if (!password || busy) return;
    setBusy(true);
    setNotice('');
    try {
      await api('/me', { method: 'DELETE', body: { password }, token });
      onSession(null);
    } catch (error) {
      setNotice(accountError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.width}>
      <View style={styles.blurb}>
        <Text accessibilityRole="header" style={styles.heading}>{t('account.title')}</Text>
      </View>
      <View style={[styles.card, styles.member]}>
        {approved && avatar ? (
          <Image source={{ uri: imageUri(avatar) }} style={styles.avatar} />
        ) : (
          <View style={styles.avatar}><Text style={styles.avatarText}>{user.firstName[0]}{user.lastName[0]}</Text></View>
        )}
        <View style={styles.grow}>
          <Text style={styles.sectionTitle}>{nameOf(user)}</Text>
          <Text style={styles.muted}>
            {t(user.role === 'professional' ? 'account.memberProfessional' :
              user.role === 'admin' ? 'account.memberAdmin' : 'account.memberCustomer')}
          </Text>
        </View>
        {approved ? <View style={styles.approvalBadge}>
          <Check size={15} color={colors.green} />
          <Text style={styles.approvalText}>{t('account.approved')}</Text>
        </View> : null}
      </View>
      {!approved ? (
        <View style={[styles.card, styles.stack]}>
          <View style={styles.cardIcon}>
            {status === 'pending' ? <Clock3 color={colors.primary} size={24} /> : <Shield color={colors.primary} size={24} />}
          </View>
          <Text style={styles.sectionTitle}>{t(`account.${status}Title`)}</Text>
          <Text style={styles.muted}>{t(`account.${status}Body`)}</Text>
          <Notice text={!deleting && notice ? t(notice) : ''} />
          <Action label={t('account.tryAgain')} onPress={refresh} busy={busy} variant="secondary" />
        </View>
      ) : null}
      {approved && (user.role === 'customer' || user.role === 'professional') && (
        <ProfilePhoto key={token} session={session} t={t} onAvatarChange={setAvatar} />
      )}
      {approved && user.role === 'professional'
        ? <ProfessionalTools token={token} catalog={catalog} t={t} locale={locale}
          manualUpgrades={!!manualUpgradesEnabled && (Platform.OS === 'web' || __DEV__)} />
        : null}
      {approved && user.role === 'customer' ? <CustomerVisibility session={session} onSaved={onVisibilitySaved} t={t} /> : null}
      <View style={[styles.card, styles.stack]}>
        <Text style={styles.sectionTitle}>{t('account.accountDetails')}</Text>
        {user.identifier ? <Text selectable style={styles.muted}>{user.identifier}</Text> : null}
        <View style={styles.actions}>
          <Action label={t('account.signOut')} icon={<LogOut size={17} color={colors.primary} />}
            onPress={() => { void signOut().catch(() => {}); }} variant="secondary" disabled={busy} />
          <Action label={t('account.delete')} onPress={() => {
            setDeleting(true); setPassword(''); setNotice('');
          }} icon={<Trash2 size={17} color={colors.red} />} variant="danger" disabled={busy} />
        </View>
      </View>
      <Dialog title={t('account.delete')} cancelLabel={t('account.cancel')}
        visible={deleting} onClose={() => { if (!busy) setDeleting(false); }}>
        <Text style={styles.muted}>{t('account.deleteBody')}</Text>
        <Field label={t('account.confirmPassword')} placeholder={t('account.passwordDelete')}
          value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" maxLength={128} />
        <Notice text={deleting && notice ? t(notice) : ''} />
        <Action label={t('account.deleteConfirm')} onPress={deleteAccount} busy={busy}
          disabled={!password} variant="danger" />
      </Dialog>
    </View>
  );
}

function LiveConnection({ online, t }: { online?: boolean; t: T }) {
  if (online === undefined) return null;
  const color = online ? colors.green : colors.muted;
  return (
    <View style={styles.connection}>
      <Wifi size={16} color={color} />
      <Text style={[styles.connectionText, { color }]}>
        {t('account.connection')} · {t(online ? 'account.connected' : 'account.disconnected')}
      </Text>
    </View>
  );
}

type SaveStatus<Value> =
  | { phase: 'saving' | 'saved'; value: Value }
  | { phase: 'failed'; value: Value; error: string };

function useAvailabilityAutosave<Value extends string, Result>({
  storageKey, current, write, onSaved,
}: { storageKey: string; current: Value; write: (value: Value) => Promise<Result>; onSaved: (result: Result) => void }) {
  const [status, setStatus] = useState<SaveStatus<Value>>();
  const latest = useRef(0);
  useEffect(() => () => { latest.current += 1; }, [storageKey]);
  const selection = status && status.phase !== 'saved' ? status.value : current;

  function select(value: Value) {
    if (value === selection && status?.phase !== 'failed') return;
    const request = ++latest.current;
    setStatus({ phase: 'saving', value });
    void saveLatestAvailability(storageKey, () => write(value)).then((result) => {
      if (request !== latest.current) return;
      if (result !== undefined) onSaved(result);
      setStatus(result === undefined ? undefined : { phase: 'saved', value });
    }).catch((error: unknown) => {
      if (request === latest.current) setStatus({ phase: 'failed', value, error: accountError(error) });
    });
  }

  return { selection, status, select };
}

function AvailabilityFeedback<Value extends string>({ status, onRetry, t }: {
  status?: SaveStatus<Value>; onRetry: (value: Value) => void; t: T;
}) {
  if (!status) return null;
  if (status.phase === 'failed') {
    return (
      <>
        <Notice text={t(status.error)} />
        <View style={styles.actions}>
          <Action label={t('account.retry')} variant="secondary" onPress={() => onRetry(status.value)} />
        </View>
      </>
    );
  }
  return <Notice text={t(status.phase === 'saving' ? 'account.saving' : 'account.availabilitySaved')}
    kind={status.phase === 'saving' ? 'info' : 'success'} />;
}

function CustomerVisibility({ session, onSaved, t }: {
  session: Session; onSaved?: (token: string, result: SavedVisibility) => void; t: T;
}) {
  const { selection, status, select } = useAvailabilityAutosave<Visibility, SavedVisibility>({
    storageKey: 'customer:' + session.token,
    current: session.user.visibility ?? 'online',
    write: (visibility) => api('/me/presence', {
      method: 'PATCH', body: { visibility }, token: session.token,
    }),
    onSaved: (result) => onSaved?.(session.token, result),
  });

  return (
    <View style={[styles.card, styles.stack]}>
      <View style={[styles.item, styles.statusHeader]}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>{t('account.onlineStatus')}</Text>
        <View style={styles.statusDetails}>
          {session.user.effectiveAvailability === 'away' && <Text style={styles.awayStatus}>{t('status.away')}</Text>}
          <LiveConnection online={session.user.online} t={t} />
        </View>
      </View>
      <Text style={styles.muted}>{t('account.onlineStatusIntro')}</Text>
      <Segments values={visibilityOptions} selected={selection}
        labels={[t('account.showOnline'), t('account.showOffline'), t('status.away')]}
        dots={[colors.green, colors.muted, colors.amber]} onChange={select} />
      <AvailabilityFeedback status={status} onRetry={select} t={t} />
    </View>
  );
}

function ProfessionalTools({ token, catalog, t, locale, manualUpgrades }: {
  token: string; catalog: Catalog; t: T; locale: Locale; manualUpgrades: boolean;
}) {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [tab, setTab] = useState<'profile' | 'portfolio' | 'packages'>('profile');
  const [loadError, setLoadError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const revision = useLiveRevision();
  const writeVersion = useRef(0);
  const loaded = dashboard !== null;

  useEffect(() => {
    const controller = new AbortController();
    api<Dashboard>('/me/professional', { token, signal: controller.signal }).then((data) => {
      setDashboard(data);
      setLoadError(false);
    }).catch(() => {
      if (!controller.signal.aborted) setLoadError(true);
    });
    return () => controller.abort();
  }, [token, refresh]);

  useEffect(() => {
    if (!loaded) return;
    const controller = new AbortController();
    const version = writeVersion.current;
    void api<Dashboard>('/me/professional', { token, signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted && version === writeVersion.current) setDashboard(data);
    }).catch(() => {});
    return () => controller.abort();
  }, [loaded, revision, token]);

  function applyDashboard(value: Dashboard) {
    writeVersion.current += 1;
    setDashboard(value);
  }

  async function reload() {
    applyDashboard(await api<Dashboard>('/me/professional', { token }));
  }

  if (loadError) return <View style={styles.card}>
    <Notice text={t('account.error')} />
    <Action label={t('account.retry')} onPress={() => { setLoadError(false); setRefresh(refresh + 1); }} />
  </View>;
  if (!dashboard) return <View style={styles.loading}>
    <ActivityIndicator color={colors.primary} />
    <Text style={styles.muted}>{t('account.loading')}</Text>
  </View>;

  return (
    <View style={styles.stack}>
      <Segments values={['profile', 'portfolio', 'packages']} selected={tab}
        labels={[t('account.personalProfile'), t('account.myWork'), t('account.packages')]} onChange={setTab} />
      {tab === 'profile' ? (
        <>
          {dashboard.profile && <ProfessionalAvailability profile={dashboard.profile}
            token={token} t={t} onSaved={applyDashboard} />}
          <ProfileEditor profile={dashboard.profile} catalog={catalog} token={token}
            t={t} locale={locale} onSaved={applyDashboard} />
        </>
      ) : null}
      {tab === 'portfolio' ? (
        <Portfolio dashboard={dashboard} token={token} t={t} onUpgrade={() => setTab('packages')} reload={reload} />
      ) : null}
      {tab === 'packages' ? (
        <Packages dashboard={dashboard} token={token} t={t} locale={locale} reload={reload} manualUpgrades={manualUpgrades} />
      ) : null}
    </View>
  );
}

function ProfessionalAvailability({ profile, token, t, onSaved }: {
  profile: EditorProfile; token: string; t: T; onSaved: (dashboard: Dashboard) => void;
}) {
  const { selection, status, select } = useAvailabilityAutosave<Availability, Dashboard>({
    storageKey: 'professional:' + token,
    current: profile.availability,
    write: (availability) => api('/me/professional/availability', {
      method: 'PATCH', token, body: { availability },
    }),
    onSaved,
  });

  return (
    <View style={[styles.card, styles.stack]}>
      <View style={[styles.item, styles.statusHeader]}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>{t('account.availability')}</Text>
        <View style={styles.statusDetails}>
          {profile.effectiveAvailability === 'away' && <Text style={styles.awayStatus}>{t('status.away')}</Text>}
          <LiveConnection online={profile.online} t={t} />
        </View>
      </View>
      <Text style={styles.muted}>{t('account.availabilityIntro')}</Text>
      <Segments values={availabilityOptions} selected={selection}
        labels={[t('account.showOnline'), t('status.offline'), t('status.away'), t('account.busy')]}
        dots={[colors.green, colors.muted, colors.amber, colors.red]} onChange={select} />
      <AvailabilityFeedback status={status} onRetry={select} t={t} />
    </View>
  );
}

function ProfileEditor({ profile, catalog, token, t, locale, onSaved }: {
  profile: EditorProfile | null; catalog: Catalog; token: string; t: T; locale: Locale;
  onSaved: (dashboard: Dashboard) => void;
}) {
  const [form, setForm] = useState<EditorProfile>(profile ?? emptyProfile);
  const [publicPhone, setPublicPhone] = useState(() => readPhone(profile?.phone));
  const [whatsapp, setWhatsapp] = useState(() => readPhone(profile?.whatsapp));
  const [invalidContact, setInvalidContact] = useState<'phone' | 'whatsapp' | null>(null);
  const [price, setPrice] = useState(profile?.price?.toString() ?? '');
  const [experience, setExperience] = useState(profile?.experience?.toString() ?? '');
  const [negotiable, setNegotiable] = useState(profile?.price == null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const localities = catalog.cities.find(({ id }) => id === form.cityId)?.localities ?? [];
  function update(patch: Partial<EditorProfile>) {
    setForm((previous) => ({ ...previous, ...patch }));
    setNotice('');
  }

  async function submit() {
    if (!form.cityId || (localities.length > 0 && !form.localityId)) {
      setNotice('account.invalidLocation');
      return;
    }
    if (!form.categoryId || !form.bio.trim()) {
      setNotice('account.required');
      return;
    }
    const amount = Number(price.replace(',', '.'));
    if (!negotiable && (!price.trim() || !Number.isFinite(amount) || amount < 0)) {
      setNotice('account.invalidPrice');
      return;
    }
    if (experience.trim() && (!/^\d+$/.test(experience) || Number(experience) > 100)) {
      setNotice('account.invalidExperience');
      return;
    }
    const canonicalPhone = parseSelectedPhone(publicPhone)?.number;
    const canonicalWhatsapp = parseSelectedPhone(whatsapp)?.number;
    if (publicPhone.national.trim() && !canonicalPhone) {
      setInvalidContact('phone');
      setNotice('phone.invalidNumber');
      return;
    }
    if (whatsapp.national.trim() && !canonicalWhatsapp) {
      setInvalidContact('whatsapp');
      setNotice('phone.invalidNumber');
      return;
    }
    setBusy(true);
    setNotice('');
    try {
      const saved = await api<Dashboard>('/me/professional', {
        method: 'PUT', token,
        body: {
          cityId: form.cityId, localityId: form.localityId, categoryId: form.categoryId,
          bio: form.bio.trim(), price: negotiable ? null : amount,
          phone: canonicalPhone ?? null, whatsapp: canonicalWhatsapp ?? null,
          experience: experience.trim() ? Number(experience) : null,
        },
      });
      onSaved(saved);
      setNotice('account.saved');
    } catch (error) {
      setNotice(accountError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[styles.card, styles.stack]}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>{t('account.editProfile')}</Text>
      <Text style={styles.muted}>{t('account.profileIntro')}</Text>
      <View style={styles.fieldRow}>
        <Select label={t('account.city')} options={catalog.cities} value={form.cityId}
          onChange={(cityId) => update({ cityId, localityId: '' })} t={t} />
        {localities.length ? <Select label={t('account.locality')} options={localities} value={form.localityId}
          onChange={(localityId) => update({ localityId })} t={t} /> : null}
      </View>
      <Select label={t('account.category')} value={form.categoryId}
        options={catalog.categories.map(({ id, name }) => {
          const label = t(`category.${id}`);
          return { id, name: label === `category.${id}` ? name : label };
        })}
        onChange={(categoryId) => update({ categoryId })} t={t} />
      <Field label={t('account.bio')} value={form.bio} onChangeText={(bio) => update({ bio })} multiline maxLength={2500} />
      <View style={styles.field}>
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: negotiable }}
          style={styles.checkRow} onPress={() => setNegotiable(!negotiable)}>
          <View style={[styles.checkBox, negotiable && styles.checkActive]}>
            {negotiable ? <Check size={15} color="#fff" /> : null}
          </View>
          <Text style={styles.label}>{t('account.negotiable')}</Text>
        </Pressable>
        {!negotiable ? <Field label={t('account.price')} value={price} onChangeText={setPrice}
          keyboardType="decimal-pad" maxLength={14} /> : null}
      </View>
      <View style={styles.fieldRow}>
        <PhoneInput label={t('account.publicPhone')} value={publicPhone} t={t} locale={locale}
          onChange={(value) => { setPublicPhone(value); setNotice(''); }} disabled={busy} />
        <PhoneInput label={t('account.whatsapp')} value={whatsapp} t={t} locale={locale}
          onChange={(value) => { setWhatsapp(value); setNotice(''); }} disabled={busy} />
      </View>
      <Text style={styles.muted}>{t('account.phoneContactIntro')}</Text>
      <Field label={t('account.experience')} value={experience} onChangeText={setExperience}
        keyboardType="number-pad" maxLength={3} />
      <Notice text={notice ? t(notice, {
        country: phoneCountryName(invalidContact === 'whatsapp' ? whatsapp.country : publicPhone.country, locale),
      }) : ''} kind={notice === 'account.saved' ? 'success' : 'error'} />
      <Action label={t('account.save')} onPress={submit} busy={busy} icon={<Check size={18} color="#fff" />} />
    </View>
  );
}

function Portfolio({ dashboard, token, t, reload, onUpgrade }: {
  dashboard: Dashboard; token: string; t: T; reload: () => Promise<void>; onUpgrade: () => void;
}) {
  const [edit, setEdit] = useState<Project | 'new' | null>(null);
  const [remove, setRemove] = useState<Project | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState('');
  const isFull = dashboard.usedSlots >= dashboard.maxSlots;

  async function removeProject() {
    if (!remove || busy) return;
    setBusy(true);
    setErrorKey('');
    try {
      await api(`/me/projects/${remove.id}`, { method: 'DELETE', token });
      setRemove(null);
      await reload();
    } catch (error) {
      setErrorKey(accountError(error));
    } finally {
      setBusy(false);
    }
  }

  if (edit) return (
    <ProjectEditor key={edit === 'new' ? 'new' : edit.id} project={edit === 'new' ? null : edit}
      token={token} t={t} onClose={() => setEdit(null)} reload={reload} />
  );

  return (
    <View style={styles.stack}>
      <View style={[styles.card, styles.stack]}>
        <View style={styles.item}>
          <View style={styles.grow}>
            <Text style={styles.sectionTitle}>{t('account.projects')}</Text>
            <Text style={styles.muted}>{t('account.slotCount', { used: dashboard.usedSlots, total: dashboard.maxSlots })}</Text>
          </View>
          <View style={styles.cardIcon}><BriefcaseBusiness size={22} color={colors.primary} /></View>
        </View>
        <View style={styles.progress}>
          <View style={[styles.progressFill, { width: `${Math.min(100, 100 * dashboard.usedSlots / dashboard.maxSlots)}%` }]} />
        </View>
        <View style={styles.actions}>
          <Action label={t('account.addProject')} onPress={() => setEdit('new')} disabled={isFull || !dashboard.profile}
            icon={<Plus size={17} color="#fff" />} />
          <Action label={t('account.packages')} onPress={onUpgrade} variant="secondary" />
        </View>
      </View>
      {dashboard.projects.length === 0 ? (
        <View style={[styles.card, styles.empty]}>
          <View style={styles.cardIcon}><ImagePlus size={24} color={colors.primary} /></View>
          <Text style={styles.muted}>{t('account.emptyPortfolio')}</Text>
        </View>
      ) : (
        <View style={styles.projectGrid}>
          {dashboard.projects.map((project) => (
            <View key={project.id} style={styles.projectCard}>
              {project.images?.[0] ? (
                <Image source={{ uri: imageUri(project.images[0]) }} style={styles.projectImage}
                  accessibilityLabel={project.title} />
              ) : (
                <View style={[styles.projectImage, styles.noImage]}>
                  <BriefcaseBusiness size={28} color={colors.primary} />
                </View>
              )}
              <View style={styles.projectBody}>
                <Text numberOfLines={2} style={styles.sectionTitle}>{project.title}</Text>
                <Text numberOfLines={3} style={styles.muted}>{project.description}</Text>
                <View style={styles.actions}>
                  <Action label={t('account.edit')} onPress={() => setEdit(project)} variant="secondary" />
                  <Action label={t('account.remove')} onPress={() => { setErrorKey(''); setRemove(project); }} variant="danger" />
                </View>
              </View>
            </View>
          ))}
        </View>
      )}
      <Notice text={!remove && errorKey ? t(errorKey) : ''} />
      <Dialog visible={!!remove} title={t('account.removeProject')} cancelLabel={t('account.cancel')}
        onClose={() => { if (!busy) setRemove(null); }}>
        <Text style={styles.muted}>{t('account.removeProjectBody')}</Text>
        <Notice text={errorKey ? t(errorKey) : ''} />
        <Action label={t('account.remove')} onPress={removeProject} variant="danger" busy={busy} />
      </Dialog>
    </View>
  );
}

function ProjectEditor({ project, token, t, onClose, reload }: {
  project: Project | null; token: string; t: T; onClose: () => void; reload: () => Promise<void>;
}) {
  const [title, setTitle] = useState(project?.title ?? '');
  const [description, setDescription] = useState(project?.description ?? '');
  const [images, setImages] = useState<string[]>(project?.images ?? []);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [errorKey, setErrorKey] = useState('');

  async function addPhotos() {
    if (picking || images.length >= 5) return;
    setPicking(true);
    setErrorKey('');
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: 5 - images.length,
        base64: true, quality: 0.7, exif: false,
      });
      if (!result.canceled) {
        const newImages: string[] = [];
        for (const { base64 } of result.assets) {
          const mime = base64?.startsWith('/9j/') ? 'jpeg' :
            base64?.startsWith('iVBOR') ? 'png' : base64?.startsWith('UklGR') ? 'webp' : null;
          if (!base64 || !mime || base64.length * 0.75 > 3 * 1024 * 1024) {
            setErrorKey('account.imageError');
            continue;
          }
          newImages.push(`data:image/${mime};base64,${base64}`);
        }
        setImages((existing) => [...existing, ...newImages].slice(0, 5));
      }
    } catch {
      setErrorKey('account.permission');
    } finally {
      setPicking(false);
    }
  }

  async function save() {
    if (!title.trim() || !description.trim()) {
      setErrorKey('account.required');
      return;
    }
    setBusy(true);
    setErrorKey('');
    try {
      await api(project ? `/me/projects/${project.id}` : '/me/projects', {
        method: project ? 'PUT' : 'POST', token,
        body: { title: title.trim(), description: description.trim(), images },
      });
      onClose();
      await reload();
    } catch (error) {
      setErrorKey(accountError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[styles.card, styles.stack]}>
      <Action label={t('account.back')} icon={<ArrowLeft size={17} color={colors.primary} />}
        onPress={onClose} disabled={busy} variant="secondary" />
      <Text accessibilityRole="header" style={styles.sectionTitle}>{t(project ? 'account.editProject' : 'account.addProject')}</Text>
      <Field label={t('account.projectTitle')} value={title} onChangeText={setTitle} maxLength={120} />
      <Field label={t('account.projectDescription')} value={description} onChangeText={setDescription}
        multiline maxLength={3500} />
      <Text style={styles.label}>{t('account.photoLimit', { used: images.length })}</Text>
      <View style={styles.photoGrid}>
        {images.map((uri, index) => (
          <View key={`${index}-${uri.slice(0, 45)}`} style={styles.photoTile}>
            <Image source={{ uri: uri.startsWith('data:') ? uri : imageUri(uri) }} style={styles.photo}
              accessibilityLabel={t('account.photoLabel', { number: index + 1 })} />
            <Pressable accessibilityRole="button" accessibilityLabel={t('account.remove')}
              style={styles.removePhoto} onPress={() => setImages(images.filter((_, position) => position !== index))}>
              <X size={18} color={colors.ink} />
            </Pressable>
          </View>
        ))}
        {images.length < 5 ? (
          <Pressable accessibilityRole="button" style={styles.photoAdd} onPress={addPhotos} disabled={picking}>
            {picking ? <ActivityIndicator color={colors.primary} /> : <ImagePlus color={colors.primary} size={22} />}
            <Text style={styles.addLabel}>{t('account.addPhotos')}</Text>
          </Pressable>
        ) : null}
      </View>
      <Notice text={errorKey ? t(errorKey) : ''} />
      <Action label={t('account.save')} onPress={save} busy={busy} disabled={picking}
        icon={<Check size={18} color="#fff" />} />
    </View>
  );
}

function Packages({ dashboard, token, t, locale, reload, manualUpgrades }: {
  dashboard: Dashboard; token: string; t: T; locale: Locale; reload: () => Promise<void>; manualUpgrades: boolean;
}) {
  const [selected, setSelected] = useState<Package | null>(null);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState('');
  const pending = dashboard.paymentRequests.find((request) => request.status === 'pending');
  const lastRequest = dashboard.paymentRequests[0];
  const amount = new Intl.NumberFormat(locale, { style: 'currency', currency: 'AZN' });

  async function request() {
    if (!selected || !reference.trim() || busy) return;
    setBusy(true);
    setErrorKey('');
    try {
      await api('/me/packages', { method: 'POST', token, body: { packageId: selected.id, reference: reference.trim() } });
      setSelected(null);
      await reload();
    } catch (error) {
      setErrorKey(accountError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.stack}>
      <View style={[styles.card, styles.stack]}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>{t('account.packages')}</Text>
        <Text style={styles.muted}>{t(manualUpgrades ? 'account.paymentInfo' : 'account.storeBilling')}</Text>
        {pending ? <Notice text={t('account.waitingPayment')} kind="info" /> : null}
        {!pending && lastRequest ? <Notice
          text={t(lastRequest.status === 'approved' ? 'account.planConfirmed' : 'account.planRejected')}
          kind={lastRequest.status === 'approved' ? 'success' : 'error'} /> : null}
        {!pending && lastRequest?.reviewNote ? <Text style={styles.muted}>{lastRequest.reviewNote}</Text> : null}
      </View>
      <Notice text={!selected && errorKey ? t(errorKey) : ''} />
      <View style={styles.projectGrid}>
        <View style={[styles.card, styles.packageCard]}>
          <Text style={styles.sectionTitle}>{t('account.freePlan')}</Text>
          <Text style={styles.muted}>{t('account.freeSlots')}</Text>
          {dashboard.activePackageId === 'free' ? <Text style={styles.approvalText}>{t('account.activePlan')}</Text> : null}
        </View>
        {dashboard.packages.filter((plan) => plan.extraSlots > 0 && plan.active !== false).map((plan) => {
          const current = dashboard.activePackageId === plan.id;
          return (
            <View key={plan.id} style={[styles.card, styles.packageCard]}>
              <Text style={styles.sectionTitle}>{t('account.extraSlots', { count: plan.extraSlots })}</Text>
              <Text style={styles.muted}>{t('account.totalSlots', { count: 5 + plan.extraSlots })}</Text>
              <Text style={styles.label}>{plan.price == null ? t('account.priceUnset') : amount.format(plan.price)}</Text>
              {current ? <Text style={styles.approvalText}>{t('account.activePlan')}</Text> : manualUpgrades ? (
                <Action label={t('account.request')} disabled={!!pending || !dashboard.profile || dashboard.maxSlots > 5 + plan.extraSlots}
                  onPress={() => { setReference(''); setErrorKey(''); setSelected(plan); }} variant="secondary" />
              ) : null}
            </View>
          );
        })}
      </View>
      <Dialog visible={!!selected} title={t('account.request')} cancelLabel={t('account.cancel')}
        onClose={() => { if (!busy) setSelected(null); }}>
        <Text style={styles.muted}>{t('account.paymentInfo')}</Text>
        <Field label={t('account.paymentReference')} value={reference} onChangeText={setReference} maxLength={160} />
        <Notice text={errorKey ? t(errorKey) : ''} />
        <Action label={t('account.request')} onPress={request} disabled={!reference.trim()} busy={busy} />
      </Dialog>
    </View>
  );
}

function Field({ label, multiline, ...props }: TextInputProps & { label: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput {...props} multiline={multiline} accessibilityLabel={label}
        placeholderTextColor={colors.muted} style={[styles.input, multiline && styles.textArea, props.style]} />
    </View>
  );
}

function Select({ label, options, value, onChange, t }: {
  label: string; options: { id: string; name: string }[]; value: string; onChange: (value: string) => void; t: T;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }}
        disabled={!options.length} onPress={() => setOpen(true)} style={styles.select}>
        <Text style={value ? styles.label : styles.muted}>{options.find(({ id }) => id === value)?.name ?? t('account.choose')}</Text>
        <ChevronDown color={colors.muted} size={17} />
      </Pressable>
      <Dialog visible={open} title={label} cancelLabel={t('account.cancel')} onClose={() => setOpen(false)}>
        <ScrollView style={styles.selectOptions} keyboardShouldPersistTaps="handled">
          {options.map((option) => <Pressable key={option.id} accessibilityRole="button"
            accessibilityState={{ selected: value === option.id }} style={styles.option}
            onPress={() => { onChange(option.id); setOpen(false); }}>
            <Text style={styles.label}>{option.name}</Text>
            {value === option.id ? <Check color={colors.primary} size={18} /> : null}
          </Pressable>)}
        </ScrollView>
      </Dialog>
    </View>
  );
}

function Segments<Value extends string>({ values, selected, labels, onChange, icons, dots, disabled }: {
  values: readonly Value[]; selected: Value; labels: readonly string[];
  onChange: (value: Value) => void; icons?: typeof Mail[]; dots?: string[]; disabled?: boolean;
}) {
  return (
    <View style={styles.segments}>
      {values.map((value, index) => {
        const current = value === selected;
        const Icon = icons?.[index];
        return (
          <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: current, disabled }}
            style={[styles.segment, current && styles.segmentActive]} disabled={disabled} onPress={() => onChange(value)}>
            {Icon ? <Icon size={16} color={current ? colors.primary : colors.muted} /> : null}
            {dots?.[index] ? <View style={[styles.dot, { backgroundColor: dots[index] }]} /> : null}
            <Text style={[styles.segmentText, current && styles.selectedText]}>{labels[index]}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Action({ label, onPress, variant = 'primary', icon, busy, disabled }: {
  label: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'danger';
  icon?: ReactNode; busy?: boolean; disabled?: boolean;
}) {
  const textColor = variant === 'primary' ? '#fff' : variant === 'danger' ? colors.red : colors.primary;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy} onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        variant === 'primary' && styles.actionPrimary,
        variant === 'secondary' && styles.actionSecondary,
        variant === 'danger' && styles.actionDanger,
        (disabled || pressed) && styles.dimmed,
      ]}>
      {busy ? <ActivityIndicator color={textColor} /> : icon}
      <Text style={[styles.actionText, { color: textColor }]}>{label}</Text>
    </Pressable>
  );
}

function Notice({ text, kind = 'error' }: { text: string; kind?: 'error' | 'success' | 'info' }) {
  if (!text) return null;
  return (
    <View style={[styles.notice, kind === 'error' ? styles.noticeError : styles.noticeInfo]}>
      <Text accessibilityLiveRegion="polite" style={[
        styles.noticeText, { color: kind === 'error' ? colors.red : kind === 'success' ? colors.green : colors.primary },
      ]}>{text}</Text>
    </View>
  );
}

function Dialog({ title, visible, onClose, cancelLabel, children }: {
  title: string; visible: boolean; onClose: () => void; cancelLabel: string; children: ReactNode;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <View accessibilityViewIsModal style={[styles.card, styles.dialog]}>
          <View style={styles.item}>
            <Text accessibilityRole="header" style={[styles.sectionTitle, styles.grow]}>{title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={cancelLabel} onPress={onClose} style={styles.close}>
              <X size={22} color={colors.ink} />
            </Pressable>
          </View>
          {children}
        </View>
      </View>
    </Modal>
  );
}

function accountError(error: unknown, fallback = 'account.error') {
  if (!(error instanceof ApiError)) return fallback;
  const keyByCode: Record<string, string> = {
    invalid_credentials: 'account.credentials',
    invalid_code: 'account.badCode',
    identifier_in_use: 'account.exists',
    invalid_identifier: 'account.invalidIdentifier',
    weak_password: 'account.passwordHint',
    verification_unavailable: 'account.verificationUnavailable',
    already_verified: 'account.alreadyVerified',
    account_exists: 'account.exists',
    duplicate_account: 'account.exists',
    invalid_phone: 'account.invalidPhone',
    invalid_price: 'account.invalidPrice',
    invalid_location: 'account.invalidLocation',
    slot_limit: 'account.slotLimit',
    image_limit: 'account.imageLimit',
    invalid_image: 'account.imageError',
    invalid_category: 'account.invalidCategory',
    stale_project: 'account.staleProject',
    invalid_availability: 'account.invalidAvailability',
    invalid_package: 'account.invalidPackage',
    package_pending: 'account.pendingRequest',
    profile_required: 'account.profileRequired',
    payment_reference_used: 'account.paymentReferenceUsed',
    rate_limited: 'account.tooManyRequests',
    community_rules_required: 'error.communityRulesRequired',
    manual_upgrades_disabled: 'error.manualUpgradesDisabled',
  };
  return keyByCode[error.code] ?? fallback;
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 18, paddingTop: 26, paddingBottom: 36, alignItems: 'center', flexGrow: 1 },
  width: { width: '100%', maxWidth: 1160, gap: 16 },
  authWidth: { width: '100%', maxWidth: 540, gap: 0 },
  authHero: { padding: 25, gap: 11, backgroundColor: colors.navy, borderTopLeftRadius: 24, borderTopRightRadius: 24 },
  heroIcon: { width: 52, height: 52, borderRadius: 16, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  heroTitle: { color: '#fff', fontSize: 27, fontWeight: '800', letterSpacing: -0.6 },
  heroDescription: { color: '#D7E4FB', fontSize: 15, lineHeight: 22 },
  authCard: { borderTopLeftRadius: 0, borderTopRightRadius: 0, borderTopWidth: 0, padding: 22, gap: 17 },
  card: { backgroundColor: colors.surface, borderRadius: 20, borderWidth: 1, borderColor: colors.line, padding: 19 },
  blurb: { marginBottom: 2 },
  heading: { color: colors.ink, fontSize: 31, fontWeight: '800', letterSpacing: -0.8 },
  sectionTitle: { color: colors.ink, fontSize: 19, fontWeight: '800', lineHeight: 25 },
  muted: { color: colors.muted, fontSize: 14, lineHeight: 21 },
  label: { color: colors.ink, fontSize: 14, fontWeight: '700' },
  stack: { gap: 14 },
  member: { flexDirection: 'row', alignItems: 'center', gap: 13, flexWrap: 'wrap' },
  avatar: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.blueTint },
  avatarText: { color: colors.primary, fontSize: 19, fontWeight: '800' },
  grow: { flex: 1 },
  approvalBadge: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 7, borderRadius: 100, backgroundColor: '#E7F8F0' },
  approvalText: { color: colors.green, fontSize: 13, fontWeight: '700' },
  cardIcon: { backgroundColor: colors.blueTint, height: 46, width: 46, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  fieldRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 13 },
  field: { flexGrow: 1, flexShrink: 1, minWidth: 135, gap: 7 },
  input: { color: colors.ink, fontSize: 16, minHeight: 46, borderWidth: 1, borderColor: colors.line, borderRadius: 11, backgroundColor: colors.canvas, paddingHorizontal: 13, paddingVertical: 10 },
  textArea: { minHeight: 114, textAlignVertical: 'top' },
  select: { minHeight: 46, paddingHorizontal: 13, paddingVertical: 9, gap: 7, borderWidth: 1, borderColor: colors.line, borderRadius: 11, backgroundColor: colors.canvas, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  selectOptions: { maxHeight: 300 },
  option: { minHeight: 47, paddingVertical: 10, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomColor: colors.line, borderBottomWidth: 1 },
  segments: { flexDirection: 'row', flexWrap: 'wrap', backgroundColor: colors.canvas, borderColor: colors.line, borderWidth: 1, padding: 4, borderRadius: 13, gap: 4 },
  segment: { flexGrow: 1, flexBasis: 82, paddingHorizontal: 6, paddingVertical: 6, minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: 9, borderWidth: 1, borderColor: 'transparent' },
  segmentActive: { borderColor: colors.line, backgroundColor: colors.surface },
  segmentText: { color: colors.muted, fontSize: 13, fontWeight: '700', textAlign: 'center', flexShrink: 1 },
  selectedText: { color: colors.primary },
  dot: { width: 8, height: 8, borderRadius: 4 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },
  action: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minHeight: 45, paddingVertical: 10, paddingHorizontal: 15, borderRadius: 11, gap: 9, borderWidth: 1 },
  actionPrimary: { backgroundColor: colors.primary, borderColor: colors.primary },
  actionSecondary: { backgroundColor: colors.blueTint, borderColor: 'transparent' },
  actionDanger: { backgroundColor: '#FFF1F1', borderColor: '#F8DCDC' },
  actionText: { fontSize: 14, fontWeight: '800', textAlign: 'center', flexShrink: 1 },
  dimmed: { opacity: 0.55 },
  notice: { paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10 },
  noticeError: { backgroundColor: '#FFF0F0' },
  noticeInfo: { backgroundColor: colors.blueTint },
  noticeText: { fontSize: 13, lineHeight: 19, fontWeight: '600' },
  loading: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 9, padding: 24 },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 44 },
  checkBox: { width: 22, height: 22, borderRadius: 6, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  checkActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  progress: { backgroundColor: colors.blueTint, height: 8, borderRadius: 8, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: colors.primary, borderRadius: 8 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  statusHeader: { justifyContent: 'space-between', flexWrap: 'wrap' },
  statusDetails: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 7 },
  awayStatus: { color: colors.amber, backgroundColor: '#FFF4D8', fontWeight: '700', fontSize: 12, borderRadius: 12, paddingHorizontal: 8, paddingVertical: 5 },
  connection: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.canvas, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 7 },
  connectionText: { fontSize: 13, fontWeight: '700' },
  empty: { alignItems: 'center', paddingVertical: 30, gap: 13 },
  projectGrid: { flexDirection: 'row', gap: 14, flexWrap: 'wrap' },
  projectCard: { flexBasis: 255, flexGrow: 1, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, borderRadius: 17, overflow: 'hidden' },
  projectImage: { width: '100%', height: 148, backgroundColor: colors.blueTint },
  projectBody: { padding: 15, gap: 11 },
  noImage: { alignItems: 'center', justifyContent: 'center' },
  photoGrid: { flexDirection: 'row', gap: 9, flexWrap: 'wrap' },
  photoTile: { width: 102, height: 100, position: 'relative' },
  photo: { width: '100%', height: '100%', borderRadius: 12, backgroundColor: colors.blueTint },
  photoAdd: { minWidth: 102, minHeight: 100, alignItems: 'center', gap: 5, justifyContent: 'center', backgroundColor: colors.blueTint, borderRadius: 12, padding: 8 },
  addLabel: { color: colors.primary, fontWeight: '700', fontSize: 12, textAlign: 'center' },
  removePhoto: { backgroundColor: colors.surface, position: 'absolute', right: 4, top: 4, width: 35, height: 35, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  packageCard: { flexBasis: 220, flexGrow: 1, gap: 10 },
  overlay: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 18, backgroundColor: 'rgba(12, 28, 54, 0.52)' },
  dialog: { width: '100%', maxWidth: 440, gap: 14 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
