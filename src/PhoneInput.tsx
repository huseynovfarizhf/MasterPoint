import { useMemo, useState } from 'react';
import {
  FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { Check, ChevronDown, Search, X } from 'lucide-react-native';
import * as flags from 'country-flag-icons/string/3x2';
import { SvgXml } from 'react-native-svg';
import { getCountries, type CountryCode } from 'libphonenumber-js/max';
import type { Locale } from './i18n';
import { formatDialCode, parseSelectedPhone, type PhoneValue } from './phone';
import { localizedCountryNames } from './phoneCountryNames';
import { colors, type T } from './theme';

type PhoneInputProps = {
  label: string;
  value: PhoneValue;
  onChange: (value: PhoneValue) => void;
  t: T;
  locale: Locale;
  disabled?: boolean;
};

const supportedCountries = getCountries();

export function phoneCountryName(country: CountryCode, locale: Locale): string {
  return localizedCountryNames[country]?.[locale] ?? country;
}

function CountryFlag({ country }: { country: CountryCode }) {
  const svg = flags[country as keyof typeof flags];
  if (svg) return <SvgXml xml={svg} width={23} height={16} accessible={false} />;
  return <Text accessible={false} style={styles.flag}>{country}</Text>;
}

export function PhoneInput({ label, value, onChange, t, locale, disabled }: PhoneInputProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const choices = useMemo(() => supportedCountries.map((country) => ({
    country,
    name: phoneCountryName(country, locale),
    dialCode: formatDialCode(country),
  })).sort((a, b) => a.name.localeCompare(b.name, locale)), [locale]);

  const normalizedQuery = query.trim().toLocaleLowerCase(locale);
  const entries = normalizedQuery ? choices.filter(({ country, name, dialCode }) =>
    name.toLocaleLowerCase(locale).includes(normalizedQuery) ||
    country.toLowerCase().includes(normalizedQuery) ||
    dialCode.includes(normalizedQuery),
  ) : choices;
  const countryName = phoneCountryName(value.country, locale);
  const dialCode = formatDialCode(value.country);

  function select(country: CountryCode) {
    const localNumber = value.national.trim().startsWith('+') ? parseSelectedPhone(value)?.formatNational() : undefined;
    onChange({ country, national: localNumber ?? value.national });
    setOpen(false);
  }

  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.control}>
        <Pressable accessibilityRole="button"
          accessibilityLabel={t('phone.countryButton', { country: countryName, code: dialCode })}
          accessibilityState={{ expanded: open, disabled }}
          style={styles.country} disabled={disabled} onPress={() => { setQuery(''); setOpen(true); }}>
          <CountryFlag country={value.country} />
          <Text accessible={false} style={styles.code}>{dialCode}</Text>
          <ChevronDown size={15} color={colors.muted} />
        </Pressable>
        <TextInput accessibilityLabel={label}
          editable={!disabled} autoComplete="tel-national" keyboardType="phone-pad" autoCorrect={false}
          placeholder={t('phone.nationalNumber')} placeholderTextColor={colors.muted}
          value={value.national} onChangeText={(national) => onChange({ ...value, national })}
          onBlur={() => {
            const pretty = parseSelectedPhone(value)?.formatNational();
            if (pretty && pretty !== value.national) onChange({ ...value, national: pretty });
          }}
          maxLength={35} style={styles.input} />
      </View>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={styles.overlay}>
          <Pressable style={StyleSheet.absoluteFill} accessible={false} onPress={() => setOpen(false)} />
          {open && <View accessibilityViewIsModal style={styles.panel}>
            <View style={styles.heading}>
              <Text accessibilityRole="header" style={styles.title}>{t('phone.countryTitle')}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={t('account.cancel')}
                style={styles.close} onPress={() => setOpen(false)}>
                <X size={21} color={colors.ink} />
              </Pressable>
            </View>
            <View style={styles.search}>
              <Search size={18} color={colors.muted} />
              <TextInput accessibilityLabel={t('phone.countrySearch')} placeholder={t('phone.countrySearch')}
                value={query} onChangeText={setQuery} placeholderTextColor={colors.muted}
                autoCorrect={false} style={styles.searchInput} />
            </View>
            <FlatList data={entries} keyExtractor={({ country }) => country}
              keyboardShouldPersistTaps="handled" style={styles.list}
              ListEmptyComponent={<Text style={styles.empty}>{t('phone.countryEmpty')}</Text>}
              renderItem={({ item }) => (
                <Pressable accessibilityRole="button"
                  accessibilityLabel={`${item.name}, ${item.dialCode}`}
                  accessibilityState={{ selected: value.country === item.country }}
                  style={[styles.option, value.country === item.country && styles.activeOption]}
                  onPress={() => select(item.country)}>
                  <CountryFlag country={item.country} />
                  <Text style={styles.optionName}>{item.name}</Text>
                  <Text style={styles.optionCode}>{item.dialCode}</Text>
                  {value.country === item.country &&
                    <Check size={16} color={colors.primary} />}
                </Pressable>
              )} />
          </View>}
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  field: { flexGrow: 1, flexShrink: 1, minWidth: 220, gap: 7 },
  label: { color: colors.ink, fontSize: 14, fontWeight: '700' },
  control: {
    minHeight: 48, backgroundColor: colors.canvas, borderColor: colors.line, borderWidth: 1,
    borderRadius: 11, flexDirection: 'row', alignItems: 'stretch',
  },
  country: {
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, gap: 6,
    borderRightWidth: 1, borderRightColor: colors.line,
  },
  flag: { fontSize: 17 },
  code: { fontSize: 13, fontWeight: '800', color: colors.ink },
  input: { minWidth: 0, flex: 1, paddingHorizontal: 11, paddingVertical: 9, color: colors.ink, fontSize: 16 },
  overlay: {
    flex: 1, justifyContent: 'center', alignItems: 'center', padding: 18,
    backgroundColor: 'rgba(12, 28, 54, 0.52)',
  },
  panel: {
    width: '100%', maxWidth: 450, maxHeight: '80%', minHeight: 0,
    backgroundColor: colors.surface, borderRadius: 20, padding: 14, gap: 10,
  },
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingLeft: 5 },
  title: { color: colors.ink, fontSize: 19, fontWeight: '800', flexShrink: 1 },
  close: { width: 44, height: 44, justifyContent: 'center', alignItems: 'center' },
  search: {
    flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, minHeight: 46,
    borderColor: colors.line, borderWidth: 1, borderRadius: 10, backgroundColor: colors.canvas,
  },
  searchInput: { flex: 1, minWidth: 0, paddingVertical: 9, color: colors.ink, fontSize: 15 },
  list: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
  option: {
    minHeight: 48, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9,
    flexDirection: 'row', alignItems: 'center', gap: 11,
  },
  activeOption: { backgroundColor: colors.blueTint },
  optionName: { flex: 1, color: colors.ink, fontSize: 14, fontWeight: '700' },
  optionCode: { color: colors.muted, fontSize: 13, fontWeight: '600' },
  empty: { color: colors.muted, padding: 18, textAlign: 'center' },
});
