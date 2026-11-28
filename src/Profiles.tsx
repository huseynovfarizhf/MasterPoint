import { useEffect, useState } from 'react'
import {
  ActivityIndicator, Image, Linking, Pressable, ScrollView, StyleSheet, Text, View,
} from 'react-native'
import {
  ArrowLeft, ArrowRight, BriefcaseBusiness, CheckCircle2, Flag, ImageIcon, LockKeyhole,
  MapPin, MessageCircle, Phone, Star, Wrench,
} from 'lucide-react-native'
import { api, ApiError, imageUri, type Catalog, type Professional, type Project, type Review, type Session } from './api'
import { availabilityColors, categoryName } from './discovery'
import { useLiveRevision } from './live'
import { colors, type T } from './theme'
import { ReportForm, ReviewForm } from './ProfilesForms'

type ScreenProps = {
  id: string
  session: Session | null
  catalog: Catalog
  t: T
  locale: string
  onBack: () => void
  onRequireAccount: () => void
}

type ProfileProps = ScreenProps & {
  onProject: (id: string) => void
  onChat: (id: string) => void
}

type Tab = 'about' | 'work' | 'reviews'
type Contacts = { phone?: string | null; whatsapp?: string | null }
type ProjectResponse = { project: Project; reviews: Review[] }
const availabilityLabels = {
  online: 'profileAvailabilityOnline',
  offline: 'status.offline',
  away: 'profileAvailabilityAway',
  busy: 'profileAvailabilityBusy',
} as const

function useDetails<T>(path: string) {
  const [result, setResult] = useState<{ path: string; value?: T; error: boolean }>()
  const [revision, setRevision] = useState(0)
  const liveRevision = useLiveRevision()

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    async function load() {
      try {
        const value = await api<T>(path, { signal: controller.signal })
        if (active) setResult({ path, value, error: false })
      } catch (error) {
        if (active) setResult((previous) => previous?.path === path && previous.value && !(error instanceof ApiError && error.status === 404)
          ? previous
          : { path, error: true })
      }
    }

    void load()
    return () => {
      active = false
      controller.abort()
    }
  }, [path, revision, liveRevision])

  return { value: result?.path === path ? result.value : undefined,
    error: result?.path === path && result.error, refresh: () => setRevision((value) => value + 1) }
}

function locationName(catalog: Catalog, cityId?: string | null, localityId?: string | null) {
  const city = catalog.cities.find((item) => item.id === cityId)
  return [city?.name, city?.localities.find((item) => item.id === localityId)?.name].filter(Boolean).join(', ')
}

function profileName(profile: Pick<Professional, 'firstName' | 'lastName'>) {
  return [profile.firstName, profile.lastName].filter(Boolean).join(' ')
}

function number(locale: string, value: number) {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)
}

function money(locale: string, value: number) {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'AZN' }).format(value)
}

function date(locale: string, value: string) {
  const parsed = new Date(value)
  return Number.isNaN(parsed.valueOf()) ? '' : new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(parsed)
}

