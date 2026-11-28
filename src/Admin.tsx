import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import {
  BadgeCheck,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  CreditCard,
  Flag,
  LogOut,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  Users,
  X,
} from 'lucide-react-native';

import { api, ApiError, type Session } from './api';
import { AdminOperators } from './AdminOperators';
import type { Locale } from './i18n';
import { useLatestComplaint, useLiveRevision } from './live';
import { colors, type T } from './theme';

type Role = 'admin' | 'customer' | 'professional' | 'operator';
type AccountStatus = 'pending' | 'approved' | 'rejected' | 'blocked';
type PaymentStatus = 'pending' | 'approved' | 'rejected';
type ReportStatus = 'open' | 'resolved' | 'dismissed';
type ReviewStatus = 'published' | 'hidden';
type Status = AccountStatus | PaymentStatus | ReportStatus | ReviewStatus;

type UserRecord = {
  id: string;
  name: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  role: Role;
  status: AccountStatus;
  verified: boolean;
  createdAt: string;
  reviewCount: number;
  professionalId: string | null;
};
type ComplaintRecord = {
  id: string;
  targetType: string;
  targetId: string;
  targetLabel: string | null;
  targetProfessionalId?: string | null;
  reporterName: string | null;
  reason: string;
  status: ReportStatus;
  canBlockReportedAccount?: boolean;
  blockTargetName?: string | null;
  resolution: string | null;
  createdAt: string;
};
type PaymentRecord = {
  id: string;
  professionalId: string;
  professionalName: string;
  packageId: string;
  extraSlots: number;
  reference: string;
  status: PaymentStatus;
  reviewNote: string | null;
  createdAt: string;
};
type ReviewRecord = {
  id: string;
  projectId: string;
  projectTitle: string;
  firstName: string;
  lastName: string;
  authorUserId?: string | null;
  rating: number | null;
  comment: string | null;
  guest: boolean;
  status: ReviewStatus;
  createdAt: string;
};
type AuditRecord = {
  id: string;
  actorId: string;
  actorName: string | null;
  action: string;
  targetType: string;
  targetId: string;
  complaintId?: string | null;
  reason: string | null;
  createdAt: string;
};
type Dashboard = {
  users: UserRecord[];
  complaints: ComplaintRecord[];
  payments: PaymentRecord[];
  reviews: ReviewRecord[];
  audit: AuditRecord[];
  counts?: { pendingRegistrations: number; openComplaints: number; pendingUpgrades: number };
};
type Section = 'approvals' | 'users' | 'complaints' | 'payments' | 'reviews' | 'audit' | 'operators';
type Entity = Exclude<Section, 'approvals' | 'audit' | 'operators'>;
type Decision = {
  id: string;
  label: string;
  reasonRequired?: boolean;
  destructive?: boolean;
} & (
  | { entity: Entity; status: Status; kind?: never }
  | { entity: 'complaints'; kind: 'blockReportedAccount'; blockTargetName?: string | null }
);
type AdminProps = {
  session: Session;
  t: T;
  locale: Locale;
  onLogout: () => void;
  onProfile?: (id: string) => void;
};

const sections = [
  { id: 'approvals', label: 'adminApprovals', Icon: BadgeCheck },
  { id: 'users', label: 'adminUsers', Icon: Users },
  { id: 'complaints', label: 'adminComplaints', Icon: Flag },
  { id: 'payments', label: 'adminPackages', Icon: CreditCard },
  { id: 'reviews', label: 'adminReviews', Icon: Star },
  { id: 'operators', label: 'adminOperators', Icon: ShieldCheck },
  { id: 'audit', label: 'adminAudit', Icon: ClipboardList },
] as const;

const roleLabels: Record<Role, string> = {
  admin: 'adminRoleAdmin',
  customer: 'adminRoleCustomer',
  professional: 'adminRoleProfessional',
  operator: 'adminRoleOperator',
};
const statusLabels: Record<Status, string> = {
  approved: 'adminStatusApproved',
  blocked: 'adminStatusBlocked',
  dismissed: 'adminStatusDismissed',
  hidden: 'adminStatusHidden',
  open: 'adminStatusOpen',
  pending: 'adminStatusPending',
  published: 'adminStatusPublished',
  rejected: 'adminStatusRejected',
  resolved: 'adminStatusResolved',
};
const targetLabels: Record<string, string> = {
  account: 'adminAccount',
  user: 'adminAccount',
  professional: 'adminProfessional',
  project: 'adminProject',
  review: 'adminReview',
  complaint: 'adminComplaints',
  payment: 'adminPackages',
  report: 'adminComplaints',
  package: 'adminPackages',
  operator: 'adminRoleOperator',
  conversation: 'adminConversation',
  message: 'adminMessage',
};

