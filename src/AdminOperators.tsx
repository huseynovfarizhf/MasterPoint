import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Check, Plus } from 'lucide-react-native';
import { api, ApiError, type OperatorPermission } from './api';
import { colors, type T } from './theme';

type Operator = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  permissions: OperatorPermission[];
  status: 'approved' | 'blocked';
  createdAt: string;
};

type Draft = {
  id?: string;
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  permissions: OperatorPermission[];
};

const permissionNames: Record<OperatorPermission, string> = {
  'registration.view': 'adminOperatorViewRegistrations',
  'registration.decide': 'adminOperatorDecideRegistrations',
  'complaints.view': 'adminOperatorViewComplaints',
  'complaints.decide': 'adminOperatorDecideComplaints',
};
const permissions = Object.keys(permissionNames) as OperatorPermission[];
const emptyDraft: Draft = { firstName: '', lastName: '', email: '', password: '', permissions: [] };
const pairs = [
  ['registration.view', 'registration.decide'],
  ['complaints.view', 'complaints.decide'],
] as const;

function togglePermission(active: OperatorPermission[], permission: OperatorPermission) {
  const pair = pairs.find(values => values.some(value => value === permission));
  if (!pair) return active;
  const [view, decide] = pair;
  if (active.includes(permission)) {
    return active.filter(value => value !== permission && (permission !== view || value !== decide));
  }
  return permission === decide && !active.includes(view)
    ? [...active, view, decide]
    : [...active, permission];
}

function Control({ label, onPress, variant, disabled = false }: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'danger';
  disabled?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        variant === 'primary' && styles.primary,
        variant === 'danger' && styles.danger,
        (pressed || disabled) && styles.dimmed,
      ]}>
      <Text style={[styles.buttonText, variant === 'primary' && styles.white, variant === 'danger' && styles.dangerText]}>
        {label}
      </Text>
    </Pressable>
  );
}