export function ProfessionalScreen(props: ProfileProps) {
  const { id, session, catalog, t, locale, onBack, onProject, onRequireAccount, onChat } = props
  const path = '/professionals/' + encodeURIComponent(id)
  const { value: professional, error, refresh } = useDetails<Professional>(path)
  const [tab, setTab] = useState<Tab>('about')
  const [showReport, setShowReport] = useState(false)
  const [reported, setReported] = useState(false)
  const [contactPrompt, setContactPrompt] = useState(false)
  const [contactError, setContactError] = useState('')
  const [contactPending, setContactPending] = useState(false)
  const [contactMethods, setContactMethods] = useState<{ key: string; phone: boolean; whatsapp: boolean }>()
  const token = session?.user.role === 'customer' && session.user.status === 'approved' ? session.token : undefined

  useEffect(() => {
    setTab('about')
    setShowReport(false)
    setReported(false)
    setContactPrompt(false)
    setContactError('')
  }, [id])

  useEffect(() => {
    if (!token) return
    const controller = new AbortController()
    api<Contacts>(path + '/contact', { token, signal: controller.signal }).then((numbers) => {
      if (!controller.signal.aborted) {
        setContactMethods({ key: id + token, phone: !!numbers.phone, whatsapp: !!numbers.whatsapp })
      }
    }).catch(() => {})
    return () => controller.abort()
  }, [path, id, token])

  if (!professional) return <DetailFallback t={t} onBack={onBack} error={error}
    message={t('profileNotFound')} onRetry={refresh} />

  const projects = professional.projects ?? []
  const reviews = professional.reviews ?? []
  const city = locationName(catalog, professional.cityId, professional.localityId)
  const category = categoryName(professional.categoryId, catalog, t)
  const price = professional.price == null ? t('profileNegotiable') : t('profilePriceFrom', { price: money(locale, professional.price) })
  const cover = professional.cover || projects.find((item) => item.images.length)?.images[0]
  const availabilityState = professional.effectiveAvailability === 'away' ? 'away' : professional.availability
  const availability = availabilityColors[availabilityState]
  const methods = token && contactMethods?.key === id + token ? contactMethods : undefined

  async function contact(method: 'phone' | 'whatsapp' | 'chat') {
    if (contactPending) return
    setContactError('')
    if (!token) { setContactPrompt(true); return }
    setContactPending(true)
    try {
      if (method === 'chat') {
        const { id: conversationId } = await api<{ id: string }>('/chat', {
          method: 'POST', token, body: { professionalId: id },
        })
        onChat(conversationId)
        return
      }

      const numbers = await api<Contacts>(path + '/contact', { token })
      const contactNumber = numbers[method]
      if (!contactNumber) {
        setContactMethods({ key: id + token, phone: !!numbers.phone, whatsapp: !!numbers.whatsapp })
        setContactError('profileNoPhone')
        return
      }

      const target = method === 'phone' ? 'tel:' + contactNumber.replace(/[^\d+]/g, '')
        : 'https://wa.me/' + contactNumber.replace(/\D/g, '')
      await Linking.openURL(target)
    } catch {
      setContactError(method === 'chat' ? 'errorGeneric' : 'profileUnableToOpen')
    } finally {
      setContactPending(false)
    }
  }

  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
      <View style={styles.toolbar}>
        <BackButton t={t} onBack={onBack} />
        <Pressable accessibilityRole="button" onPress={() => { setShowReport(!showReport); setReported(false) }} style={styles.toolbarAction}>
          <Flag size={15} color={colors.muted} />
          <Text style={styles.toolbarText}>{t('profileReport')}</Text>
        </Pressable>
      </View>
      {showReport && <ReportForm id={id} targetType="professional" t={t} session={session}
        onClose={() => setShowReport(false)} onSuccess={() => { setShowReport(false); setReported(true) }} />}
      {reported && <Notice text={t('profileReportSuccess')} />}

      <View style={styles.identityCard}>
        {cover
          ? <Image style={styles.cover} resizeMode="cover" source={{ uri: imageUri(cover) }} />
          : <View style={[styles.cover, styles.coverPlaceholder]}><Wrench size={54} color={colors.blueTint} /></View>}
        <View style={styles.identityContent}>
          <View style={styles.avatar}>
            {professional.avatar
              ? <Image style={styles.avatarImage} source={{ uri: imageUri(professional.avatar) }} />
              : <Text style={styles.avatarInitials}>{(professional.firstName[0] ?? '') + (professional.lastName[0] ?? '')}</Text>}
            <View style={[styles.avatarDot, { backgroundColor: professional.online ? colors.green : colors.muted }]} />
          </View>
          <View style={styles.identityStatus}>
            <View style={[styles.availability, { backgroundColor: availability.background }]}>
              <View style={[styles.dot, { backgroundColor: availability.dot }]} />
              <Text style={[styles.availabilityText, { color: availability.ink }]}>{t(availabilityLabels[availabilityState])}</Text>
            </View>
            <Text style={styles.smallMuted}>{t(professional.online ? 'profilePresenceOnline' : 'profilePresenceOffline')}</Text>
          </View>
          <Text accessibilityRole="header" style={styles.heroTitle}>{profileName(professional)}</Text>
          {!!category && <Text style={styles.category}>{category}</Text>}
          <View style={styles.metaRow}>
            {!!city && <View style={styles.metaItem}>
              <MapPin size={15} color={colors.muted} />
              <Text style={styles.smallMuted}>{city}</Text>
            </View>}
            <View style={styles.metaItem}>
              <Star size={16} fill={professional.rating == null ? 'transparent' : colors.amber} color={colors.amber} />
              <Text style={styles.metaText}>{professional.rating == null ? t('profileUnrated') : number(locale, professional.rating)}</Text>
              {professional.rating != null && <Text style={styles.smallMuted}>{t('profileReviewCount', { count: professional.reviewCount })}</Text>}
            </View>
          </View>
          <View style={styles.contactPanel}>
            <Text style={styles.price}>{price}</Text>
            <View style={styles.actions}>
              {!token && <Action label={t('profileContact')} icon={LockKeyhole} onPress={() => setContactPrompt(!contactPrompt)} />}
              {!!methods?.phone && <Action label={t('profileCall')} icon={Phone} onPress={() => void contact('phone')} disabled={contactPending} />}
              {!!methods?.whatsapp && <Action label={t('profileWhatsapp')} icon={MessageCircle} onPress={() => void contact('whatsapp')} disabled={contactPending} />}
              {!!token && <Action label={t('profileChat')} icon={MessageCircle} onPress={() => void contact('chat')} primary disabled={contactPending} />}
            </View>
            {contactPrompt && !token && (
              <View style={styles.contactPrompt}>
                <Text style={styles.smallMuted}>{t(session ? 'profileApprovalPrompt' : 'profileContactPrompt')}</Text>
                {!session && <Action label={t('signIn')} icon={ArrowRight} onPress={onRequireAccount} primary />}
              </View>
            )}
            {!!contactError && <Text accessibilityRole="alert" style={styles.error}>{t(contactError)}</Text>}
          </View>
        </View>
      </View>

      <View accessibilityRole="tablist" style={styles.tabs}>
        {(['about', 'work', 'reviews'] as const).map((item) => (
          <Pressable accessibilityRole="tab" accessibilityState={{ selected: tab === item }} key={item}
            style={[styles.tab, tab === item && styles.activeTab]} onPress={() => setTab(item)}>
            <Text style={[styles.tabText, tab === item && styles.activeTabText]}>
              {t({ about: 'profileAbout', work: 'profileWork', reviews: 'profileReviews' }[item])}
            </Text>
          </Pressable>
        ))}
      </View>
      {tab === 'about' && (
        <>
          <View style={styles.panel}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>{t('profileAboutTitle')}</Text>
            <Text style={styles.body}>{professional.bio}</Text>
          </View>
          <View style={styles.panel}>
            <View style={styles.metaItem}>
              <BriefcaseBusiness size={18} color={colors.primary} />
              <Text accessibilityRole="header" style={styles.sectionTitle}>{t('profileServicesTitle')}</Text>
            </View>
            {!!category && <Text style={styles.body}>{category}</Text>}
            <Text style={styles.price}>{price}</Text>
          </View>
          {!!projects.length && <WorkList t={t} projects={projects.slice(0, 2)} onProject={onProject}
            onViewAll={projects.length > 2 ? () => setTab('work') : undefined} />}
        </>
      )}
      {tab === 'work' && <WorkList t={t} projects={projects} onProject={onProject} />}
      {tab === 'reviews' && <ReviewList t={t} locale={locale} catalog={catalog} reviews={reviews} session={session} />}
    </ScrollView>
  )
}