const auditLabels: Record<string, string> = {
  'account.approved': 'adminApprove',
  'account.rejected': 'adminReject',
  'account.blocked': 'adminBlock',
  'account.unblocked': 'adminUnblock',
  'report.resolved': 'adminResolve',
  'report.dismissed': 'adminDismiss',
  'report.blocked': 'adminAuditComplaintBlocked',
  'package.approved': 'adminConfirmPayment',
  'package.rejected': 'adminReject',
  'review.published': 'adminRestore',
  'review.hidden': 'adminHide',
  'operator.created': 'adminOperatorAuditCreated',
  'operator.permissions_changed': 'adminOperatorAuditUpdated',
  'operator.disabled': 'adminOperatorAuditDisabled',
  'operator.enabled': 'adminOperatorAuditEnabled',
  'operator.removed': 'adminOperatorAuditRevoked',
  'registration.view': 'adminOperatorAuditViewRegistrations',
  'complaints.view': 'adminOperatorAuditViewComplaints',
};

function formatDate(value: string, locale: Locale) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function Pill({ status, t }: { status: Status; t: T }) {
  const tone = status === 'pending' || status === 'open'
    ? styles.warning
    : status === 'approved' || status === 'published' || status === 'resolved'
      ? styles.success
      : status === 'blocked' || status === 'rejected'
        ? styles.failure
        : styles.neutral;
  return (
    <View style={styles.pill}>
      <Text style={tone}>{t(statusLabels[status])}</Text>
    </View>
  );
}

function Button({ label, onPress, appearance = 'plain', disabled = false }: {
  label: string;
  onPress: () => void;
  appearance?: 'primary' | 'plain' | 'danger';
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        appearance === 'primary' && styles.buttonPrimary,
        appearance === 'danger' && styles.buttonDanger,
        (disabled || pressed) && styles.dimmed,
      ]}
    >
      <Text style={[
        styles.buttonText,
        appearance === 'primary' && styles.buttonPrimaryText,
        appearance === 'danger' && styles.buttonDangerText,
      ]}>
        {label}
      </Text>
    </Pressable>
  );
}

function FilterChip({ label, picked, onPress }: { label: string; picked: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: picked }}
      onPress={onPress}
      style={[styles.filterChip, picked && styles.filterChipPicked]}
    >
      <Text style={[styles.filterText, picked && styles.filterTextPicked]}>{label}</Text>
    </Pressable>
  );
}

