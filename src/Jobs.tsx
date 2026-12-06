import { useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import {
  ArrowLeft, ArrowRight, CalendarClock, ClipboardList, ImagePlus, MapPin, MessageCircle, Plus, RefreshCw, Star, Wrench, X,
} from 'lucide-react-native';
import { api, ApiError, imageUri, type Catalog, type Session } from './api';
import { categoryName } from './discovery';
import type { Locale } from './i18n';
import {
  budgetLabel, emptyJobDraft, formatPrice, jobArea, jobError, parsePrice, timingLabel, timingOptions,
  type Job, type JobDetail, type JobDraft, type JobQuote, type JobTiming,
} from './jobsApi';
import { ProfileSelect } from './ProfilesForms';
import { colors, type T } from './theme';

type SharedProps = { catalog: Catalog; locale: Locale; t: T };
type JobsProps = SharedProps & {
  session: Session | null;
  screen: 'create' | 'jobs';
  draft: JobDraft;
  onDraftChange: Dispatch<SetStateAction<JobDraft>>;
  jobId?: string;
  onViewJob: (id?: string) => void;
  onCreate: () => void;
  onBack: () => void;
  onSignIn: () => void;
  onPosted: (id: string) => void;
  onOpenChat: (professionalId: string) => Promise<void>;
  onProfile: (professionalId: string) => void;
};

const photoLimit = 3;
const photoBytes = 3 * 1024 * 1024;
const pixelLimit = 20_000_000;

export function Jobs(props: JobsProps) {
  const { session, screen, t, onSignIn, onCreate } = props;
  const account = session?.user;
  const eligible = account?.status === 'approved' && (account.role === 'customer' || account.role === 'professional');
  if (screen === 'create') {
    return <JobRequest key={session?.token ?? 'guest'} {...props} />;
  }
  if (eligible && session) {
    return props.jobId
      ? <JobPage key={session.token + ':' + props.jobId} {...props} session={session} id={props.jobId} />
      : <JobList key={session.token} {...props} session={session} />;
  }
  const message = account ? account.role === 'customer' ? 'jobs.approvalPrompt' : 'jobs.customerOnly' : 'jobs.guestEmpty';
  return (
    <Page>
      <Text accessibilityRole="header" style={styles.title}>{t('jobs.myJobs')}</Text>
      <View style={styles.empty}>
        <ClipboardList color={colors.primary} size={30} />
        <Text style={styles.body}>{t(message)}</Text>
        <View style={styles.actions}>
          {!account && <Button label={t('account.signIn')} onPress={onSignIn} />}
          {(!account || account.role === 'customer') && <Button label={t('jobs.postJob')} onPress={onCreate} secondary={!account} />}
        </View>
      </View>
    </Page>
  );
}

function JobRequest({ catalog, locale, t, session, draft, onDraftChange, onBack, onSignIn, onPosted }: JobsProps) {
  const [reviewing, setReviewing] = useState(Boolean(draft.clientRequestId));
  const [busy, setBusy] = useState<'photo' | 'post' | null>(null);
  const [error, setError] = useState('');
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);
  const cities = catalog.cities;
  const city = cities.find(({ id }) => id === draft.cityId);
  const categories = catalog.categories.map((option) => ({ ...option, name: categoryName(option.id, catalog, t) }));
  const role = session?.user.role;
  const approved = role === 'customer' && session?.user.status === 'approved';

  function edit(changes: Partial<JobDraft>) {
    setError('');
    onDraftChange((current) => ({ ...current, ...changes, clientRequestId: undefined }));
  }

  async function addPhoto() {
    if (operation.current || draft.photos.length >= photoLimit) return;
    const request = new AbortController();
    operation.current = request;
    setBusy('photo');
    setError('');
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'], base64: true, quality: 0.75, exif: false,
      });
      const asset = result.assets?.[0];
      if (!asset) return;
      if (Platform.OS === 'web' && asset.uri.startsWith('blob:')) URL.revokeObjectURL(asset.uri);
      if (request.signal.aborted) return;
      const { base64, width, height } = asset;
      const mime = base64?.startsWith('/9j/') ? 'jpeg' : base64?.startsWith('iVBOR') ? 'png'
        : base64?.startsWith('UklGR') ? 'webp' : null;
      const padding = base64?.endsWith('==') ? 2 : base64?.endsWith('=') ? 1 : 0;
      if (!base64 || !mime || Math.floor(base64.length * 0.75) - padding > photoBytes || width * height > pixelLimit) {
        setError(t('jobs.photoError'));
        return;
      }
      const uri = `data:image/${mime};base64,${base64}`;
      onDraftChange((current) => current.photos.length === photoLimit || current.photos.includes(uri) ? current
        : { ...current, photos: [...current.photos, uri], clientRequestId: undefined });
    } catch {
      if (!request.signal.aborted) setError(t('jobs.photoError'));
    } finally {
      if (!request.signal.aborted) {
        operation.current = null;
        setBusy(null);
      }
    }
  }

  function review() {
    if (operation.current) return;
    if (!draft.categoryId || !draft.cityId || !draft.description.trim()) {
      setError(t('jobs.invalidForm'));
      return;
    }
    const min = parsePrice(draft.budgetMin);
    const max = parsePrice(draft.budgetMax);
    if (Number.isNaN(min) || Number.isNaN(max) || (min != null && max != null && min > max)) {
      setError(t('jobs.invalidBudget'));
      return;
    }
    const requestId = draft.clientRequestId ?? (globalThis.crypto?.randomUUID?.()
      ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
    onDraftChange((current) => ({ ...current, clientRequestId: requestId }));
    setError('');
    setReviewing(true);
  }

  async function postRequest() {
    if (!session || !approved || operation.current || !draft.clientRequestId) return;
    const request = new AbortController();
    operation.current = request;
    setBusy('post');
    setError('');
    try {
      const result = await api<Job>('/jobs', {
        method: 'POST', token: session.token, signal: request.signal,
        body: {
          categoryId: draft.categoryId,
          cityId: draft.cityId,
          localityId: draft.localityId || null,
          description: draft.description.trim(),
          timing: draft.timing,
          budgetMin: parsePrice(draft.budgetMin),
          budgetMax: parsePrice(draft.budgetMax),
          photos: draft.photos,
          clientRequestId: draft.clientRequestId,
        },
      });
      if (request.signal.aborted) return;
      onDraftChange(emptyJobDraft);
      onPosted(result.id);
    } catch (failure) {
      if (!request.signal.aborted) setError(jobError(failure, t, 'jobs.saveError'));
    } finally {
      if (!request.signal.aborted) {
        operation.current = null;
        setBusy(null);
      }
    }
  }

  return (
    <Page narrow>
      <Back label={t('back')} onPress={onBack} />
      <Text accessibilityRole="header" style={styles.title}>{t(reviewing ? 'jobs.reviewTitle' : 'jobs.formTitle')}</Text>
      {role && role !== 'customer' ? (
        <View style={styles.card}><Text style={styles.body}>{t('jobs.customerOnly')}</Text></View>
      ) : reviewing ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{categoryName(draft.categoryId, catalog, t)}</Text>
          <Text style={styles.description}>{draft.description.trim()}</Text>
          <JobMeta catalog={catalog} locale={locale} t={t} value={{
            ...draft, budgetMin: parsePrice(draft.budgetMin), budgetMax: parsePrice(draft.budgetMax),
          }} />
          {draft.photos.length > 0 && <PhotoStrip photos={draft.photos} />}
          <Text style={styles.muted}>{t('jobs.privacy')}</Text>
          {!approved && <Text style={styles.body}>{t(session ? 'jobs.approvalPrompt' : 'jobs.loginPrompt')}</Text>}
          <Feedback message={error} />
          <View style={styles.actions}>
            <Button label={t('jobs.edit')} onPress={() => { setError(''); setReviewing(false); }} secondary disabled={Boolean(busy)} />
            {approved && <Button label={t('jobs.send')} onPress={postRequest} busy={busy === 'post'} />}
            {!approved && <Button label={t(session ? 'nav.account' : 'account.signIn')} onPress={onSignIn} />}
          </View>
        </View>
      ) : (
        <View style={styles.card}>
          <ProfileSelect label={t('jobs.service')} placeholder={t('jobs.selectService')}
            value={draft.categoryId} options={categories} onSelect={(categoryId) => edit({ categoryId })} />
          <Field label={t('jobs.description')} placeholder={t('jobs.descriptionPlaceholder')}
            value={draft.description} onChangeText={(description) => edit({ description })} maxLength={1200} multiline />
          <View style={styles.field}>
            <Text style={styles.label}>{t('jobs.photos')}</Text>
            <PhotoStrip photos={draft.photos} removeLabel={t('jobs.photoRemove')}
              onRemove={(index) => edit({ photos: draft.photos.filter((_, position) => index !== position) })}
              addLabel={t('jobs.addPhoto')} onAdd={draft.photos.length < photoLimit ? addPhoto : undefined} busy={busy === 'photo'} />
            <Text style={styles.muted}>{t('jobs.photoHint')}</Text>
          </View>
          <ProfileSelect label={t('jobs.area')} placeholder={t('jobs.selectCity')}
            value={draft.cityId} options={cities} onSelect={(cityId) => edit({ cityId, localityId: '' })} />
          {city && city.localities.length > 0 && (
            <ProfileSelect label={t('jobs.selectDistrict')} placeholder={t('jobs.selectDistrict')}
              value={draft.localityId} options={city.localities} onSelect={(localityId) => edit({ localityId })} />
          )}
          <View style={styles.field}>
            <Text style={styles.label}>{t('jobs.timing')}</Text>
            <View style={styles.chips}>
              {timingOptions(t).map(({ id, name }) => (
                <TimingChoice key={id} id={id} label={name} active={draft.timing === id} onSelect={(timing) => edit({ timing })} />
              ))}
            </View>
          </View>
          <View style={styles.field}>
            <Text style={styles.label}>{t('jobs.budget')}</Text>
            <View style={styles.fieldRow}>
              <Field label={t('jobs.minBudget')} value={draft.budgetMin} maxLength={11} decimal onChangeText={(budgetMin) => edit({ budgetMin })} />
              <Field label={t('jobs.maxBudget')} value={draft.budgetMax} maxLength={11} decimal onChangeText={(budgetMax) => edit({ budgetMax })} />
            </View>
          </View>
          <Text style={styles.muted}>{t('jobs.privacy')}</Text>
          <Feedback message={error} />
          <Button label={t('jobs.review')} onPress={review} disabled={Boolean(busy)} />
        </View>
      )}
    </Page>
  );
}

