import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, Image, Linking, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { ArrowLeft, ArrowRight, Bookmark, Check, ClipboardList, Globe2, Hammer, Home, MessageCircle, Search, UserRound } from 'lucide-react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { AccountScreen, ChatScreen } from './Account';
import { Admin } from './Admin';
import { Discover } from './Discover';
import { Jobs } from './Jobs';
import { emptyJobDraft, type JobDraft } from './jobsApi';
import { ProfessionalScreen, ProjectScreen } from './Profiles';
import { api, ApiError, type Catalog, type Session, type User } from './api';
import { allFilters, type Filters } from './discovery';
import { languages, localizedPlace, translate, type Locale } from './i18n';
import { LiveProvider, useLiveConnection } from './live';
import { useUserActivity } from './activity';
import { MessageNotice, NotificationSettings, useMessageNotifications } from './notifications';
import { useUnreadMessages } from './unread';
import { WebChat, type WebChatMode } from './WebChat';
import { RulesProvider } from './Terms';
import { readPreference, readSession, writePreference, writeSession } from './storage';
import { colors, contentWidth, type T } from './theme';

const emptyCatalog: Catalog = { cities: [], categories: [], packages: [] };
const welcomePhoto = require('../assets/hero.jpg');
const legalPages = [
  { label: 'legalPrivacy', url: process.env.EXPO_PUBLIC_PRIVACY_URL },
  { label: 'legalTerms', url: process.env.EXPO_PUBLIC_TERMS_URL },
  { label: 'legalSupport', url: process.env.EXPO_PUBLIC_SUPPORT_URL },
].filter((page): page is { label: string; url: string } => typeof page.url === 'string' && /^https:\/\//i.test(page.url));

type Tab = 'home' | 'search' | 'jobs' | 'saved' | 'chat' | 'account';
type JobRoute = { name: 'jobs'; jobId?: string } | { name: 'job-create'; previous: Route };
type Route =
  | { name: 'welcome' }
  | { name: 'home' | 'search' | 'saved' }
  | JobRoute
  | { name: 'chat'; conversationId?: string; previous?: JobRoute }
  | { name: 'account'; mode?: 'login' | 'register'; role?: 'customer' | 'professional'; deletion?: boolean; returnToJobs?: JobRoute }
  | { name: 'professional' | 'project'; id: string; previous: Route };

const tabs = [
  { name: 'home', Icon: Home },
  { name: 'search', Icon: Search },
  { name: 'jobs', Icon: ClipboardList },
  { name: 'saved', Icon: Bookmark },
  { name: 'chat', Icon: MessageCircle },
  { name: 'account', Icon: UserRound },
] as const;

function initialRoute(): Route {
  if (Platform.OS !== 'web') return { name: 'welcome' };
  const path = globalThis.location?.pathname;
  if (path === '/account-deletion' || path === '/account-deletion/') return { name: 'account', deletion: true };
  return { name: 'home' };
}

function activeTab(route: Route): Tab {
  if (route.name === 'professional' || route.name === 'project') return activeTab(route.previous);
  if (route.name === 'job-create') return 'jobs';
  return route.name === 'welcome' ? 'home' : route.name;
}

function jobReturn(route: Route, role: User['role']): JobRoute | undefined {
  if (route.name !== 'account' || !route.returnToJobs) return undefined;
  if (role === 'customer') return route.returnToJobs;
  if (role === 'professional') return { name: 'jobs' };
}

function Brand({ onPress }: { onPress: () => void }) {
  return (
    <Pressable accessibilityLabel="UstaTap" accessibilityRole="button" onPress={onPress} style={styles.brand}>
      <View style={styles.brandIcon}><Hammer size={20} color="white" strokeWidth={2.3} /></View>
      <Text style={styles.brandWord}>Usta<Text style={styles.brandAccent}>Tap</Text></Text>
    </Pressable>
  );
}

function ReturnButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.returnButton}>
      <ArrowLeft size={17} color={colors.primary} />
      <Text style={styles.sessionText}>{label}</Text>
    </Pressable>
  );
}