export function ProjectScreen({ id, session, catalog, t, locale, onBack }: ScreenProps) {
  const { value, error, refresh } = useDetails<ProjectResponse>('/projects/' + encodeURIComponent(id))
  const [photo, setPhoto] = useState(0)
  const [form, setForm] = useState<'review' | 'report'>()
  const [notice, setNotice] = useState('')
  const canReview = !session || (session.user.role === 'customer' && session.user.status === 'approved')

  useEffect(() => { setPhoto(0); setForm(undefined); setNotice('') }, [id])

  if (!value) return <DetailFallback t={t} onBack={onBack} error={error} message={t('profileProjectNotFound')} onRetry={refresh} />
  const { project, reviews } = value
  const { images } = project
  const selectedPhoto = Math.min(photo, Math.max(images.length - 1, 0))
  const selectedImage = images[selectedPhoto]

  function complete(next: string) {
    setForm(undefined)
    setNotice(next)
    refresh()
  }

  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
      <View style={styles.toolbar}>
        <BackButton t={t} onBack={onBack} />
        <Pressable accessibilityRole="button" onPress={() => { setForm(form === 'report' ? undefined : 'report'); setNotice('') }} style={styles.toolbarAction}>
          <Flag size={15} color={colors.muted} />
          <Text style={styles.toolbarText}>{t('profileReport')}</Text>
        </Pressable>
      </View>
      {form === 'report' && <ReportForm id={id} targetType="project" t={t} session={session}
        onClose={() => setForm(undefined)} onSuccess={() => complete('profileReportSuccess')} />}
      {notice === 'profileReportSuccess' && <Notice text={t(notice)} />}
      <View style={styles.gallery}>
        {selectedImage ? (
          <>
            <Image style={styles.projectPhoto} resizeMode="cover" source={{ uri: imageUri(selectedImage) }}
              accessibilityLabel={t('profilePhotoOf', { current: selectedPhoto + 1, total: images.length })} accessible />
            {images.length > 1 && (
              <View style={styles.thumbnailRow}>
                {images.map((uri, index) => (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('profilePhotoOf', { current: index + 1, total: images.length })}
                    accessibilityState={{ selected: selectedPhoto === index }}
                    onPress={() => setPhoto(index)}
                    style={[styles.thumbnail, selectedPhoto === index && styles.activeThumbnail]}
                    key={uri + index}
                  >
                    <Image source={{ uri: imageUri(uri) }} resizeMode="cover" style={styles.thumbnailImage} />
                  </Pressable>
                ))}
              </View>
            )}
          </>
        ) : (
          <View style={[styles.projectPhoto, styles.coverPlaceholder]}>
            <ImageIcon size={34} color={colors.blueTint} />
            <Text style={styles.emptyPhotoText}>{t('profileImageUnavailable')}</Text>
          </View>
        )}
      </View>
      <View style={styles.panel}>
        <Text accessibilityRole="header" style={styles.heroTitle}>{project.title}</Text>
        <Text accessibilityRole="header" style={styles.sectionTitle}>{t('profileProjectAbout')}</Text>
        <Text style={styles.body}>{project.description}</Text>
      </View>
      {notice === 'profileReviewSuccess' && <Notice text={t(notice)} />}
      {canReview ? (
        form === 'review'
          ? <ReviewForm id={id} catalog={catalog} t={t} session={session}
            onClose={() => setForm(undefined)} onSuccess={() => complete('profileReviewSuccess')} />
          : <View style={styles.reviewCta}>
            <Action label={t('profileReviewTitle')} icon={Star} onPress={() => { setForm('review'); setNotice('') }} primary />
          </View>
      ) : <Text style={styles.smallMuted}>{t('profileReviewBlocked')}</Text>}
      <ReviewList t={t} locale={locale} catalog={catalog} reviews={reviews} session={session} />
    </ScrollView>
  )
}