type AuthorizedProps = JobsProps & { session: Session };

function JobList({ t, locale, catalog, session, onCreate, onViewJob }: AuthorizedProps) {
  const [items, setItems] = useState<Job[]>();
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const isCustomer = session.user.role === 'customer';

  useEffect(() => {
    const request = new AbortController();
    setLoadError(false);
    void api<{ items: Job[] }>('/jobs', { token: session.token, signal: request.signal }).then(({ items: next }) => {
      if (!request.signal.aborted) setItems(next);
    }).catch((error: unknown) => {
      if (request.signal.aborted) return;
      if (accessLost(error)) setItems(undefined);
      setLoadError(true);
    });
    return () => request.abort();
  }, [attempt, session.token]);

  const refresh = () => setAttempt((value) => value + 1);
  return (
    <Page>
      <View style={styles.pageHeading}>
        <Text accessibilityRole="header" style={styles.title}>{t(isCustomer ? 'jobs.myJobs' : 'jobs.matchingJobs')}</Text>
        <View style={styles.actions}>
          <IconButton accessibilityLabel={t('jobs.refresh')} onPress={refresh}><RefreshCw size={19} color={colors.primary} /></IconButton>
          {isCustomer && <Button label={t('jobs.postJob')} onPress={onCreate} icon={<Plus size={18} color="white" />} />}
        </View>
      </View>
      {loadError && <LoadError t={t} retry={refresh} />}
      {!items && !loadError && <ActivityIndicator color={colors.primary} />}
      {items?.length === 0 && !loadError && (
        <View style={styles.empty}>
          <ClipboardList color={colors.primary} size={30} />
          <Text style={styles.body}>{t(isCustomer ? 'jobs.customerEmpty' : 'jobs.professionalEmpty')}</Text>
        </View>
      )}
      {items?.map((job) => (
        <Pressable key={job.id} accessibilityRole="button" onPress={() => onViewJob(job.id)}
          style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
          <View style={styles.rowBetween}>
            <Text style={styles.category}>{categoryName(job.categoryId, catalog, t)}</Text>
            {job.status === 'closed' && <Text style={styles.muted}>{t('jobs.requestClosed')}</Text>}
          </View>
          <Text numberOfLines={2} style={styles.cardTitle}>{job.description}</Text>
          <JobMeta catalog={catalog} locale={locale} t={t} value={job} />
          <View style={styles.rowBetween}>
            <Text style={styles.link}>{t(isCustomer ? 'jobs.viewQuotes' : 'jobs.requestDetails')}</Text>
            <View style={styles.inline}>
              {isCustomer && <Text style={styles.muted}>{t('jobs.quoteCount', { count: job.quoteCount })}</Text>}
              <ArrowRight size={18} color={colors.primary} />
            </View>
          </View>
        </Pressable>
      ))}
    </Page>
  );
}