function Detail({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return (
    <View style={styles.detail}>
      <Text style={styles.detailName}>{label}</Text>
      <Text selectable style={styles.body}>{value}</Text>
    </View>
  );
}

export function Admin({ session, t, locale, onLogout, onProfile }: AdminProps) {
  const { width } = useWindowDimensions();
  const compact = width < 760;
  const dashboardLayout = width >= 1024;
  const liveRevision = useLiveRevision('admin');
  const latestComplaint = useLatestComplaint();
  const previousComplaint = useRef(latestComplaint?.sequence);
  const previousRevision = useRef(liveRevision);
  const request = useRef<AbortController | null>(null);
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const seen = useRef<Set<string> | null>(null);
  const seenComplaints = useRef<Set<string> | null>(null);
  const fullAccess = session.user.role === 'admin';
  const permissions = session.user.permissions ?? [];
  const scope = session.user.role + ':' + permissions.join(',');
  const canViewRegistrations = fullAccess || permissions.includes('registration.view');
  const canViewComplaints = fullAccess || permissions.includes('complaints.view');
  const canApproveRegistrations = fullAccess || permissions.includes('registration.approve');
  const canBlockReportedAccount = fullAccess || permissions.includes('complaints.block');
  const allowedSections = sections.filter(({ id }) => fullAccess
    || (id === 'approvals' && canViewRegistrations)
    || (id === 'complaints' && canViewComplaints));
  const [data, setData] = useState<Dashboard | null>(null);
  const [selectedSection, setSection] = useState<Section>('approvals');
  const activeSection = allowedSections.find(item => item.id === selectedSection) ?? allowedSections[0];
  const section = activeSection?.id;
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [userSearch, setUserSearch] = useState('');
  const [role, setRole] = useState<Role | 'all'>('all');
  const [status, setStatus] = useState<AccountStatus | 'all'>('all');
  const [expandedUser, setExpandedUser] = useState<string | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [reason, setReason] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [incomingRegistrations, setIncomingRegistrations] = useState(0);
  const [complaintPopup, setComplaintPopup] = useState<{ openCount: number }>();

  const load = useCallback(async (quiet = false) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (!quiet) {
      setLoading(true);
      setLoadFailed(false);
    }
    try {
      const next = await api<Dashboard>('/admin/dashboard', { token: session.token, signal: controller.signal });
      if (controller.signal.aborted) return;
      const known = seen.current;
      if (known) {
        const approvals = next.users.filter(user => user.status === 'pending' && !known.has(user.id)).length;
        if (approvals) setIncomingRegistrations(current => current + approvals);
      }
      const knownIds = known ?? new Set<string>();
      next.users.forEach(user => knownIds.add(user.id));
      seen.current = knownIds;

      const knownComplaints = seenComplaints.current;
      if (knownComplaints && next.complaints.some(report => report.status === 'open' && !knownComplaints.has(report.id))) {
        const openCount = next.counts?.openComplaints ?? next.complaints.filter(report => report.status === 'open').length;
        setComplaintPopup({ openCount });
      }
      const complaintIds = knownComplaints ?? new Set<string>();
      next.complaints.forEach(report => complaintIds.add(report.id));
      seenComplaints.current = complaintIds;
      setData(next);
      setLoadFailed(false);
    } catch (error) {
      if (controller.signal.aborted) return;
      const refused = error instanceof ApiError && [401, 403].includes(error.status);
      if (refused) {
        setData(null);
        setIncomingRegistrations(0);
        setComplaintPopup(undefined);
        setDecision(null);
      }
      if (refused || !quiet || !seen.current) setLoadFailed(true);
    } finally {
      if (request.current === controller && !controller.signal.aborted) setLoading(false);
    }
  }, [session.token]);

  useEffect(() => {
    seen.current = null;
    seenComplaints.current = null;
    setData(null);
    setDecision(null);
    setIncomingRegistrations(0);
    setComplaintPopup(undefined);
    void load();
    return () => request.current?.abort();
  }, [load, scope]);

  useEffect(() => {
    if (previousRevision.current === liveRevision) return;
    const timer = setTimeout(() => {
      previousRevision.current = liveRevision;
      void load(true);
    }, 130);
    return () => clearTimeout(timer);
  }, [liveRevision, load]);

  useEffect(() => {
    if (!latestComplaint || latestComplaint.sequence === previousComplaint.current) return;
    previousComplaint.current = latestComplaint.sequence;
    if (!canViewComplaints) return;
    if (latestComplaint.complaintId) {
      const known = seenComplaints.current;
      if (known?.has(latestComplaint.complaintId)) return;
      known?.add(latestComplaint.complaintId);
    }
    setComplaintPopup(latestComplaint);
  }, [canViewComplaints, latestComplaint]);

  const chooseSection = (value: Section) => {
    if (value === 'approvals') setIncomingRegistrations(0);
    if (value === 'complaints') setComplaintPopup(undefined);
    if (value === section) return;
    setSection(value);
    setDecision(null);
    setExpandedUser(null);
    setNotice('');
  };

  const openQueue = (value: Section) => {
    chooseSection(value);
    scroller.current?.scrollTo({ y: 0, animated: false });
  };

  const beginDecision = (next: Decision) => {
    setReason('');
    setActionError(null);
    setNotice('');
    setDecision(next);
  };

  const submitDecision = async () => {
    if (!decision || saving) return;
    const decisionReason = reason.trim();
    if ((decision.reasonRequired || decision.kind === 'blockReportedAccount') && !decisionReason) {
      setActionError('adminReasonRequired');
      return;
    }

    setSaving(true);
    setActionError(null);
    try {
      const path = '/admin/' + decision.entity + '/' + encodeURIComponent(decision.id);
      if (decision.kind === 'blockReportedAccount') {
        await api(path + '/block', { method: 'POST', body: { reason: decisionReason }, token: session.token });
      } else {
        await api(path, { method: 'PATCH', body: { status: decision.status, reason: decisionReason || undefined }, token: session.token });
      }
      setDecision(null);
      setNotice('adminDecisionSaved');
      await load(true);
    } catch (error) {
      const errorLabels: Record<string, string> = {
        invalid_transition: 'adminInvalidTransition', account_unverified: 'adminAccountUnverified',
        complaint_target_unavailable: 'adminComplaintBlockUnavailable',
      };
      setActionError(error instanceof ApiError ? errorLabels[error.code] ?? 'adminActionFailed' : 'adminActionFailed');
    } finally {
      setSaving(false);
    }
  };

  const pendingAccounts = data?.counts?.pendingRegistrations ?? data?.users.filter(user => user.status === 'pending').length ?? 0;
  const openComplaints = data?.counts?.openComplaints ?? data?.complaints.filter(complaint => complaint.status === 'open').length ?? 0;
  const pendingUpgrades = data?.counts?.pendingUpgrades ?? data?.payments.filter(payment => payment.status === 'pending').length ?? 0;
  const sectionCounts: Partial<Record<Section, number>> = {
    approvals: pendingAccounts,
    users: data?.users.length ?? 0,
    complaints: openComplaints,
    payments: pendingUpgrades,
    reviews: data?.reviews.length ?? 0,
    audit: data?.audit.length ?? 0,
  };
  const search = userSearch.trim().toLocaleLowerCase(locale);
  const visibleUsers = data?.users.filter(user => {
    if (section === 'approvals') return user.status === 'pending';
    if (role !== 'all' && user.role !== role) return false;
    if (status !== 'all' && user.status !== status) return false;
    return !search || [user.name, user.email, user.phone].some(value =>
      value?.toLocaleLowerCase(locale).includes(search)
    );
  }) ?? [];

  const action = (next: Decision, primary = false) => (
    <Button
      key={next.label}
      label={t(next.label)}
      appearance={next.destructive ? 'danger' : primary ? 'primary' : 'plain'}
      disabled={saving}
      onPress={() => beginDecision(next)}
    />
  );

  const decisionForm = (entity: Entity, id: string) => {
    if (decision?.entity !== entity || decision.id !== id) return null;
    return (
      <View style={styles.decisionBox}>
        <Text style={styles.recordTitle}>{t(decision.label)}</Text>
        {decision.label === 'adminConfirmPayment' && (
          <Text style={styles.body}>{t('adminVerifyPayment')}</Text>
        )}
        {decision.kind === 'blockReportedAccount' && (
          <Text style={styles.body}>{t('adminBlockReportedAccountBody')}</Text>
        )}
        {decision.kind === 'blockReportedAccount' && decision.blockTargetName && (
          <Text style={styles.body}>{t('adminBlockComplaintTarget', { name: decision.blockTargetName })}</Text>
        )}
        <Text style={styles.detailName}>
          {t('adminReason')}{(decision.reasonRequired || decision.kind === 'blockReportedAccount') && ' *'}
        </Text>
        <TextInput
          accessibilityLabel={t('adminReason')}
          autoFocus
          editable={!saving}
          maxLength={600}
          multiline
          onChangeText={setReason}
          placeholder={t('adminReasonPlaceholder')}
          placeholderTextColor={colors.muted}
          style={styles.reasonInput}
          value={reason}
        />
        {actionError && <Text accessibilityRole="alert" style={styles.failure}>{t(actionError)}</Text>}
        <View style={styles.actions}>
          <Button label={t('adminCancel')} disabled={saving} onPress={() => setDecision(null)} />
          <Button
            label={t('adminConfirmAction')}
            appearance={decision.destructive ? 'danger' : 'primary'}
            disabled={saving}
            onPress={() => void submitDecision()}
          />
          {saving && <ActivityIndicator color={colors.primary} />}
        </View>
      </View>
    );
  };

  const renderUser = (user: UserRecord) => {
    const expanded = expandedUser === user.id;
    const reviews = expanded ? data?.reviews.filter(review => review.authorUserId === user.id) : null;
    const entity = 'users';
    const pending = user.status === 'pending';
    const canApprove = pending && user.verified && canApproveRegistrations;
    const canManageUser = user.role !== 'admin' && user.role !== 'operator' && (fullAccess || canApprove);
    return (
      <View key={user.id} style={styles.record}>
        <View style={styles.recordHeader}>
          <View style={styles.initials}>
            <Text style={styles.initialsText}>{(user.firstName[0] ?? '') + (user.lastName[0] ?? '')}</Text>
          </View>
          <View style={styles.flex}>
            <Text style={styles.recordTitle}>{user.name}</Text>
            <Text style={styles.recordMeta}>{t(roleLabels[user.role])} · {formatDate(user.createdAt, locale)}</Text>
          </View>
          <Pill status={user.status} t={t} />
        </View>
        {pending && !user.verified && (
          <Text style={styles.warning}>{t('adminUnverified')}</Text>
        )}
        {fullAccess && <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpandedUser(expanded ? null : user.id)}
          style={styles.inlineLink}
        >
          {expanded ? <ChevronDown size={16} color={colors.primary} /> : <ChevronRight size={16} color={colors.primary} />}
          <Text style={styles.inlineLinkText}>{t(expanded ? 'adminCollapse' : 'adminExpand')}</Text>
        </Pressable>}
        {fullAccess && expanded && (
          <View style={styles.details}>
            <Text style={styles.body}>{t(user.verified ? 'adminVerified' : 'adminUnverified')}</Text>
            {user.email || user.phone
              ? <Text selectable style={styles.body}>{[user.email, user.phone].filter(Boolean).join(' · ')}</Text>
              : <Text style={styles.recordMeta}>{t('adminEmptyContact')}</Text>}
            <Text style={styles.detailName}>{t('adminReviews')} ({user.reviewCount})</Text>
            {reviews?.map(review => (
              <View key={review.id} style={styles.reviewHistory}>
                <Text style={styles.body}>{review.projectTitle}</Text>
                {review.rating != null && <Text style={styles.recordMeta}>{t('adminRating', { rating: review.rating })}</Text>}
                {review.comment && <Text style={styles.recordMeta}>{review.comment}</Text>}
              </View>
            ))}
            {user.professionalId && onProfile && (
              <Button
                label={t('adminViewProfile')}
                onPress={() => onProfile(user.professionalId!)}
              />
            )}
          </View>
        )}
        {canManageUser && (
          <View style={styles.actions}>
            {canApprove && action({ entity, id: user.id, status: 'approved', label: 'adminApprove' }, true)}
            {fullAccess && pending && action({
              entity, id: user.id, status: 'rejected', label: 'adminReject', reasonRequired: true,
            })}
            {fullAccess && user.status !== 'blocked' && action({
              entity, id: user.id, status: 'blocked', label: 'adminBlock', reasonRequired: true, destructive: true,
            })}
            {fullAccess && user.status === 'blocked' && action({ entity, id: user.id, status: 'approved', label: 'adminUnblock' }, true)}
          </View>
        )}
        {canManageUser && decisionForm(entity, user.id)}
      </View>
    );
  };

  const renderComplaint = (complaint: ComplaintRecord) => {
    const entity = 'complaints';
    const profileId = complaint.targetProfessionalId ??
      (complaint.targetType === 'professional' ? complaint.targetId : null);
    const openProfile = profileId && onProfile ? () => onProfile(profileId) : null;
    const open = complaint.status === 'open';
    const canDecide = fullAccess && open;
    const canBlock = canBlockReportedAccount && open && complaint.canBlockReportedAccount === true;
    const targetType = t(targetLabels[complaint.targetType] ?? 'adminTarget');
    const title = complaint.targetLabel || complaint.blockTargetName || complaint.targetId;
    return (
      <View key={complaint.id} style={styles.record}>
        <View style={styles.recordHeader}>
          <View style={styles.flex}>
            <Text style={styles.recordTitle}>{title || targetType}</Text>
            <Text style={styles.recordMeta}>
              {title ? targetType + ' · ' : ''}{formatDate(complaint.createdAt, locale)}
            </Text>
          </View>
          <Pill status={complaint.status} t={t} />
        </View>
        <Text selectable style={styles.body}>{complaint.reason}</Text>
        {fullAccess && <Text style={styles.recordMeta}>{complaint.reporterName || t('adminGuest')}</Text>}
        <Detail label={t('adminReason')} value={complaint.resolution} />
        {(openProfile || canDecide || canBlock) && (
          <View style={styles.actions}>
            {openProfile && <Button label={t('adminViewProfile')} onPress={openProfile} />}
            {canDecide && action({ entity, id: complaint.id, status: 'resolved', label: 'adminResolve', reasonRequired: true }, true)}
            {canDecide && action({ entity, id: complaint.id, status: 'dismissed', label: 'adminDismiss', reasonRequired: true })}
            {canBlock && action({ entity, id: complaint.id, kind: 'blockReportedAccount', label: 'adminBlockReportedAccount',
              blockTargetName: complaint.blockTargetName, destructive: true })}
          </View>
        )}
        {(decision?.kind === 'blockReportedAccount' ? canBlock : canDecide) && decisionForm(entity, complaint.id)}
      </View>
    );
  };

  const renderPayment = (payment: PaymentRecord) => {
    const entity = 'payments';
    return (
      <View key={payment.id} style={styles.record}>
        <View style={styles.recordHeader}>
          <View style={styles.flex}>
            <Text style={styles.recordTitle}>{payment.professionalName}</Text>
            <Text style={styles.recordMeta}>
              {t('adminCapacity', { slots: payment.extraSlots })} · {formatDate(payment.createdAt, locale)}
            </Text>
          </View>
          <Pill status={payment.status} t={t} />
        </View>
        <Detail label={t('adminPaymentReference')} value={payment.reference} />
        <Detail label={t('adminReason')} value={payment.reviewNote} />
        {payment.status === 'pending' && (
          <View style={styles.actions}>
            {action({ entity, id: payment.id, status: 'approved', label: 'adminConfirmPayment' }, true)}
            {action({ entity, id: payment.id, status: 'rejected', label: 'adminReject', reasonRequired: true })}
          </View>
        )}
        {decisionForm(entity, payment.id)}
      </View>
    );
  };

  const renderReview = (review: ReviewRecord) => {
    const entity = 'reviews';
    return (
      <View key={review.id} style={styles.record}>
        <View style={styles.recordHeader}>
          <View style={styles.flex}>
            <Text style={styles.recordTitle}>{review.projectTitle}</Text>
            <Text style={styles.recordMeta}>
              {review.firstName} {review.lastName}{review.guest ? ' · ' + t('adminGuest') : ''} · {formatDate(review.createdAt, locale)}
            </Text>
          </View>
          <Pill status={review.status} t={t} />
        </View>
        {review.rating != null && (
          <View style={styles.inlineLink}>
            <Star size={15} color={colors.amber} />
            <Text style={styles.body}>{t('adminRating', { rating: review.rating })}</Text>
          </View>
        )}
        {review.comment && <Text selectable style={styles.body}>{review.comment}</Text>}
        <View style={styles.actions}>
          {review.status === 'published'
            ? action({ entity, id: review.id, status: 'hidden', label: 'adminHide', destructive: true })
            : action({ entity, id: review.id, status: 'published', label: 'adminRestore' }, true)}
        </View>
        {decisionForm(entity, review.id)}
      </View>
    );
  };

  const renderAudit = (entry: AuditRecord) => (
    <View key={entry.id} style={styles.record}>
      <View style={styles.recordHeader}>
        <View style={styles.flex}>
          <Text style={styles.recordTitle}>{t(auditLabels[entry.action] ?? 'adminAction')}</Text>
          <Text style={styles.recordMeta}>
            {entry.actorName || t('adminActor')} · {formatDate(entry.createdAt, locale)}
          </Text>
        </View>
      </View>
      <Detail label={t(targetLabels[entry.targetType] ?? 'adminTarget')} value={entry.targetId} />
      {entry.targetType !== 'complaint' && <Detail label={t('adminComplaints')} value={entry.complaintId} />}
      {entry.reason && <Detail label={t('adminReason')} value={entry.reason} />}
    </View>
  );

  const sectionRecords = section && section !== 'operators' && {
    approvals: { count: visibleUsers.length, render: () => visibleUsers.map(renderUser), empty: 'adminEmptyApprovals' },
    users: { count: visibleUsers.length, render: () => visibleUsers.map(renderUser), empty: 'adminNoRecords' },
    complaints: { count: data?.complaints.length, render: () => data?.complaints.map(renderComplaint), empty: 'adminEmptyComplaints' },
    payments: { count: data?.payments.length, render: () => data?.payments.map(renderPayment), empty: 'adminEmptyUpgrades' },
    reviews: { count: data?.reviews.length, render: () => data?.reviews.map(renderReview), empty: 'adminEmptyReviews' },
    audit: { count: data?.audit.length, render: () => data?.audit.map(renderAudit), empty: 'adminEmptyAudit' },
  }[section];

  const navigation = allowedSections.map(({ id, Icon, label }) => {
    const selected = section === id;
    const count = sectionCounts[id];
    return (
      <Pressable
        key={id}
        accessibilityLabel={count === undefined ? t(label) : t('adminSectionLabel', { section: t(label), count })}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        disabled={saving}
        onPress={() => chooseSection(id)}
        style={[styles.sectionLink, selected && styles.sectionLinkSelected]}
      >
        <Icon size={19} color={selected ? colors.primary : colors.muted} />
        <Text style={[styles.sectionLinkText, selected && styles.selectedText]}>{t(label)}</Text>
        {count !== undefined && <Text style={[styles.navCount, selected && styles.selectedText]}>{count}</Text>}
      </Pressable>
    );
  });
  const metrics = ([
    { id: 'approvals', value: pendingAccounts, label: 'adminPendingAccounts', Icon: BadgeCheck },
    { id: 'complaints', value: openComplaints, label: 'adminOpenComplaints', Icon: Flag },
    { id: 'payments', value: pendingUpgrades, label: 'adminPendingUpgrades', Icon: CreditCard },
  ] as const).filter(({ id }) => allowedSections.some(item => item.id === id));
  const manageOperators = fullAccess && (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: saving }}
      disabled={saving}
      onPress={() => openQueue('operators')}
      style={({ pressed }) => [styles.manageOperators, (pressed || saving) && styles.dimmed]}
    >
      <Users size={18} color={colors.surface} />
      <Text style={styles.manageOperatorsText}>{t('adminManageOperators')}</Text>
    </Pressable>
  );

  return (
    <View style={styles.root}>
    <ScrollView
      ref={scroller}
      style={styles.root}
      contentContainerStyle={[styles.page, compact && styles.compactPage, canViewComplaints && complaintPopup && styles.pageWithNotice]}
      keyboardShouldPersistTaps="handled"
    >
      <View style={[styles.heading, compact && styles.headingCompact]}>
        <View style={styles.flex}>
          <View style={styles.titleLine}>
            <View style={styles.headingIcon}><ShieldCheck size={23} color={colors.primary} /></View>
            <Text accessibilityRole="header" style={styles.title}>{t('adminTitle')}</Text>
          </View>
          <Text style={styles.subtitle}>{t(fullAccess ? 'adminSubtitle' : 'adminOperatorSubtitle')}</Text>
        </View>
        <View style={styles.headingActions}>
          {!compact && manageOperators}
          <Pressable
            accessibilityLabel={t('adminRefresh')}
            accessibilityRole="button"
            accessibilityState={{ disabled: loading || saving }}
            disabled={loading || saving}
            onPress={() => void load()}
            style={styles.iconButton}
          >
            {loading ? <ActivityIndicator color={colors.primary} /> : <RefreshCw size={19} color={colors.ink} />}
          </Pressable>
          <Pressable accessibilityLabel={t('account.signOut')} accessibilityRole="button" onPress={onLogout} style={styles.iconButton}>
            <LogOut size={19} color={colors.ink} />
          </Pressable>
        </View>
      </View>
      {compact && manageOperators}

      {data && metrics.length > 0 && (
        <View style={styles.metrics}>
          {metrics.map(({ id, value, label, Icon }) => (
            <Pressable
              accessibilityRole="button"
              disabled={saving}
              key={id}
              onPress={() => chooseSection(id)}
              style={({ pressed }) => [styles.metric, compact && styles.metricCompact, pressed && styles.dimmed]}
            >
              <View style={styles.metricIcon}><Icon size={20} color={colors.primary} /></View>
              <View style={styles.flex}>
                <Text style={styles.metricValue}>{value}</Text>
                <Text style={styles.metricLabel}>{t(label)}</Text>
              </View>
            </Pressable>
          ))}
        </View>
      )}

      {canViewRegistrations && incomingRegistrations > 0 && (
        <View style={styles.incoming} accessibilityLiveRegion="polite">
          <Bell size={19} color={colors.primary} />
          <Pressable accessibilityRole="button" onPress={() => openQueue('approvals')} style={[styles.flex, styles.incomingLink]} disabled={saving}>
            <Text style={styles.inlineLinkText}>{t('adminIncomingRegistrations', { count: incomingRegistrations })}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t('adminDismissNotice')} onPress={() => setIncomingRegistrations(0)} style={styles.dismissIncoming}>
            <X size={17} color={colors.primary} />
          </Pressable>
        </View>
      )}

      {!activeSection ? (
        <View style={styles.blank}><Text style={styles.recordMeta}>{t('adminNoQueues')}</Text></View>
      ) : <View style={[styles.layout, dashboardLayout && styles.layoutWide]}>
        {dashboardLayout ? (
          <View accessibilityLabel={t('adminSectionNav')} style={styles.sidebar}>{navigation}</View>
        ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityLabel={t('adminSectionNav')} contentContainerStyle={styles.mobileNav}>
            {navigation}
          </ScrollView>
        )}

        <View style={styles.content}>
          <View style={styles.contentHeader}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>{t(activeSection.label)}</Text>
          </View>

          {section === 'operators' && fullAccess && <AdminOperators token={session.token} t={t} liveRevision={liveRevision} />}

          {section === 'users' && data && (
            <View style={styles.filters}>
              <View style={styles.search}>
                <Search size={19} color={colors.muted} />
                <TextInput
                  accessibilityLabel={t('adminSearchUsers')}
                  autoCapitalize="none"
                  onChangeText={setUserSearch}
                  placeholder={t('adminSearchUsers')}
                  placeholderTextColor={colors.muted}
                  style={styles.searchInput}
                  value={userSearch}
                />
              </View>
              <View style={styles.actions}>
                <FilterChip label={t('adminAllRoles')} picked={role === 'all'} onPress={() => setRole('all')} />
                {(Object.keys(roleLabels) as Role[]).map(value => (
                  <FilterChip key={value} label={t(roleLabels[value])} picked={role === value} onPress={() => setRole(value)} />
                ))}
              </View>
              <View style={styles.actions}>
                <FilterChip label={t('adminAllStatuses')} picked={status === 'all'} onPress={() => setStatus('all')} />
                {(['pending', 'approved', 'rejected', 'blocked'] as const).map(value => (
                  <FilterChip key={value} label={t(statusLabels[value])} picked={status === value} onPress={() => setStatus(value)} />
                ))}
              </View>
            </View>
          )}

          {notice && (
            <View accessibilityLiveRegion="polite" style={styles.notice}>
              <Check size={16} color={colors.green} />
              <Text style={styles.success}>{t(notice)}</Text>
            </View>
          )}

          {section !== 'operators' && loadFailed && (
            <View accessibilityRole="alert" style={styles.blank}>
              <Text style={styles.failure}>{t('adminLoadFailed')}</Text>
              <Button label={t('adminRefresh')} disabled={loading} onPress={() => void load()} />
            </View>
          )}

          {section !== 'operators' && loading && !data && (
            <View style={styles.blank}>
              <ActivityIndicator color={colors.primary} />
              <Text style={styles.recordMeta}>{t('adminLoading')}</Text>
            </View>
          )}

          {data && sectionRecords && (sectionRecords.count
            ? sectionRecords.render()
            : <View style={styles.blank}><Text style={styles.recordMeta}>{t(sectionRecords.empty)}</Text></View>
          )}
        </View>
      </View>}
    </ScrollView>
    {canViewComplaints && complaintPopup && (
      <View pointerEvents="box-none" style={styles.complaintPopupContainer}>
        <View style={styles.complaintPopup}>
          <View style={styles.complaintPopupHeading}>
            <View style={styles.metricIcon}><Flag size={19} color={colors.primary} /></View>
            <View style={styles.flex} accessibilityLiveRegion="polite">
              <Text style={styles.recordTitle}>{t('adminComplaintPopupTitle')}</Text>
              <Text style={styles.recordMeta}>{t('adminComplaintPopupCount', { count: complaintPopup.openCount })}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel={t('adminDismissNotice')}
              onPress={() => setComplaintPopup(undefined)} style={styles.dismissIncoming}>
              <X size={17} color={colors.primary} />
            </Pressable>
          </View>
          <Button label={t('adminComplaintPopupOpen')} appearance="primary" disabled={saving} onPress={() => openQueue('complaints')} />
        </View>
      </View>
    )}
    </View>
  );
}