function Action({ label, icon: Icon, onPress, primary, disabled }: {
  label: string
  icon: typeof Phone
  onPress: () => void
  primary?: boolean
  disabled?: boolean
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
      onPress={onPress} style={[styles.action, primary && styles.actionPrimary, disabled && styles.disabled]}>
      <Icon size={16} color={primary ? '#fff' : colors.primary} />
      <Text style={[styles.actionLabel, primary && styles.actionLabelPrimary]}>{label}</Text>
    </Pressable>
  )
}

function BackButton({ t, onBack }: { t: T; onBack: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={t('back')} onPress={onBack} style={styles.toolbarAction}>
      <ArrowLeft size={19} color={colors.ink} />
      <Text style={styles.toolbarText}>{t('back')}</Text>
    </Pressable>
  )
}

function Notice({ text }: { text: string }) {
  return (
    <View style={styles.notice} accessibilityLiveRegion="polite">
      <CheckCircle2 size={18} color={colors.green} />
      <Text style={styles.noticeText}>{text}</Text>
    </View>
  )
}

function DetailFallback({ t, onBack, error, message, onRetry }: {
  t: T
  onBack: () => void
  error: boolean
  message: string
  onRetry: () => void
}) {
  return (
    <View style={styles.page}>
      <View style={styles.toolbar}><BackButton t={t} onBack={onBack} /></View>
      <View style={[styles.panel, styles.fallback]} accessibilityLiveRegion="polite">
        {error ? <>
          <Text style={styles.body}>{message}</Text>
          <Action label={t('profileTryAgain')} icon={ArrowRight} onPress={onRetry} />
        </> : <>
          <ActivityIndicator color={colors.primary} />
          <Text style={styles.body}>{t('loading')}</Text>
        </>}
      </View>
    </View>
  )
}