function JobPage({ id, catalog, locale, t, session, onViewJob, onOpenChat, onProfile }: AuthorizedProps & { id: string }) {
  const [detail, setDetail] = useState<JobDetail>();
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [action, setAction] = useState<string>();
  const [error, setError] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  const actionLock = useRef(false);
  const version = useRef(0);
  const isCustomer = session.user.role === 'customer';

  useEffect(() => {
    const request = new AbortController();
    const observed = version.current;
    setLoadError(false);
    void api<JobDetail>('/jobs/' + id, { token: session.token, signal: request.signal }).then((next) => {
      if (!request.signal.aborted && observed === version.current) setDetail(next);
    }).catch((error: unknown) => {
      if (request.signal.aborted || observed !== version.current) return;
      if (accessLost(error)) setDetail(undefined);
      setLoadError(true);
    });
    return () => request.abort();
  }, [attempt, id, session.token]);

  const refresh = () => setAttempt((value) => value + 1);
  async function runAction(name: string, run: () => Promise<void>) {
    if (actionLock.current) return;
    actionLock.current = true;
    setAction(name);
    setError('');
    try {
      await run();
    } catch (failure) {
      setError(jobError(failure, t, 'jobs.saveError'));
    } finally {
      actionLock.current = false;
      setAction(undefined);
    }
  }

  const closeRequest = () => runAction('close', async () => {
    const closed = await api<Job>('/jobs/' + id, { token: session.token, method: 'PATCH', body: { status: 'closed' } });
    version.current += 1;
    setDetail((current) => current && { ...current, ...closed });
    setConfirmClose(false);
  });

  return (
    <Page>
      <View style={styles.rowBetween}>
        <Back label={t('back')} onPress={() => onViewJob()} />
        <IconButton accessibilityLabel={t('jobs.refresh')} onPress={refresh}><RefreshCw size={19} color={colors.primary} /></IconButton>
      </View>
      <Text accessibilityRole="header" style={styles.title}>{t(isCustomer ? 'jobs.quotes' : 'jobs.requestDetails')}</Text>
      {loadError && <LoadError t={t} retry={refresh} />}
      {!detail && !loadError && <ActivityIndicator color={colors.primary} />}
      {detail && (
        <>
          <View style={styles.card}>
            <View style={styles.rowBetween}>
              <Text style={styles.category}>{categoryName(detail.categoryId, catalog, t)}</Text>
              {detail.status === 'closed' && <Text style={styles.muted}>{t('jobs.requestClosed')}</Text>}
            </View>
            <Text style={styles.cardTitle}>{detail.description}</Text>
            <JobMeta catalog={catalog} locale={locale} t={t} value={detail} />
            {detail.photos.length > 0 && (<>
              <PhotoStrip photos={detail.photos} />
              <Text style={styles.muted}>{t('jobs.privatePhotos')}</Text>
            </>)}
          </View>
          {isCustomer ? (
            <>
              {!detail.quotes.length && <View style={styles.empty}><Text style={styles.body}>{t('jobs.noQuotes')}</Text></View>}
              <View style={styles.quoteGrid}>
                {detail.quotes.map((quote) => (
                  <QuoteCard key={quote.professionalId} quote={quote} locale={locale} t={t}
                    action={action} onChat={() => runAction(quote.professionalId, () => onOpenChat(quote.professionalId))}
                    onProfile={() => onProfile(quote.professionalId)} />
                ))}
              </View>
              {detail.status === 'open' && (
                confirmClose
                  ? <View style={styles.card}>
                    <Text style={styles.body}>{t('jobs.closeConfirm')}</Text>
                    <View style={styles.actions}>
                      <Button label={t('cancel')} secondary onPress={() => setConfirmClose(false)} disabled={Boolean(action)} />
                      <Button label={t('jobs.closeRequest')} onPress={closeRequest} busy={action === 'close'} />
                    </View>
                  </View>
                  : <View style={styles.actions}>
                    <Button label={t('jobs.closeRequest')} secondary onPress={() => setConfirmClose(true)} disabled={Boolean(action)} />
                  </View>
              )}
              <Feedback message={error} />
            </>
          ) : detail.status === 'open' && (
            <QuoteForm quote={detail.quotes[0]} session={session} id={id} t={t} onSaved={(quote) => {
              version.current += 1;
              setDetail((current) => current && { ...current, quotes: [quote] });
            }} />
          )}
        </>
      )}
    </Page>
  );
}

