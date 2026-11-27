import { useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { Check, ChevronDown, Flag, Send, Star } from 'lucide-react-native'
import { api, ApiError, type Catalog, type Session } from './api'
import { colors, type T } from './theme'

type Option = { id: string; name: string }

export function ProfileSelect({ label, placeholder, value, options, onSelect }: {
  label: string
  placeholder: string
  value: string
  options: Option[]
  onSelect: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const selected = options.find((option) => option.id === value)

  return (
    <View style={formStyles.field}>
      <Text style={formStyles.label}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={formStyles.selector}
      >
        <Text style={selected ? formStyles.optionText : formStyles.muted}>{selected?.name || placeholder}</Text>
        <ChevronDown color={colors.muted} size={16} />
      </Pressable>
      {open && (
        <View style={formStyles.options}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: !value }}
            onPress={() => { onSelect(''); setOpen(false) }}
            style={formStyles.option}
          >
            <Text style={formStyles.muted}>{placeholder}</Text>
            {!value && <Check size={16} color={colors.primary} />}
          </Pressable>
          {options.map((option) => (
            <Pressable
              key={option.id}
              accessibilityRole="button"
              accessibilityState={{ selected: option.id === value }}
              onPress={() => { onSelect(option.id); setOpen(false) }}
              style={formStyles.option}
            >
              <Text style={formStyles.optionText}>{option.name}</Text>
              {option.id === value && <Check size={16} color={colors.primary} />}
            </Pressable>
          ))}
        </View>
      )}
    </View>
  )
}

type FormProps = { t: T; session: Session | null; onClose: () => void; onSuccess: () => void }

export function ReviewForm({ id, catalog, t, session, onClose, onSuccess }: FormProps & {
  id: string
  catalog: Catalog
}) {
  const [firstName, setFirstName] = useState(session?.user.firstName ?? '')
  const [lastName, setLastName] = useState(session?.user.lastName ?? '')
  const [cityId, setCityId] = useState('')
  const [localityId, setLocalityId] = useState('')
  const [rating, setRating] = useState<number | null>(null)
  const [comment, setComment] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const localities = catalog.cities.find((city) => city.id === cityId)?.localities ?? []

  async function submit() {
    if (pending) return
    if (!firstName.trim() || !lastName.trim()) { setError('profileNameRequired'); return }
    if (!cityId) { setError('profileCityRequired'); return }
    if (!rating && !comment.trim()) { setError('profileReviewRequired'); return }

    setPending(true)
    setError('')
    try {
      await api('/projects/' + encodeURIComponent(id) + '/reviews', {
        method: 'POST',
        token: session?.token,
        body: { firstName: firstName.trim(), lastName: lastName.trim(), cityId, localityId: localityId || undefined, rating, comment: comment.trim() },
      })
      onSuccess()
    } catch (error) {
      if (error instanceof ApiError && error.code === 'community_rules_required') setError('error.communityRulesRequired')
      else if (error instanceof ApiError && error.code === 'duplicate_review') setError('profileDuplicateReview')
      else if (error instanceof ApiError && error.status === 429) setError('profileRateLimited')
      else setError('errorGeneric')
    } finally {
      setPending(false)
    }
  }

  return (
    <View style={formStyles.panel}>
      <Text accessibilityRole="header" style={formStyles.title}>{t('profileReviewTitle')}</Text>
      <Text style={formStyles.muted}>{t('profileReviewIntro')}</Text>
      <View style={formStyles.nameRow}>
        <View style={formStyles.field}>
          <Text style={formStyles.label}>{t('firstName')}</Text>
          <TextInput accessibilityLabel={t('firstName')} autoComplete="given-name" value={firstName}
            onChangeText={setFirstName} maxLength={60} style={formStyles.input} />
        </View>
        <View style={formStyles.field}>
          <Text style={formStyles.label}>{t('lastName')}</Text>
          <TextInput accessibilityLabel={t('lastName')} autoComplete="family-name" value={lastName}
            onChangeText={setLastName} maxLength={60} style={formStyles.input} />
        </View>
      </View>
      <ProfileSelect label={t('city')} placeholder={t('profileSelectCity')} value={cityId}
        options={catalog.cities} onSelect={(next) => { setCityId(next); setLocalityId('') }} />
      {localities.length > 0 && <ProfileSelect key={cityId} label={t('district')} placeholder={t('profileSelectLocality')}
        value={localityId} options={localities} onSelect={setLocalityId} />}
      <Text style={formStyles.label}>{t('profileRating')}</Text>
      <View style={formStyles.stars}>
        {[1, 2, 3, 4, 5].map((value) => (
          <Pressable key={value} accessibilityRole="button" accessibilityLabel={t('profileStarLabel', { count: value })}
            accessibilityState={{ selected: rating === value }} style={formStyles.star} onPress={() => setRating(value)}>
            <Star size={24} color={rating && value <= rating ? colors.amber : colors.muted}
              fill={rating && value <= rating ? colors.amber : 'transparent'} />
          </Pressable>
        ))}
        {rating && <Pressable accessibilityRole="button" style={formStyles.cancel} onPress={() => setRating(null)}>
          <Text style={formStyles.cancelText}>{t('profileNoRating')}</Text>
        </Pressable>}
      </View>
      <View style={formStyles.field}>
        <Text style={formStyles.label}>{t('profileReviewComment')}</Text>
        <TextInput accessibilityLabel={t('profileReviewComment')} multiline textAlignVertical="top" value={comment}
          onChangeText={setComment} maxLength={1500} style={[formStyles.input, formStyles.multiline]} />
      </View>
      <FormActions t={t} onClose={onClose} onSubmit={submit} pending={pending} error={error} />
    </View>
  )
}