function WorkList({ t, projects, onProject, onViewAll }: {
  t: T
  projects: Project[]
  onProject: (id: string) => void
  onViewAll?: () => void
}) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>{t('profilePortfolioTitle')}</Text>
        {onViewAll && <Pressable accessibilityRole="button" onPress={onViewAll} style={styles.toolbarAction}>
          <Text style={styles.link}>{t('profileViewAll')}</Text>
          <ArrowRight size={16} color={colors.primary} />
        </Pressable>}
      </View>
      {projects.length === 0
        ? <View style={styles.panel}><Text style={styles.smallMuted}>{t('profileNoProjects')}</Text></View>
        : <View style={styles.workGrid}>
          {projects.map((project) => (
            <Pressable key={project.id} accessibilityRole="button" onPress={() => onProject(project.id)} style={styles.workCard}>
              {project.images[0]
                ? <Image style={styles.workImage} source={{ uri: imageUri(project.images[0]) }} resizeMode="cover" />
                : <View style={[styles.workImage, styles.coverPlaceholder]}><ImageIcon size={27} color={colors.blueTint} /></View>}
              <View style={styles.workCaption}>
                <Text style={styles.workTitle} numberOfLines={2}>{project.title}</Text>
                <Text style={styles.smallMuted} numberOfLines={2}>{project.description}</Text>
              </View>
            </Pressable>
          ))}
        </View>}
    </View>
  )
}