function QuoteCard({ quote, locale, t, action, onChat, onProfile }: {
  quote: JobQuote; locale: Locale; t: T; action?: string; onChat: () => void; onProfile: () => void;
}) {
  return (
    <View style={[styles.card, styles.quoteCard]}>
      <View style={styles.quoteTop}>
        {quote.avatar
          ? <Image source={{ uri: imageUri(quote.avatar) }} style={styles.avatar} />
          : <View style={[styles.avatar, styles.avatarFallback]}><Text style={styles.avatarLetters}>{quote.firstName[0]}{quote.lastName[0]}</Text></View>}
        <View style={styles.quoteDetails}>
          <Text style={styles.quoteName}>{quote.firstName} {quote.lastName}</Text>
          {quote.rating != null && (
            <View style={styles.inline}>
              <Star size={14} color={colors.amber} fill={colors.amber} />
              <Text style={styles.muted}>{new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(quote.rating)} ({quote.reviewCount})</Text>
            </View>
          )}
          <Text style={styles.price}>{formatPrice(quote.price, locale)}</Text>
        </View>
      </View>
      <DetailLine icon={<CalendarClock size={17} color={colors.muted} />} text={quote.availability} />
      <DetailLine icon={<Wrench size={17} color={colors.muted} />} text={quote.scope} />
      <View style={styles.actions}>
        <Button label={t('jobs.viewProfile')} secondary onPress={onProfile} disabled={Boolean(action)} />
        <Button label={t('jobs.openChat')} onPress={onChat} busy={action === quote.professionalId}
          disabled={Boolean(action && action !== quote.professionalId)} icon={<MessageCircle size={16} color="white" />} />
      </View>
    </View>
  );
}