export function AdminOperators({ token, t, liveRevision }: { token: string; t: T; liveRevision: number }) {
  const [items, setItems] = useState<Operator[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removal, setRemoval] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    api<{ operators: Operator[] }>('/admin/operators', { token, signal: controller.signal }).then(response => {
      if (controller.signal.aborted) return;
      setItems(response.operators);
      setLoadFailed(false);
    }).catch(() => {
      if (!controller.signal.aborted) setLoadFailed(true);
    });
    return () => controller.abort();
  }, [liveRevision, reload, token]);

  const edit = (value: Draft | null) => {
    setDraft(value);
    setRemoval(null);
    setError('');
    setMessage('');
  };

  const submit = async () => {
    if (!draft || busy) return;
    const { id, firstName, lastName, email, password, permissions: assigned } = draft;
    if (!id && (!firstName.trim() || !lastName.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || password.length < 14)) {
      setError('adminOperatorRequired');
      return;
    }
    if (!assigned.length) {
      setError('adminOperatorPermissionRequired');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const { operator } = id
        ? await api<{ operator: Operator }>('/admin/operators/' + encodeURIComponent(id), {
            method: 'PATCH', body: { permissions: assigned }, token,
          })
        : await api<{ operator: Operator }>('/admin/operators', {
            method: 'POST', body: { firstName: firstName.trim(), lastName: lastName.trim(), email: email.trim(), password, permissions: assigned }, token,
          });
      setItems(current => id ? (current ?? []).map(item => item.id === id ? operator : item) : [operator, ...(current ?? [])]);
      edit(null);
      setMessage(id ? 'adminOperatorSaved' : 'adminOperatorCreated');
      setReload(value => value + 1);
    } catch (failure) {
      const duplicate = failure instanceof ApiError && ['identifier_in_use', 'email_in_use'].includes(failure.code);
      setError(duplicate ? 'adminOperatorEmailUsed' : 'adminOperatorActionFailed');
    } finally {
      setBusy(false);
    }
  };

  const setStatus = async (operator: Operator, status: 'approved' | 'blocked') => {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const response = await api<{ operator: Operator }>('/admin/operators/' + encodeURIComponent(operator.id), {
        method: 'PATCH', body: { status }, token,
      });
      setItems(current => current?.map(item => item.id === operator.id ? response.operator : item) ?? null);
      setMessage('adminOperatorSaved');
      setReload(value => value + 1);
    } catch {
      setError('adminOperatorActionFailed');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api('/admin/operators/' + encodeURIComponent(id), { method: 'DELETE', token });
      setItems(current => current?.filter(item => item.id !== id) ?? null);
      setRemoval(null);
      setMessage('adminOperatorRevoked');
      setReload(value => value + 1);
    } catch {
      setError('adminOperatorActionFailed');
    } finally {
      setBusy(false);
    }
  };

  const editor = draft && (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.title}>
        {t(draft.id ? 'adminOperatorEdit' : 'adminOperatorCreate')}
      </Text>
      {!draft.id && (
        <View style={styles.panel}>
          <View style={styles.fieldRow}>
            <Field editable={!busy} value={draft.firstName} label={t('firstName')} maxLength={70} autoComplete="given-name"
              onChangeText={value => setDraft({ ...draft, firstName: value })} />
            <Field editable={!busy} value={draft.lastName} label={t('lastName')} maxLength={70} autoComplete="family-name"
              onChangeText={value => setDraft({ ...draft, lastName: value })} />
          </View>
          <Field editable={!busy} value={draft.email} label={t('account.email')} maxLength={254} autoComplete="email"
            keyboardType="email-address" autoCapitalize="none"
            onChangeText={value => setDraft({ ...draft, email: value })} />
          <Field editable={!busy} value={draft.password} label={t('adminOperatorPassword')} maxLength={160} autoComplete="new-password"
            secureTextEntry onChangeText={value => setDraft({ ...draft, password: value })} />
          <Text style={styles.meta}>{t('adminOperatorPasswordHelp', { count: 14 })}</Text>
        </View>
      )}
      <Text style={styles.label}>{t('adminOperatorPermissions')}</Text>
      <View style={styles.permissions}>
        {permissions.map(permission => {
          const checked = draft.permissions.includes(permission);
          return (
            <Pressable key={permission} accessibilityRole="checkbox" accessibilityState={{ checked }}
              disabled={busy}
              onPress={() => setDraft({ ...draft, permissions: togglePermission(draft.permissions, permission) })}
              style={styles.permission}>
              <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
                {checked ? <Check color={colors.surface} size={14} /> : <Plus color={colors.muted} size={12} />}
              </View>
              <Text style={styles.body}>{t(permissionNames[permission])}</Text>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.row}>
        <Control label={t('adminCancel')} onPress={() => edit(null)} disabled={busy} />
        <Control label={t(draft.id ? 'adminOperatorSave' : 'adminOperatorCreate')} variant="primary"
          onPress={() => void submit()} disabled={busy} />
      </View>
    </View>
  );

  return (
    <View style={styles.panel}>
      <View style={styles.toolbar}>
        <Control label={t('adminOperatorAdd')} variant="primary" onPress={() => edit(emptyDraft)} disabled={busy || draft !== null} />
      </View>
      {message && <Text accessibilityLiveRegion="polite" style={styles.success}>{t(message)}</Text>}
      {error && <Text accessibilityRole="alert" style={styles.dangerText}>{t(error)}</Text>}
      {loadFailed ? (
        <View style={styles.row}>
          <Text accessibilityRole="alert" style={styles.dangerText}>{t('adminOperatorLoadFailed')}</Text>
          <Control label={t('adminRefresh')} onPress={() => setReload(value => value + 1)} />
        </View>
      ) : !items && <ActivityIndicator accessibilityLabel={t('adminLoading')} color={colors.primary} />}

      {!draft?.id && editor}

      {items?.length === 0 && <Text style={styles.meta}>{t('adminOperatorEmpty')}</Text>}
      {items?.map(operator => (
        <View key={operator.id} style={styles.card}>
          <View style={styles.recordHeader}>
            <View style={styles.recordName}>
              <Text style={styles.title}>{operator.firstName} {operator.lastName}</Text>
              <Text selectable style={styles.meta}>{operator.email}</Text>
            </View>
            <Text style={operator.status === 'approved' ? styles.success : styles.dangerText}>
              {t(operator.status === 'approved' ? 'adminStatusApproved' : 'adminStatusBlocked')}
            </Text>
          </View>
          <View style={styles.row}>
            {operator.permissions.map(permission => (
              <View style={styles.tag} key={permission}><Text style={styles.tagText}>{t(permissionNames[permission])}</Text></View>
            ))}
          </View>
          <View style={styles.row}>
            <Control label={t('adminOperatorEdit')} disabled={busy || draft !== null}
              onPress={() => edit({ id: operator.id, firstName: operator.firstName, lastName: operator.lastName, email: operator.email, password: '', permissions: operator.permissions })} />
            <Control label={t(operator.status === 'approved' ? 'adminOperatorDisable' : 'adminOperatorEnable')}
              disabled={busy} onPress={() => void setStatus(operator, operator.status === 'approved' ? 'blocked' : 'approved')} />
            <Control label={t('adminOperatorRevoke')} variant="danger" disabled={busy}
              onPress={() => { edit(null); setRemoval(operator.id); }} />
          </View>
          {draft?.id === operator.id && editor}
          {removal === operator.id && (
            <View style={styles.confirmation}>
              <Text style={styles.body}>{t('adminOperatorRevokeBody')}</Text>
              <View style={styles.row}>
                <Control label={t('adminCancel')} onPress={() => setRemoval(null)} disabled={busy} />
                <Control label={t('adminConfirmAction')} variant="danger" onPress={() => void revoke(operator.id)} disabled={busy} />
              </View>
            </View>
          )}
        </View>
      ))}
    </View>
  );
}

function Field({ label, ...props }: React.ComponentProps<typeof TextInput> & { label: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput {...props} accessibilityLabel={label} style={styles.input} />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: 12 },
  toolbar: { alignItems: 'flex-start' },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 7 },
  fieldRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  recordHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  recordName: { flex: 1, minWidth: 0, gap: 3 },
  card: { gap: 10, padding: 14, borderRadius: 13, borderWidth: 1, borderColor: colors.line },
  title: { color: colors.ink, fontSize: 16, fontWeight: '800' },
  meta: { color: colors.muted, fontSize: 13, lineHeight: 18 },
  field: { flexGrow: 1, flexBasis: 120, minWidth: 0, gap: 5 },
  label: { color: colors.ink, fontSize: 13, fontWeight: '700' },
  input: { minHeight: 43, borderWidth: 1, borderColor: colors.line, borderRadius: 9, backgroundColor: colors.canvas, paddingHorizontal: 11, color: colors.ink },
  permissions: { gap: 2 },
  permission: { minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 6 },
  checkbox: { width: 19, height: 19, borderRadius: 5, borderWidth: 1, borderColor: colors.line, justifyContent: 'center', alignItems: 'center' },
  checkboxChecked: { backgroundColor: colors.primary, borderColor: colors.primary },
  body: { color: colors.ink, fontSize: 14, lineHeight: 20, flexShrink: 1 },
  tag: { backgroundColor: colors.blueTint, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 5 },
  tagText: { color: colors.primary, fontSize: 12, fontWeight: '700' },
  confirmation: { padding: 10, borderRadius: 9, gap: 7, backgroundColor: colors.canvas },
  button: { minHeight: 42, justifyContent: 'center', borderRadius: 9, borderColor: colors.line, borderWidth: 1, paddingVertical: 8, paddingHorizontal: 12 },
  buttonText: { color: colors.ink, fontSize: 13, fontWeight: '800' },
  primary: { backgroundColor: colors.primary, borderColor: colors.primary },
  white: { color: colors.surface },
  danger: { borderColor: colors.red },
  dangerText: { color: colors.red, fontSize: 13, fontWeight: '700' },
  success: { color: colors.green, fontSize: 13, fontWeight: '700' },
  dimmed: { opacity: 0.62 },
});
