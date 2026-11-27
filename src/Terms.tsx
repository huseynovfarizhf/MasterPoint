import { useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ExternalLink, ShieldCheck } from 'lucide-react-native';
import { communityRulesVersion } from '../shared/community';
import { readPreference, writePreference } from './storage';
import { colors, type T } from './theme';

const preferenceKey = 'community-rules.v' + communityRulesVersion;
let presentRules: (() => Promise<boolean>) | null = null;

type Confirmation = {
  result: Promise<boolean>;
  resolve: (accepted: boolean) => void;
};

function parseTermsUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol.toLowerCase() === 'https:' && url.hostname && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

const termsUrl = parseTermsUrl(process.env.EXPO_PUBLIC_TERMS_URL?.trim());

export function confirmCommunityRules(): Promise<boolean> {
  return presentRules?.() ?? Promise.resolve(false);
}

export function RulesProvider({ children, t }: PropsWithChildren<{ t: T }>) {
  const [visible, setVisible] = useState(false);
  const [linkFailed, setLinkFailed] = useState(false);
  const accepted = useRef(false);
  const pending = useRef<Confirmation | null>(null);

  useEffect(() => {
    const confirm = () => {
      if (accepted.current) return Promise.resolve(true);
      if (pending.current) return pending.current.result;

      let resolve!: Confirmation['resolve'];
      const result = new Promise<boolean>(done => { resolve = done; });
      const request = { result, resolve };
      pending.current = request;

      void readPreference(preferenceKey, false).then(saved => {
        if (pending.current !== request) return;
        if (saved === true) {
          accepted.current = true;
          pending.current = null;
          resolve(true);
        } else {
          setLinkFailed(false);
          setVisible(true);
        }
      });
      return result;
    };

    presentRules = confirm;
    return () => {
      if (presentRules === confirm) presentRules = null;
      pending.current?.resolve(false);
      pending.current = null;
    };
  }, []);

  const settle = (agreed: boolean) => {
    const request = pending.current;
    if (!request) return;
    pending.current = null;
    setVisible(false);
    if (agreed) {
      accepted.current = true;
      void writePreference(preferenceKey, true).catch(() => {});
    }
    request.resolve(agreed);
  };

  const openTerms = async () => {
    if (!termsUrl) return;
    setLinkFailed(false);
    try {
      await Linking.openURL(termsUrl);
    } catch {
      setLinkFailed(true);
    }
  };

  return (
    <>
      {children}
      <Modal visible={visible} transparent animationType="fade" onRequestClose={() => settle(false)}>
        <View style={styles.backdrop}>
          <View accessibilityViewIsModal role="dialog" aria-modal accessibilityLabel={t('rules.title')} style={styles.card}>
            <ScrollView bounces={false} style={styles.scroll} contentContainerStyle={styles.content}>
              <View style={styles.icon}><ShieldCheck size={23} color={colors.primary} /></View>
              <Text accessibilityRole="header" style={styles.title}>{t('rules.title')}</Text>
              <Text style={styles.intro}>{t('rules.subtitle')}</Text>
              <View style={styles.rules}>
                <Text style={styles.rule}>{t('rules.photos')}</Text>
                <Text style={styles.rule}>{t('rules.conduct')}</Text>
                <Text style={styles.rule}>{t('rules.moderation')}</Text>
              </View>
              {termsUrl && (
                <Pressable accessibilityRole="link" onPress={() => void openTerms()} style={styles.link}>
                  <Text style={styles.linkText}>{t('rules.fullTerms')}</Text>
                  <ExternalLink size={15} color={colors.primary} />
                </Pressable>
              )}
              {linkFailed && <Text accessibilityRole="alert" style={styles.error}>{t('rules.linkError')}</Text>}
              <View style={styles.actions}>
                <Pressable accessibilityRole="button" onPress={() => settle(false)}
                  style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
                  <Text style={styles.buttonText}>{t('rules.decline')}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => settle(true)}
                  style={({ pressed }) => [styles.button, styles.primary, pressed && styles.pressed]}>
                  <Text style={[styles.buttonText, styles.primaryText]}>{t('rules.accept')}</Text>
                </Pressable>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16, backgroundColor: '#101E3E99' },
  card: { width: '100%', maxWidth: 480, maxHeight: '100%', borderRadius: 22, overflow: 'hidden', backgroundColor: colors.surface },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { gap: 12, padding: 22 },
  icon: { width: 42, height: 42, borderRadius: 13, backgroundColor: colors.blueTint, alignItems: 'center', justifyContent: 'center' },
  title: { color: colors.ink, fontWeight: '800', fontSize: 24, lineHeight: 29 },
  intro: { color: colors.muted, fontSize: 15, lineHeight: 22 },
  rules: { backgroundColor: colors.canvas, borderRadius: 13, padding: 13, gap: 10 },
  rule: { color: colors.ink, fontSize: 14, lineHeight: 21 },
  link: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44 },
  linkText: { color: colors.primary, fontSize: 14, fontWeight: '700', flexShrink: 1 },
  error: { color: colors.red, fontSize: 13, lineHeight: 18 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginTop: 2 },
  button: { minHeight: 44, alignItems: 'center', justifyContent: 'center', paddingVertical: 9, paddingHorizontal: 14, borderWidth: 1, borderColor: colors.line, borderRadius: 10 },
  buttonText: { color: colors.ink, fontWeight: '800', fontSize: 14 },
  primary: { backgroundColor: colors.primary, borderColor: colors.primary },
  primaryText: { color: colors.surface },
  pressed: { opacity: 0.72 },
});