function QuoteForm({ id, session, quote, t, onSaved }: {
  id: string; session: Session; quote?: JobQuote; t: T; onSaved: (quote: JobQuote) => void;
}) {
  const [price, setPrice] = useState(quote?.price.toString() ?? '');
  const [availability, setAvailability] = useState(quote?.availability ?? '');
  const [scope, setScope] = useState(quote?.scope ?? '');
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const requestRef = useRef<AbortController | null>(null);

  useEffect(() => () => requestRef.current?.abort(), []);

  async function submit() {
    if (requestRef.current) return;
    const amount = parsePrice(price);
    setError('');
    setNotice('');
    if (amount === null || Number.isNaN(amount) || !availability.trim() || !scope.trim()) {
      setError(t('jobs.invalidQuote'));
      return;
    }
    const request = new AbortController();
    requestRef.current = request;
    setPending(true);
    try {
      const saved = await api<JobQuote>('/jobs/' + id + '/quote', {
        token: session.token, method: 'PUT', signal: request.signal,
        body: { price: amount, availability: availability.trim(), scope: scope.trim() },
      });
      if (!request.signal.aborted) {
        onSaved(saved);
        setNotice(t('jobs.quoteSaved'));
      }
    } catch (failure) {
      if (!request.signal.aborted) setError(jobError(failure, t, 'jobs.saveError'));
    } finally {
      if (!request.signal.aborted) {
        setPending(false);
        requestRef.current = null;
      }
    }
  }

  const changed = (setter: (next: string) => void) => (value: string) => {
    setNotice('');
    setError('');
    setter(value);
  };

  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.cardTitle}>{t(quote ? 'jobs.updateQuote' : 'jobs.sendQuote')}</Text>
      <View style={styles.fieldRow}>
        <Field label={t('jobs.price')} decimal maxLength={11} value={price} onChangeText={changed(setPrice)} />
        <Field label={t('jobs.availability')} placeholder={t('jobs.availabilityPlaceholder')}
          value={availability} maxLength={120} onChangeText={changed(setAvailability)} />
      </View>
      <Field label={t('jobs.scope')} placeholder={t('jobs.scopePlaceholder')} multiline
        value={scope} maxLength={500} onChangeText={changed(setScope)} />
      <Feedback message={error} />
      {notice && <Text accessibilityRole="alert" style={styles.success}>{notice}</Text>}
      <Button label={t(quote ? 'jobs.updateQuote' : 'jobs.sendQuote')} onPress={submit} busy={pending} />
    </View>
  );
}