function TabBar({ selected, navigate, t, compact, unread, chatOpen, showJobs }: {
  selected: Tab; navigate: (tab: Tab) => void; t: T; compact: boolean; unread: number; chatOpen?: boolean; showJobs: boolean;
}) {
  const visible = tabs.filter(({ name }) => (showJobs || name !== 'jobs')
    && (compact ? name !== 'search' || !showJobs : name !== 'account'));
  return (
    <View style={compact ? styles.mobileTabs : styles.desktopTabs} accessibilityRole="tablist">
      {visible.map(({ name, Icon }) => (
        <Pressable accessibilityRole="tab" key={name} accessibilityState={{ selected: selected === name, expanded: name === 'chat' ? chatOpen : undefined }}
          accessibilityLabel={name === 'chat' && unread > 0 ? t('alerts.unread', { count: unread }) : t('nav.' + name)}
          onPress={() => navigate(name)} style={({ pressed }) => [
          compact ? styles.mobileTab : styles.desktopTab,
          selected === name && (compact ? styles.mobileActive : styles.desktopActive),
          pressed && styles.pressed,
        ]}>
          <View style={styles.navIcon}>
            <Icon size={compact ? 20 : 16} color={selected === name ? colors.primary : colors.muted} strokeWidth={selected === name ? 2.35 : 1.9} />
            {name === 'chat' && unread > 0 && (
              <View style={styles.unreadBadge}><Text style={styles.unreadText}>{unread > 99 ? '99+' : unread}</Text></View>
            )}
          </View>
          <Text numberOfLines={1} style={[
            compact ? styles.mobileTabText : styles.desktopTabText,
            selected === name && styles.tabTextActive,
          ]}>{t('nav.' + name)}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function Welcome({ t, onStart, onLogin }: { t: T; onStart: () => void; onLogin: () => void }) {
  return (
    <View style={styles.welcome}>
      <Image source={welcomePhoto} style={StyleSheet.absoluteFill} resizeMode="cover" />
      <LinearGradient
        pointerEvents="none"
        colors={['#101E3E22', '#101E3E38', '#101E3E', '#101E3E']}
        locations={[0, 0.36, 0.74, 1]}
        style={StyleSheet.absoluteFill}
      />
      <View style={styles.welcomeContent}>
        <Text accessibilityRole="header" style={styles.welcomeTitle}>{t('heroLine1')}{'\n'}<Text style={styles.welcomeAccent}>{t('heroLine2')}</Text></Text>
        <Text style={styles.welcomeCopy}>{t('heroBody')}</Text>
        <Pressable accessibilityRole="button" onPress={onStart} style={styles.welcomeAction}>
          <Text style={styles.loginText}>{t('welcomeAction')}</Text><ArrowRight size={18} color="white" />
        </Pressable>
        <Pressable accessibilityRole="button" onPress={onLogin} style={styles.welcomeSignIn}>
          <Text style={styles.loginText}>{t('login')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

function Shell() {
  const { width } = useWindowDimensions();
  const compact = width < 920;
  const [route, setRoute] = useState<Route>(initialRoute);
  const [jobDraft, setJobDraft] = useState<JobDraft>(emptyJobDraft);
  const [filters, setFilters] = useState<Filters>(allFilters);
  const [catalog, setCatalog] = useState<Catalog>(emptyCatalog);
  const [locale, setLocale] = useState<Locale>('az');
  const [localeMenu, setLocaleMenu] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [saved, setSaved] = useState<string[]>([]);
  const [demo, setDemo] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [webChat, setWebChat] = useState<{ mode: WebChatMode; id?: string; revision: number }>({ mode: 'closed', revision: 0 });
  const [notice, setNotice] = useState<string>();
  const lastMessageNotice = useRef(0);
  const currentToken = useRef(session?.token);
  currentToken.current = session?.token;
  const currentRoute = useRef(route);
  currentRoute.current = route;
  const t: T = (key, vars) => translate(locale, key, vars);
  const localizedCatalog = {
    ...catalog,
    cities: catalog.cities.map((city) => ({
      ...localizedPlace(city, t),
      localities: city.localities.map((locality) => localizedPlace(locality, t)),
    })),
  };

  const fetchCatalog = useCallback(async () => {
    const [data, health] = await Promise.allSettled([
      api<Catalog>('/catalog'),
      api<{ demo?: boolean; demoMode?: boolean }>('/health'),
    ]);
    if (data.status === 'fulfilled') setCatalog(data.value);
    if (health.status === 'fulfilled') setDemo(Boolean(health.value.demo ?? health.value.demoMode));
  }, []);

  useEffect(() => {
    let active = true;
    void fetchCatalog();
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') void fetchCatalog(); });
    const interval = setInterval(() => void fetchCatalog(), 60_000);
    void Promise.all([
      readPreference<Locale>('locale', 'az'),
      readPreference<string[]>('saved', []),
      readPreference('welcomed', false),
      readSession(),
    ]).then(async ([storedLocale, storedSaved, welcomed, storedSession]) => {
      if (!active) return;
      if (languages.some(({ id }) => id === storedLocale)) setLocale(storedLocale);
      if (Array.isArray(storedSaved)) setSaved(storedSaved.filter((id) => typeof id === 'string'));
      if (storedSession) {
        try {
          const user = await api<User>('/me', { token: storedSession.token });
          if (active) {
            setSession({ token: storedSession.token, user });
            if (user.status === 'approved' && (user.role === 'professional' || user.role === 'admin' || user.role === 'operator')) {
              setRoute((current) => current.name === 'home' || current.name === 'welcome' ? { name: 'account' } : current);
            }
          }
        } catch (error) {
          if (active && error instanceof ApiError && error.status === 401) {
            void writeSession(null).catch(() => {});
            if (error.code === 'session_expired') {
              setRoute({ name: 'account', mode: 'login' });
              setSessionEnded(true);
            }
          }
        }
      }
      if (active) {
        if (welcomed || storedSession) setRoute((current) => current.name === 'welcome' ? { name: 'home' } : current);
        setHasLoaded(true);
      }
    });
    return () => { active = false; subscription.remove(); clearInterval(interval); };
  }, [fetchCatalog]);

  const token = session?.token;
  const status = session?.user.status;
  const role = session?.user.role;
  const canChat = status === 'approved' && (role === 'customer' || role === 'professional');
  const chatToken = canChat ? token : undefined;

  const sessionInvalid = useCallback((invalidToken: string, code?: string) => {
    if (currentToken.current !== invalidToken) return;
    currentToken.current = undefined;
    setSession(null);
    setJobDraft(emptyJobDraft);
    void writeSession(null).catch(() => {});
    setNotice(undefined);
    setWebChat({ mode: 'closed', revision: 0 });
    setSessionEnded(code === 'session_expired');
    setRoute({ name: 'account', mode: 'login' });
  }, []);

  const { live, foreground } = useLiveConnection(session, sessionInvalid);
  const recordActivity = useUserActivity(token, sessionInvalid);
  const sameChatSession = live.chatToken === chatToken;
  const unread = useUnreadMessages(chatToken, live.chat,
    sameChatSession ? live.unreadTotal : undefined, sameChatSession ? live.unreadSequence : undefined);

  const openChat = useCallback((id?: string, previous?: JobRoute) => {
    if (Platform.OS === 'web') {
      setWebChat((current) => ({ mode: 'open', id, revision: current.revision + 1 }));
    } else {
      setRoute({ name: 'chat', conversationId: id, previous });
    }
    setNotice(undefined);
  }, []);

  const notifications = useMessageNotifications(chatToken, session?.user.id, locale, openChat);

  useEffect(() => {
    if (!chatToken || !sameChatSession || !live.incomingMessage || live.incomingMessage.sequence <= lastMessageNotice.current) return;
    const { conversationId, sequence } = live.incomingMessage;
    lastMessageNotice.current = sequence;
    if (!foreground) notifications.systemNotice(t('alerts.message'), t('alerts.open'), conversationId);
    setNotice(conversationId);
  }, [chatToken, foreground, live.incomingMessage, notifications.systemNotice, sameChatSession, t]);

  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(undefined), 6500);
    return () => clearTimeout(timeout);
  }, [notice, live.incomingMessage?.sequence]);

  useEffect(() => {
    if (!token || !foreground) return;
    const controller = new AbortController();
    let requestPending = false;
    const refresh = () => {
      if (requestPending) return;
      requestPending = true;
      void api<User>('/me', { token, signal: controller.signal }).then((user) => {
        if (controller.signal.aborted || currentToken.current !== token) return;
        setSession((current) => {
          if (current?.token !== token || JSON.stringify(current.user) === JSON.stringify(user)) return current;
          return { token, user };
        });
      }).catch((error: unknown) => {
        if (!controller.signal.aborted && error instanceof ApiError && error.status === 401) sessionInvalid(token, error.code);
      }).finally(() => { requestPending = false; });
    };
    refresh();
    const timer = setInterval(refresh, status === 'pending' ? 5_000 : 12_000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [token, foreground, status, live.session, sessionInvalid]);

  useEffect(() => {
    if (status !== 'approved' || !role) return;
    setRoute((current) => jobReturn(current, role) ?? current);
  }, [status, role]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    document.documentElement.lang = locale;
    const closeWithEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLocaleMenu(false);
    };
    document.addEventListener('keydown', closeWithEscape);
    return () => document.removeEventListener('keydown', closeWithEscape);
  }, [locale]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      if (localeMenu) { setLocaleMenu(false); return true; }
      if (route.name === 'professional' || route.name === 'project' || route.name === 'job-create') { setRoute(route.previous); return true; }
      if (route.name === 'jobs' && route.jobId) { setRoute({ name: 'jobs' }); return true; }
      if (route.name === 'chat' && route.previous) { setRoute(route.previous); return true; }
      if (route.name === 'account' && route.returnToJobs) { setRoute(route.returnToJobs); return true; }
      if (route.name !== 'home' && route.name !== 'welcome') { setRoute({ name: 'home' }); return true; }
      return false;
    });
    return () => listener.remove();
  }, [localeMenu, route]);

  useEffect(() => {
    const subscription = Linking.addEventListener('url', ({ url }) => {
      if (url.includes('account-deletion')) setRoute({ name: 'account', deletion: true });
    });
    return () => subscription.remove();
  }, []);

  const navigate = (tab: Tab) => {
    setLocaleMenu(false);
    if (tab === 'account') setRoute({ name: 'account' });
    else if (tab === 'chat') {
      if (canChat) openChat();
      else {
        setRoute({ name: 'account', mode: 'login' });
      }
    }
    else if (tab === 'jobs') setRoute({ name: 'jobs' });
    else setRoute({ name: tab });
  };

  const requireAccount = () => {
    setRoute({ name: 'account', mode: 'login' });
  };

  const setCurrentSession = (next: Session | null) => {
    const changedAccount = next?.token !== currentToken.current;
    currentToken.current = next?.token;
    setSession(next);
    void writeSession(next).catch(() => {});
    if (changedAccount) {
      if (!next || (session && next.user.id !== session.user.id)) setJobDraft(emptyJobDraft);
      setNotice(undefined);
      setWebChat({ mode: 'closed', revision: 0 });
      setSessionEnded(false);
    }
    if (!changedAccount || next?.user.status !== 'approved') return;
    setRoute((current) => {
      if (current.name === 'account' && current.deletion) return current;
      return jobReturn(current, next.user.role) ?? (next.user.role === 'customer' ? { name: 'home' } : { name: 'account' });
    });
  };

  const onVisibilitySaved = (savedToken: string, changed: Pick<User,
    'visibility' | 'effectiveAvailability' | 'online' | 'activityAt' | 'idleExpiresAt'>) => {
    setSession((current) => current?.token === savedToken && current.user.status === 'approved'
      ? { ...current, user: { ...current.user, ...changed } }
      : current);
  };

  const openProfessional = (id: string) => setRoute({ name: 'professional', id, previous: route });
  const isStaff = status === 'approved' && (role === 'admin' || role === 'operator');
  const openJobForm = (cityId?: string) => {
    if (cityId) setJobDraft((current) => current.cityId ? current : { ...current, cityId });
    setRoute({ name: 'job-create', previous: route });
  };
  const openJob = (jobId?: string) => setRoute({ name: 'jobs', jobId });
  const openQuoteChat = async (professionalId: string) => {
    if (!token || route.name !== 'jobs') return;
    const { id } = await api<{ id: string }>('/chat', { method: 'POST', token, body: { professionalId } });
    if (currentToken.current === token && currentRoute.current === route) openChat(id, route);
  };
  const openSearch = (next: Filters) => { setFilters(next); setRoute({ name: 'search' }); };
  const toggleSaved = (id: string) => setSaved((old) => {
    const next = old.includes(id) ? old.filter((value) => value !== id) : [...old, id];
    void writePreference('saved', next).catch(() => {});
    return next;
  });

  const selectLocale = (id: Locale) => {
    setLocale(id);
    setLocaleMenu(false);
    void writePreference('locale', id).catch(() => {});
  };

  const welcomeStart = () => {
    void writePreference('welcomed', true).catch(() => {});
    setRoute({ name: 'home' });
  };

  const logout = () => {
    if (session?.token) void api('/auth/logout', { method: 'POST', token: session.token }).catch(() => {});
    setCurrentSession(null);
    navigate('home');
  };

  const shared = { catalog: localizedCatalog, t, locale };
  const languageLabel = t('language');
  const tab = activeTab(route);
  const selected = compact && !isStaff && tab === 'search' ? 'home' : tab;
  const chatOpen = Platform.OS === 'web' ? canChat && (webChat.mode === 'open' || webChat.mode === 'maximized') : undefined;
  const showNav = route.name !== 'welcome';
  const returnToJob = route.name === 'account' ? route.returnToJobs : route.name === 'chat' ? route.previous : undefined;

  return (
    <LiveProvider value={live}>
      <RulesProvider t={t}>
        <SafeAreaView style={styles.root} onTouchStartCapture={Platform.OS === 'web' ? undefined : recordActivity} edges={['top', 'bottom', 'left', 'right']}>
          <View style={styles.header}>
            <View style={[styles.headerContent, compact && styles.headerCompact]}>
              <Brand onPress={() => navigate('home')} />
              {!compact && showNav && <TabBar selected={selected} navigate={navigate} t={t} compact={false} unread={unread} chatOpen={chatOpen} showJobs={!isStaff} />}
              <View style={styles.headerActions}>
                {demo && !compact && <View style={styles.demo}><View style={styles.demoDot} /><Text style={styles.demoText}>{t('preview')}</Text></View>}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={languageLabel}
                  accessibilityState={{ expanded: localeMenu }}
                  onPress={() => setLocaleMenu((open) => !open)}
                  style={({ pressed }) => [styles.languageButton, (localeMenu || pressed) && styles.pressed]}
                >
                  <Globe2 size={19} color={colors.ink} />
                  {!compact && <Text style={styles.localeTag}>{locale === 'zh-Hans' ? '中文' : locale.toUpperCase()}</Text>}
                </Pressable>
                {!compact && showNav && (
                  <Pressable accessibilityRole="button" onPress={() => navigate('account')} style={session ? styles.languageButton : styles.loginButton}>
                    <UserRound size={16} color={session ? colors.primary : 'white'} />
                    <Text style={session ? styles.sessionText : styles.loginText}>{session ? t('nav.account') : t('login')}</Text>
                  </Pressable>
                )}
                {localeMenu && (
                  <View style={styles.localeMenu}>
                    {languages.map(({ id, name }) => (
                      <Pressable
                        key={id}
                        accessibilityRole="button"
                        accessibilityState={{ selected: id === locale }}
                        onPress={() => selectLocale(id)}
                        style={({ pressed }) => [styles.localeOption, (id === locale || pressed) && styles.pressed]}
                      >
                        <Text style={[styles.localeName, id === locale && styles.localeCurrent]}>{name}</Text>
                        {id === locale && <Check size={16} color={colors.primary} />}
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>
            </View>
          </View>

          <View style={styles.main}>
            {returnToJob && <ReturnButton label={t('back')} onPress={() => setRoute(returnToJob)} />}
            {route.name === 'welcome' && hasLoaded && <Welcome t={t} onStart={welcomeStart} onLogin={requireAccount} />}
            {(route.name === 'home' || route.name === 'search' || route.name === 'saved') && (
              <Discover {...shared} filters={filters} onFilters={setFilters} onSearch={openSearch} onProfessional={openProfessional} mode={route.name}
                onHome={() => navigate('home')} saved={saved} onSave={toggleSaved}
                onPostJob={!isStaff && role !== 'professional' ? openJobForm : undefined}
                onProfessionalSignup={() => setRoute({ name: 'account', mode: 'register', role: 'professional' })}
              />
            )}
            {(route.name === 'jobs' || route.name === 'job-create') && (
              <Jobs {...shared} session={session} screen={route.name === 'job-create' ? 'create' : 'jobs'}
                jobId={route.name === 'jobs' ? route.jobId : undefined} onViewJob={openJob}
                draft={jobDraft} onDraftChange={setJobDraft} onCreate={openJobForm} onPosted={openJob}
                onBack={() => route.name === 'job-create' ? setRoute(route.previous) : route.jobId ? openJob() : navigate('home')}
                onSignIn={() => setRoute({ name: 'account', mode: 'login', returnToJobs: route })}
                onOpenChat={openQuoteChat} onProfile={openProfessional}
              />
            )}
            {route.name === 'professional' && (
              <ProfessionalScreen key={route.id} {...shared} id={route.id} session={session}
                onBack={() => setRoute(route.previous)} onProject={(id) => setRoute({ name: 'project', id, previous: route })}
                onRequireAccount={requireAccount} onChat={openChat}
              />
            )}
            {route.name === 'project' && (
              <ProjectScreen key={route.id} {...shared} id={route.id} session={session} onBack={() => setRoute(route.previous)} onRequireAccount={requireAccount} />
            )}
            {route.name === 'chat' && Platform.OS !== 'web' && (
              <ChatScreen {...shared} session={session} onRequireAccount={requireAccount} conversationId={route.conversationId} />
            )}
            {route.name === 'account' && route.deletion && (
              <View style={styles.deletionIntro}>
                <Text accessibilityRole="header" style={styles.deletionTitle}>{t('accountDeletionTitle')}</Text>
                <Text style={styles.deletionText}>{t('accountDeletionBody')}</Text>
              </View>
            )}
            {route.name === 'account' && sessionEnded && (
              <Text accessibilityRole="alert" style={styles.sessionWarning}>{t('session.idleExpired')}</Text>
            )}
            {route.name === 'account' && (
              isStaff && session && !route.deletion ? <Admin session={session} t={t} locale={locale} onLogout={logout} onProfile={openProfessional} />
                : <AccountScreen key={route.mode + ':' + route.role} {...shared} session={session} onSession={setCurrentSession} onVisibilitySaved={onVisibilitySaved} initialMode={route.mode} initialRole={route.role} manualUpgradesEnabled={demo} />
            )}
            {route.name === 'account' && notifications.available && canChat && (
              <NotificationSettings {...notifications} t={t} />
            )}
            {route.name === 'account' && !isStaff && legalPages.length > 0 && (
              <View style={styles.legal}>
                {legalPages.map(({ label, url }) => (
                  <Pressable key={label} accessibilityRole="link" onPress={() => void Linking.openURL(url).catch(() => {})}>
                    <Text style={styles.legalLink}>{t(label)}</Text>
                  </Pressable>
                ))}
              </View>
            )}
            {localeMenu && <Pressable accessibilityElementsHidden importantForAccessibility="no" accessible={false} onPress={() => setLocaleMenu(false)} style={styles.scrim} />}
          </View>
          {compact && showNav && <TabBar selected={selected} navigate={navigate} t={t} compact unread={unread} chatOpen={chatOpen} showJobs={!isStaff} />}
          {Platform.OS === 'web' && canChat && (
            <WebChat {...shared} session={session} onRequireAccount={requireAccount}
              mode={webChat.mode} onModeChange={(mode) => setWebChat((current) => ({ ...current, mode }))}
              conversationId={webChat.id} selectionRevision={webChat.revision} bottomInset={compact ? 58 : 0} />
          )}
          {notice && canChat && <MessageNotice t={t} top={compact ? 66 : 77} onOpen={() => openChat(notice)} onDismiss={() => setNotice(undefined)} />}
        </SafeAreaView>
      </RulesProvider>
    </LiveProvider>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <Shell />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  header: { position: 'relative', zIndex: 20, backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.line },
  headerContent: { width: '100%', maxWidth: contentWidth + 48, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 69, paddingHorizontal: 24, gap: 12 },
  headerCompact: { minHeight: 58, paddingHorizontal: 16 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  brandIcon: { width: 35, height: 35, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  brandWord: { color: colors.ink, fontSize: 24, fontWeight: '800', letterSpacing: -1 },
  brandAccent: { color: colors.primary },
  desktopTabs: { flexDirection: 'row', gap: 3, alignItems: 'center' },
  desktopTab: { minHeight: 39, borderRadius: 8, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 6 },
  desktopActive: { backgroundColor: colors.blueTint },
  navIcon: { position: 'relative' },
  unreadBadge: { position: 'absolute', right: -7, top: -7, minWidth: 15, height: 15, borderRadius: 9, paddingHorizontal: 2, alignItems: 'center', justifyContent: 'center', backgroundColor: '#C42143', borderWidth: 1, borderColor: 'white' },
  unreadText: { color: 'white', fontSize: 9, fontWeight: '800', lineHeight: 11 },
  sessionWarning: { alignSelf: 'center', color: colors.red, textAlign: 'center', fontWeight: '600', paddingHorizontal: 16, paddingTop: 12 },
  desktopTabText: { fontSize: 13, color: colors.muted, fontWeight: '600' },
  mobileTabs: { flexDirection: 'row', minHeight: 56, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: 'white', paddingHorizontal: 6 },
  mobileTab: { flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center', gap: 3, paddingVertical: 6, paddingHorizontal: 2 },
  mobileActive: { backgroundColor: colors.blueTint },
  mobileTabText: { fontSize: 10, color: colors.muted, fontWeight: '600' },
  tabTextActive: { fontWeight: '800', color: colors.primary },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8, position: 'relative', zIndex: 24 },
  demo: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 20, backgroundColor: '#F1F4FA' },
  demoDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#7E8CA7' },
  demoText: { color: colors.muted, fontSize: 11, fontWeight: '700' },
  languageButton: { flexDirection: 'row', minHeight: 40, justifyContent: 'center', alignItems: 'center', gap: 6, borderColor: colors.line, borderWidth: 1, paddingHorizontal: 9, borderRadius: 8 },
  localeTag: { color: colors.ink, fontSize: 12, fontWeight: '700' },
  loginButton: { flexDirection: 'row', minHeight: 40, justifyContent: 'center', alignItems: 'center', gap: 6, paddingHorizontal: 12, backgroundColor: colors.primary, borderRadius: 8 },
  loginText: { color: 'white', fontSize: 13, fontWeight: '800' },
  sessionText: { color: colors.primary, fontSize: 13, fontWeight: '800' },
  localeMenu: { backgroundColor: 'white', position: 'absolute', right: 0, top: 48, zIndex: 26, width: 185, borderRadius: 10, borderWidth: 1, borderColor: colors.line, shadowColor: colors.navy, shadowOpacity: 0.15, shadowRadius: 13, shadowOffset: { width: 0, height: 5 }, elevation: 10, padding: 4 },
  localeOption: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 40, borderRadius: 6, paddingHorizontal: 9, gap: 5 },
  localeName: { flexShrink: 1, color: colors.ink, fontSize: 13, fontWeight: '600' },
  localeCurrent: { color: colors.primary, fontWeight: '800' },
  pressed: { backgroundColor: colors.blueTint },
  main: { flex: 1, backgroundColor: colors.canvas },
  returnButton: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 16, gap: 6 },
  scrim: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 20 },
  legal: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 14, padding: 12, backgroundColor: colors.canvas },
  legalLink: { color: colors.primary, fontSize: 12, fontWeight: '700' },
  deletionIntro: { width: '100%', maxWidth: 600, alignSelf: 'center', paddingHorizontal: 20, paddingVertical: 14 },
  deletionTitle: { color: colors.ink, fontWeight: '800', fontSize: 21 },
  deletionText: { color: colors.muted, marginTop: 4, lineHeight: 21 },
  welcome: { flex: 1, backgroundColor: colors.navy, justifyContent: 'flex-end' },
  welcomeContent: { padding: 24, paddingBottom: 30, alignSelf: 'center', width: '100%', maxWidth: 500 },
  welcomeTitle: { fontSize: 39, lineHeight: 42, letterSpacing: -1.2, color: 'white', fontWeight: '800' },
  welcomeAccent: { color: '#A1B6FF' },
  welcomeCopy: { marginTop: 12, color: '#DFE7F7', fontSize: 15, lineHeight: 22 },
  welcomeAction: { marginTop: 21, minHeight: 48, backgroundColor: colors.primary, borderRadius: 11, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8 },
  welcomeSignIn: { minHeight: 47, justifyContent: 'center', alignItems: 'center' },
});