function ReviewList({ t, locale, catalog, reviews, session }: {
  t: T
  locale: string
  catalog: Catalog
  reviews: Review[]
  session: Session | null
}) {
  const [reporting, setReporting] = useState<string>()
  const [reported, setReported] = useState<string>()
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>{t('profileReviews')}</Text>
      {!reviews.length && <View style={styles.panel}><Text style={styles.smallMuted}>{t('profileNoReviews')}</Text></View>}
      {reviews.map((review) => {
        const place = locationName(catalog, review.cityId, review.localityId)
        return (
          <View key={review.id} style={styles.panel}>
            <View style={styles.reviewHeader}>
              <View style={styles.reviewIdentity}>
                <Text style={styles.workTitle}>{profileName(review)}</Text>
                <Text style={styles.smallMuted}>{[t(review.guest ? 'profileGuestReview' : 'profileCustomerReview'), place, date(locale, review.createdAt)].filter(Boolean).join(' · ')}</Text>
              </View>
              {review.rating != null && (
                <View style={styles.metaItem} accessibilityLabel={t('profileStarLabel', { count: review.rating })} accessible>
                  <Star size={16} color={colors.amber} fill={colors.amber} />
                  <Text style={styles.metaText}>{number(locale, review.rating)}</Text>
                </View>
              )}
            </View>
            {!!review.comment && <Text style={styles.body}>{review.comment}</Text>}
            {reporting === review.id ? (
              <ReportForm id={review.id} targetType="review" t={t} session={session}
                onClose={() => setReporting(undefined)}
                onSuccess={() => { setReporting(undefined); setReported(review.id) }} />
            ) : reported === review.id ? (
              <Notice text={t('profileReportSuccess')} />
            ) : (!session || session.user.status === 'approved') && (
              <Pressable accessibilityRole="button" onPress={() => setReporting(review.id)}
                style={[styles.toolbarAction, styles.reviewReport]}>
                <Flag size={13} color={colors.muted} />
                <Text style={styles.toolbarText}>{t('profileReport')}</Text>
              </Pressable>
            )}
          </View>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  page: { width: '100%', maxWidth: 840, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 44, gap: 15 },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  toolbarAction: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44, paddingHorizontal: 3 },
  toolbarText: { color: colors.muted, fontSize: 13, fontWeight: '700' },
  identityCard: { backgroundColor: colors.surface, borderRadius: 22, borderWidth: 1, borderColor: colors.line, overflow: 'hidden' },
  cover: { width: '100%', height: 155 },
  coverPlaceholder: { backgroundColor: colors.navy, alignItems: 'center', justifyContent: 'center', gap: 10 },
  identityContent: { paddingHorizontal: 17, paddingBottom: 17, gap: 8 },
  identityStatus: { alignSelf: 'flex-end', alignItems: 'flex-end', gap: 4, minHeight: 48, marginTop: 10 },
  avatar: { width: 76, height: 76, borderRadius: 38, backgroundColor: colors.blueTint, justifyContent: 'center', alignItems: 'center',
    borderWidth: 4, borderColor: colors.surface, position: 'absolute', left: 16, top: -32 },
  avatarImage: { width: 68, height: 68, borderRadius: 34 },
  avatarInitials: { fontSize: 25, color: colors.primary, fontWeight: '800' },
  avatarDot: { width: 16, height: 16, position: 'absolute', right: 0, bottom: 1, borderRadius: 8, borderWidth: 2, borderColor: colors.surface },
  availability: { borderRadius: 20, paddingHorizontal: 8, minHeight: 24, gap: 5, flexDirection: 'row', alignItems: 'center' },
  availabilityText: { color: colors.ink, fontWeight: '700', fontSize: 11 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  heroTitle: { color: colors.ink, fontSize: 29, fontWeight: '800', letterSpacing: -0.7, lineHeight: 35 },
  category: { color: colors.primary, fontSize: 15, fontWeight: '700' },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, rowGap: 7 },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  metaText: { color: colors.ink, fontWeight: '800', fontSize: 13 },
  smallMuted: { color: colors.muted, fontSize: 13, lineHeight: 19, flexShrink: 1 },
  contactPanel: { borderTopColor: colors.line, borderTopWidth: 1, marginTop: 5, paddingTop: 10, gap: 11 },
  contactPrompt: { borderRadius: 12, backgroundColor: colors.canvas, padding: 12, gap: 9 },
  price: { fontSize: 16, fontWeight: '800', color: colors.ink },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  action: { minHeight: 44, paddingVertical: 8, paddingHorizontal: 13, borderColor: colors.line, borderWidth: 1, gap: 7,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', borderRadius: 11, alignSelf: 'flex-start' },
  actionPrimary: { backgroundColor: colors.primary, borderColor: colors.primary },
  actionLabel: { fontSize: 13, fontWeight: '800', color: colors.primary, flexShrink: 1 },
  actionLabelPrimary: { color: '#fff' },
  disabled: { opacity: 0.55 },
  error: { fontSize: 13, lineHeight: 19, color: colors.red },
  tabs: { backgroundColor: colors.surface, borderRadius: 13, borderWidth: 1, borderColor: colors.line, padding: 4, flexDirection: 'row', gap: 4 },
  tab: { alignItems: 'center', justifyContent: 'center', flex: 1, minHeight: 43, borderRadius: 9, paddingVertical: 6, paddingHorizontal: 4 },
  tabText: { color: colors.muted, fontSize: 13, fontWeight: '700', textAlign: 'center' },
  activeTab: { backgroundColor: colors.blueTint },
  activeTabText: { color: colors.primary },
  panel: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, borderRadius: 17, padding: 15, gap: 8 },
  section: { gap: 10 },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  sectionTitle: { color: colors.ink, fontWeight: '800', fontSize: 18, letterSpacing: -0.2, flexShrink: 1 },
  body: { color: colors.ink, fontSize: 14, lineHeight: 22 },
  link: { color: colors.primary, fontSize: 13, fontWeight: '800' },
  workGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  workCard: { flexGrow: 1, flexShrink: 1, flexBasis: 144, borderRadius: 15, overflow: 'hidden',
    borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  workImage: { width: '100%', height: 110 },
  workCaption: { padding: 10, gap: 4 },
  workTitle: { color: colors.ink, lineHeight: 19, fontSize: 14, fontWeight: '800' },
  gallery: { borderRadius: 20, overflow: 'hidden', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  projectPhoto: { width: '100%', aspectRatio: 1.45, maxHeight: 410 },
  emptyPhotoText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  thumbnailRow: { padding: 9, gap: 7, flexDirection: 'row' },
  thumbnail: { width: 47, height: 47, borderRadius: 9, overflow: 'hidden', borderWidth: 2, borderColor: colors.line },
  activeThumbnail: { borderColor: colors.primary },
  thumbnailImage: { width: '100%', height: '100%' },
  notice: { backgroundColor: colors.canvas, borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 12,
    flexDirection: 'row', alignItems: 'center', gap: 7 },
  noticeText: { color: colors.ink, fontSize: 14, flexShrink: 1 },
  reviewCta: { alignItems: 'flex-start' },
  reviewHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 },
  reviewIdentity: { flex: 1, gap: 3 },
  reviewReport: { alignSelf: 'flex-start' },
  fallback: { alignItems: 'center', minHeight: 130, justifyContent: 'center' },
})