function JobMeta({ value, catalog, locale, t }: SharedProps & {
  value: Pick<Job, 'cityId' | 'localityId' | 'timing' | 'budgetMin' | 'budgetMax'>;
}) {
  const area = jobArea(catalog, value.cityId, value.localityId);
  return (
    <View style={styles.meta}>
      {area && <DetailLine icon={<MapPin size={16} color={colors.muted} />} text={area} />}
      <DetailLine icon={<CalendarClock size={16} color={colors.muted} />} text={timingLabel(value.timing, t)} />
      <Text style={styles.muted}>{budgetLabel(value.budgetMin, value.budgetMax, locale, t)}</Text>
    </View>
  );
}

function DetailLine({ icon, text }: { icon: ReactNode; text: string }) {
  return <View style={styles.detailLine}>{icon}<Text style={styles.detailText}>{text}</Text></View>;
}

function PhotoStrip({ photos, removeLabel, addLabel, onRemove, onAdd, busy }: {
  photos: string[]; removeLabel?: string; addLabel?: string; onRemove?: (index: number) => void;
  onAdd?: () => void; busy?: boolean;
}) {
  return (
    <View style={styles.photos}>
      {photos.map((photo, index) => (
        <View key={index} style={styles.thumb}>
          <Image source={{ uri: imageUri(photo) }} style={styles.photo} resizeMode="cover" />
          {onRemove && (
            <Pressable accessibilityRole="button" accessibilityLabel={removeLabel} hitSlop={6} onPress={() => onRemove(index)}
              style={styles.removePhoto}><X size={16} color={colors.ink} /></Pressable>
          )}
        </View>
      ))}
      {onAdd && (
        <Pressable accessibilityRole="button" accessibilityLabel={addLabel} disabled={busy} onPress={onAdd}
          style={({ pressed }) => [styles.thumb, styles.photoAdd, (pressed || busy) && styles.pressed]}>
          {busy ? <ActivityIndicator color={colors.primary} /> : <ImagePlus size={23} color={colors.primary} />}
          <Text style={styles.photoLabel}>{addLabel}</Text>
        </Pressable>
      )}
    </View>
  );
}