export default Admin;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  page: { alignSelf: 'center', width: '100%', maxWidth: 1280, paddingHorizontal: 32, paddingTop: 30, paddingBottom: 48, gap: 22 },
  compactPage: { paddingHorizontal: 16, paddingTop: 18, gap: 16 },
  flex: { flex: 1, minWidth: 0 },
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 20 },
  headingCompact: { gap: 10 },
  headingActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  manageOperators: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingVertical: 9, paddingHorizontal: 13, borderRadius: 10, backgroundColor: colors.primary },
  manageOperatorsText: { color: colors.surface, fontSize: 14, fontWeight: '800', flexShrink: 1 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headingIcon: { alignItems: 'center', justifyContent: 'center', width: 42, height: 42, borderRadius: 13, backgroundColor: colors.blueTint },
  title: { flexShrink: 1, color: colors.ink, fontSize: 29, fontWeight: '800' },
  subtitle: { marginTop: 9, color: colors.muted, fontSize: 14, lineHeight: 21 },
  iconButton: { alignItems: 'center', justifyContent: 'center', minWidth: 42, minHeight: 42, borderRadius: 12, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  metric: { flexGrow: 1, minWidth: 190, flexBasis: 210, flexDirection: 'row', alignItems: 'center', padding: 16, gap: 12, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  metricCompact: { flexBasis: 138, minWidth: 125, padding: 12, gap: 8 },
  metricIcon: { alignItems: 'center', justifyContent: 'center', width: 36, height: 36, borderRadius: 10, backgroundColor: colors.blueTint },
  metricValue: { color: colors.ink, fontSize: 22, fontWeight: '800' },
  metricLabel: { color: colors.muted, fontSize: 12, lineHeight: 17 },
  incoming: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, borderRadius: 11, backgroundColor: colors.blueTint },
  incomingLink: { paddingVertical: 8, minHeight: 40, justifyContent: 'center' },
  dismissIncoming: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 9 },
  pageWithNotice: { paddingBottom: 165 },
  complaintPopupContainer: { position: 'absolute', bottom: 12, right: 12, left: 12, zIndex: 12, alignItems: 'flex-end' },
  complaintPopup: { width: '100%', maxWidth: 350, padding: 12, gap: 10, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, shadowColor: colors.navy, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.16, shadowRadius: 12, elevation: 8 },
  complaintPopupHeading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  layout: { flexDirection: 'column', gap: 14 },
  layoutWide: { flexDirection: 'row', alignItems: 'flex-start', gap: 20 },
  sidebar: { width: 222, padding: 9, gap: 4, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  mobileNav: { alignItems: 'center', gap: 6 },
  sectionLink: { flexDirection: 'row', alignItems: 'center', minHeight: 44, borderRadius: 10, paddingHorizontal: 12, gap: 8 },
  sectionLinkSelected: { backgroundColor: colors.blueTint },
  sectionLinkText: { color: colors.ink, fontSize: 14, fontWeight: '700', flexShrink: 1 },
  selectedText: { color: colors.primary },
  navCount: { marginLeft: 'auto', color: colors.muted, fontSize: 12, fontWeight: '700' },
  content: { flexGrow: 1, flexShrink: 1, minWidth: 0, padding: 16, gap: 12, borderRadius: 18, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  contentHeader: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', columnGap: 12, rowGap: 4 },
  sectionTitle: { color: colors.ink, fontSize: 21, fontWeight: '800' },
  filters: { gap: 8, marginBottom: 3 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 12, borderRadius: 11, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.canvas },
  searchInput: { flex: 1, color: colors.ink, minHeight: 44, fontSize: 14 },
  filterChip: { borderRadius: 999, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 11, minHeight: 36, justifyContent: 'center' },
  filterChipPicked: { backgroundColor: colors.blueTint, borderColor: colors.blueTint },
  filterText: { color: colors.muted, fontSize: 12, fontWeight: '700' },
  filterTextPicked: { color: colors.primary },
  record: { gap: 10, padding: 14, borderWidth: 1, borderColor: colors.line, borderRadius: 13, backgroundColor: colors.surface },
  recordHeader: { alignItems: 'flex-start', flexDirection: 'row', gap: 10 },
  recordTitle: { color: colors.ink, fontSize: 16, fontWeight: '800', lineHeight: 21 },
  recordMeta: { color: colors.muted, fontSize: 13, lineHeight: 18 },
  body: { color: colors.ink, fontSize: 14, lineHeight: 20 },
  initials: { width: 39, height: 39, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.blueTint },
  initialsText: { color: colors.primary, fontSize: 13, fontWeight: '800' },
  pill: { backgroundColor: colors.canvas, paddingVertical: 5, paddingHorizontal: 9, borderRadius: 999, maxWidth: '42%' },
  success: { color: colors.green, fontSize: 13, fontWeight: '700' },
  warning: { color: colors.amber, fontSize: 13, fontWeight: '700' },
  failure: { color: colors.red, fontSize: 13, fontWeight: '700' },
  neutral: { color: colors.muted, fontSize: 13, fontWeight: '700' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 7 },
  inlineLink: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, minHeight: 28 },
  inlineLinkText: { color: colors.primary, fontSize: 13, fontWeight: '700' },
  details: { flexDirection: 'column', alignItems: 'flex-start', padding: 12, borderRadius: 11, backgroundColor: colors.canvas, gap: 6 },
  detail: { gap: 3 },
  detailName: { color: colors.muted, fontSize: 12, fontWeight: '700' },
  reviewHistory: { gap: 2 },
  button: { minHeight: 42, justifyContent: 'center', borderRadius: 9, borderColor: colors.line, borderWidth: 1, paddingVertical: 9, paddingHorizontal: 13, backgroundColor: colors.surface },
  buttonPrimary: { backgroundColor: colors.primary, borderColor: colors.primary },
  buttonDanger: { borderColor: colors.red },
  buttonText: { color: colors.ink, fontSize: 13, fontWeight: '800' },
  buttonPrimaryText: { color: '#fff' },
  buttonDangerText: { color: colors.red },
  dimmed: { opacity: 0.62 },
  decisionBox: { padding: 12, borderRadius: 11, gap: 8, backgroundColor: colors.canvas, borderWidth: 1, borderColor: colors.line },
  reasonInput: { minHeight: 72, borderRadius: 9, padding: 10, borderColor: colors.line, borderWidth: 1, backgroundColor: colors.surface, color: colors.ink, fontSize: 14, textAlignVertical: 'top' },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 10, padding: 10, backgroundColor: colors.canvas },
  blank: { alignItems: 'flex-start', justifyContent: 'center', minHeight: 96, padding: 15, gap: 11, borderRadius: 10, backgroundColor: colors.canvas },
});