export function ReportForm({ id, targetType, t, session, onClose, onSuccess }: FormProps & {
  id: string
  targetType: 'professional' | 'project' | 'review'
}) {
  const [reason, setReason] = useState('')
  const [explanation, setExplanation] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const reasons = [
    { id: 'spam', name: t('profileReportSpam') },
    { id: 'abuse', name: t('profileReportAbuse') },
    { id: 'other', name: t('profileReportOther') },
  ]
  const titleKey = {
    professional: 'profileReportTitle',
    project: 'profileReportProjectTitle',
    review: 'profileReportReviewTitle',
  }[targetType]

  async function submit() {
    if (!reason || pending) return

    const category = reasons.find((option) => option.id === reason)?.name ?? reason
    const detail = [category, explanation.trim()].filter(Boolean).join('\n')
    setPending(true)
    setError('')
    try {
      await api('/reports', {
        method: 'POST',
        token: session?.token,
        body: { targetType, targetId: id, reason: detail },
      })
      onSuccess()
    } catch (error) {
      setError(error instanceof ApiError && error.status === 429 ? 'profileRateLimited' : 'errorGeneric')
    } finally {
      setPending(false)
    }
  }

  return (
    <View style={formStyles.panel}>
      <View style={formStyles.titleRow}>
        <Flag size={20} color={colors.primary} />
        <Text accessibilityRole="header" style={formStyles.title}>{t(titleKey)}</Text>
      </View>
      <Text style={formStyles.muted}>{t('profileReportIntro')}</Text>
      <ProfileSelect label={t('profileReportCategory')} placeholder={t('profileReportCategory')}
        value={reason} options={reasons} onSelect={setReason} />
      <View style={formStyles.field}>
        <Text style={formStyles.label}>{t('profileReportExplanation')}</Text>
        <TextInput accessibilityLabel={t('profileReportExplanation')} multiline value={explanation}
          onChangeText={setExplanation} maxLength={1350} textAlignVertical="top"
          style={[formStyles.input, formStyles.multiline]} />
      </View>
      <FormActions t={t} onClose={onClose} onSubmit={submit} pending={pending} unavailable={!reason} error={error} />
    </View>
  )
}

function FormActions({ t, onClose, onSubmit, pending, unavailable, error }: {
  t: T
  onClose: () => void
  onSubmit: () => void
  pending: boolean
  unavailable?: boolean
  error: string
}) {
  const disabled = pending || unavailable
  return (
    <>
      {!!error && <Text accessibilityRole="alert" style={formStyles.error}>{t(error)}</Text>}
      <View style={formStyles.actions}>
        <Pressable accessibilityRole="button" onPress={onClose} style={formStyles.cancel}>
          <Text style={formStyles.cancelText}>{t('cancel')}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={onSubmit}
          style={[formStyles.submit, disabled && formStyles.disabled]}
        >
          {pending ? <ActivityIndicator color="#fff" /> : <Send size={16} color="#fff" />}
          <Text style={formStyles.submitText}>{t('submit')}</Text>
        </Pressable>
      </View>
    </>
  )
}

const formStyles = StyleSheet.create({
  panel: { backgroundColor: colors.surface, borderRadius: 20, borderColor: colors.line, borderWidth: 1, padding: 18, gap: 13 },
  title: { color: colors.ink, fontSize: 20, fontWeight: '800', flexShrink: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  muted: { color: colors.muted, fontSize: 14, lineHeight: 21, flexShrink: 1 },
  label: { color: colors.ink, fontWeight: '700', fontSize: 13 },
  field: { gap: 6, flex: 1 },
  input: { minHeight: 46, paddingHorizontal: 12, paddingVertical: 10, color: colors.ink, backgroundColor: colors.canvas,
    borderRadius: 11, borderWidth: 1, borderColor: colors.line, fontSize: 15 },
  multiline: { minHeight: 92 },
  selector: { minHeight: 46, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 11, borderColor: colors.line,
    backgroundColor: colors.canvas, borderWidth: 1, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 },
  options: { borderRadius: 11, borderColor: colors.line, borderWidth: 1, backgroundColor: colors.surface, padding: 4 },
  option: { minHeight: 43, paddingHorizontal: 8, paddingVertical: 8, flexDirection: 'row', justifyContent: 'space-between',
    alignItems: 'center', gap: 6 },
  optionText: { color: colors.ink, fontSize: 14, flexShrink: 1 },
  nameRow: { flexDirection: 'row', gap: 10 },
  stars: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  star: { minWidth: 43, minHeight: 43, alignItems: 'center', justifyContent: 'center' },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8 },
  cancel: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 },
  cancelText: { color: colors.primary, fontSize: 14, fontWeight: '700' },
  submit: { minHeight: 44, borderRadius: 12, backgroundColor: colors.primary, flexDirection: 'row', gap: 8,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 8 },
  submitText: { color: '#fff', fontWeight: '800', fontSize: 14 },
  disabled: { opacity: 0.64 },
  error: { color: colors.red, lineHeight: 21, fontSize: 14 },
})