function Page({ children, narrow }: { children: ReactNode; narrow?: boolean }) {
  return (
    <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.page, narrow && styles.narrow]}>
      {children}
    </ScrollView>
  );
}

function Back({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress}
      style={({ pressed }) => [styles.back, pressed && styles.pressed]}>
      <ArrowLeft size={18} color={colors.ink} /><Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}

function Button({ label, onPress, secondary, disabled, busy, icon }: {
  label: string; onPress: () => void; secondary?: boolean; disabled?: boolean; busy?: boolean; icon?: ReactNode;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy} onPress={onPress} style={({ pressed }) => [
        styles.button, secondary && styles.secondary, (pressed || disabled || busy) && styles.pressed,
      ]}>
      {busy ? <ActivityIndicator color={secondary ? colors.primary : 'white'} /> : icon}
      <Text style={[styles.buttonText, secondary && styles.secondaryText]}>{label}</Text>
    </Pressable>
  );
}

function IconButton({ accessibilityLabel, onPress, children }: {
  accessibilityLabel: string; onPress: () => void; children: ReactNode;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress}
      style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}>{children}</Pressable>
  );
}

function TimingChoice({ id, label, active, onSelect }: {
  id: JobTiming; label: string; active: boolean; onSelect: (value: JobTiming) => void;
}) {
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: active }} onPress={() => onSelect(id)}
      style={({ pressed }) => [styles.chip, active && styles.selectedChip, pressed && styles.pressed]}>
      <Text style={[styles.label, active && styles.selectedChipText]}>{label}</Text>
    </Pressable>
  );
}

function Field({ label, value, onChangeText, placeholder, maxLength, multiline, decimal }: {
  label: string; value: string; onChangeText: (value: string) => void; placeholder?: string; maxLength?: number;
  multiline?: boolean; decimal?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} placeholder={placeholder}
        placeholderTextColor={colors.muted} maxLength={maxLength} multiline={multiline} inputMode={decimal ? 'decimal' : 'text'}
        style={[styles.input, multiline && styles.multiline]} />
    </View>
  );
}

function Feedback({ message }: { message: string }) {
  return message ? <Text accessibilityRole="alert" style={styles.error}>{message}</Text> : null;
}

function LoadError({ t, retry }: { t: T; retry: () => void }) {
  return (
    <View style={styles.card}>
      <Feedback message={t('jobs.loadError')} />
      <Button label={t('retry')} onPress={retry} secondary />
    </View>
  );
}

function accessLost(error: unknown) {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: colors.canvas },
  page: { width: '100%', maxWidth: 940, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 24, paddingBottom: 38, gap: 18 },
  narrow: { maxWidth: 690 },
  pageHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 },
  title: { color: colors.ink, fontSize: 34, fontWeight: '800', letterSpacing: -1.15, flexShrink: 1 },
  card: { backgroundColor: colors.surface, borderRadius: 19, padding: 18, gap: 14, borderWidth: 1, borderColor: colors.line },
  cardTitle: { color: colors.ink, fontWeight: '700', fontSize: 22, lineHeight: 28 },
  body: { color: colors.ink, fontSize: 15, lineHeight: 22 },
  description: { color: colors.ink, fontSize: 17, lineHeight: 25 },
  empty: { backgroundColor: colors.surface, padding: 28, gap: 14, alignItems: 'flex-start', borderRadius: 19, borderWidth: 1, borderColor: colors.line },
  label: { color: colors.ink, fontSize: 14, fontWeight: '600' },
  category: { color: colors.primary, fontSize: 14, fontWeight: '700', flexShrink: 1 },
  field: { gap: 7 },
  fieldRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  input: { minWidth: 120, minHeight: 46, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10, borderWidth: 1,
    borderColor: colors.line, color: colors.ink, fontSize: 15, backgroundColor: colors.surface },
  multiline: { minHeight: 93, textAlignVertical: 'top' },
  muted: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  detailLine: { flexDirection: 'row', alignItems: 'flex-start', gap: 7, flexShrink: 1 },
  detailText: { color: colors.ink, fontSize: 14, lineHeight: 19, flexShrink: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  meta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  back: { flexDirection: 'row', gap: 8, alignItems: 'center', minHeight: 44, alignSelf: 'flex-start' },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 15, paddingVertical: 10,
    gap: 7, borderRadius: 11, backgroundColor: colors.primary, borderWidth: 1, borderColor: colors.primary, minHeight: 46 },
  buttonText: { fontSize: 15, fontWeight: '700', color: 'white', textAlign: 'center', flexShrink: 1 },
  secondary: { backgroundColor: colors.surface, borderColor: colors.line },
  secondaryText: { color: colors.primary },
  pressed: { opacity: 0.65 },
  iconButton: { width: 44, height: 44, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface,
    borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, paddingHorizontal: 11, paddingVertical: 8, justifyContent: 'center', borderWidth: 1, borderColor: colors.line, borderRadius: 10 },
  selectedChip: { backgroundColor: colors.blueTint, borderColor: colors.primary },
  selectedChipText: { color: colors.primary },
  photos: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  thumb: { width: 93, height: 93, borderRadius: 11, backgroundColor: colors.canvas },
  photo: { width: '100%', height: '100%', borderRadius: 11 },
  photoAdd: { borderStyle: 'dashed', borderColor: colors.muted, borderWidth: 1, alignItems: 'center', justifyContent: 'center', gap: 4, padding: 5 },
  photoLabel: { color: colors.primary, fontWeight: '600', fontSize: 12, textAlign: 'center' },
  removePhoto: { position: 'absolute', top: 4, right: 4, width: 28, height: 28, padding: 6,
    borderRadius: 14, backgroundColor: colors.surface },
  quoteGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  quoteCard: { flexBasis: 310, flexGrow: 1, flexShrink: 1 },
  quoteTop: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  quoteDetails: { flex: 1, gap: 5 },
  quoteName: { color: colors.ink, fontWeight: '700', fontSize: 17 },
  avatar: { height: 67, width: 67, borderRadius: 11 },
  avatarFallback: { backgroundColor: colors.blueTint, justifyContent: 'center', alignItems: 'center' },
  avatarLetters: { color: colors.primary, fontWeight: '700', fontSize: 21 },
  price: { color: colors.ink, fontWeight: '800', fontSize: 29, letterSpacing: -0.6 },
  link: { color: colors.primary, fontWeight: '700', fontSize: 14, flexShrink: 1 },
  error: { color: colors.red, fontSize: 14, lineHeight: 20 },
  success: { color: colors.green, fontSize: 14, lineHeight: 20 },
});
