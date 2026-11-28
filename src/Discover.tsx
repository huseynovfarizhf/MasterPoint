import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import {
  ArrowDownUp, ArrowLeft, ArrowRight, Armchair, Bookmark, BriefcaseBusiness, ChevronDown,
  Droplet, Flame, Hammer, KeyRound, MapPin, PaintRoller, Search, SlidersHorizontal, Snowflake, SprayCan,
  Sparkles, Star, Wrench, X, Zap,
} from 'lucide-react-native';
import { api, imageUri, type Catalog, type Professional } from './api';
import { allFilters, availabilityColors, categoryName, discoveryQuery, professionalArea, type Filters, type Sort } from './discovery';
import { useLiveRevision } from './live';
import { colors, contentWidth, type T } from './theme';
import type { Locale } from './i18n';

const hero = require('../assets/hero.jpg');
const wideHero = require('../assets/hero-wide.jpg');

const icons = [
  { id: 'electrical', Icon: Zap, ink: '#2756EF', fill: '#EDF2FF' },
  { id: 'plumbing', Icon: Droplet, ink: '#0876B7', fill: '#E7F6FC' },
  { id: 'repair', Icon: Hammer, ink: '#9E5C15', fill: '#FFF2DF' },
  { id: 'heating', Icon: Flame, ink: '#AA4F1C', fill: '#FFF0E7' },
  { id: 'air', Icon: Snowflake, ink: '#2861BF', fill: '#ECF4FF' },
  { id: 'furniture', Icon: Armchair, ink: '#7456B8', fill: '#F3EEFF' },
  { id: 'painting', Icon: PaintRoller, ink: '#09775D', fill: '#E8F7F1' },
  { id: 'cleaning', Icon: SprayCan, ink: '#186B80', fill: '#E8F7F8' },
  { id: 'locksmith', Icon: KeyRound, ink: '#77592C', fill: '#FAF1E5' },
  { id: 'other', Icon: Wrench, ink: '#54647D', fill: '#EDF1F7' },
];

type DiscoveryProps = {
  catalog: Catalog;
  t: T;
  locale: Locale;
  filters: Filters;
  onFilters: (filters: Filters) => void;
  onSearch: (filters: Filters) => void;
  onProfessional: (id: string) => void;
  onProfessionalSignup: () => void;
  saved: string[];
  onSave: (id: string) => void;
  mode: 'home' | 'search' | 'saved';
  onHome: () => void;
};

type Option = { id: string; name: string };
type Result = { items: Professional[]; hasMore: boolean };

function Select({
  icon, label, value, options, onSelect, dark = false,
}: {
  icon?: ReactNode;
  label: string;
  value: string;
  options: Option[];
  onSelect: (id: string) => void;
  dark?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View style={[styles.select, open && styles.activeSelect]} onTouchStart={(event) => event.stopPropagation()}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label + ': ' + (options.find((item) => item.id === value)?.name ?? '')}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={[styles.selectTrigger, dark && styles.compactSelect]}
      >
        {icon}
        <Text style={styles.selectText} numberOfLines={1}>
          {options.find((item) => item.id === value)?.name ?? label}
        </Text>
        <ChevronDown color="#6A7893" size={15} />
      </Pressable>
      {open && (
        <View style={styles.options}>
          <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={styles.optionScroll}>
            {options.map((item) => (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityState={{ selected: item.id === value }}
                onPress={() => { onSelect(item.id); setOpen(false); }}
                style={({ pressed }) => [styles.option, (pressed || item.id === value) && styles.optionActive]}
              >
                <Text style={styles.optionText}>{item.name}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}
    </View>
  );
}

function MarketplaceHero({ catalog, filters, onSearch, t, compact }: {
  catalog: Catalog; filters: Filters; onSearch: (filters: Filters) => void; t: T; compact: boolean;
}) {
  const [q, setQ] = useState(filters.q);
  const [city, setCity] = useState(filters.city);
  const submit = () => onSearch({ ...allFilters, q: q.trim(), city });
  return (
    <View style={[styles.hero, compact && styles.heroMobile]}>
      <Image source={compact ? hero : wideHero} style={[styles.heroPhoto, compact && styles.heroPhotoMobile]} resizeMode="cover" />
      <LinearGradient
        pointerEvents="none"
        colors={compact ? ['#101E3EF8', '#101E3EAE', '#101E3E35'] : ['#101E3E', '#101E3E', '#101E3E66', '#101E3E00']}
        locations={compact ? [0, 0.56, 1] : [0, 0.37, 0.63, 1]}
        start={{ x: 0, y: 0.1 }}
        end={{ x: 1, y: 0.1 }}
        style={[StyleSheet.absoluteFill, styles.heroGradient, compact && styles.heroGradientMobile]}
      />
      <View style={[styles.heroContent, compact && styles.heroContentMobile]}>
        <View style={styles.heroBadge}>
          <Sparkles size={13} color="#9AB0FF" />
          <Text style={styles.heroBadgeText}>{t('heroBadge')}</Text>
        </View>
        <Text accessibilityRole="header" style={[styles.heroTitle, compact && styles.heroTitleMobile]}>
          {t('heroLine1')}{'\n'}<Text style={styles.heroAccent}>{t('heroLine2')}</Text>
        </Text>
        <Text style={styles.heroCopy}>{t('heroBody')}</Text>
        <View style={[styles.heroSearch, compact && styles.heroSearchMobile]}>
          <View style={[styles.heroCity, compact && styles.heroCityMobile]}>
            <Select
              dark
              icon={<MapPin color={colors.primary} size={17} />}
              label={t('cityLabel')}
              value={city}
              options={[{ id: '', name: t(compact ? 'cityLabel' : 'allCities') }, ...catalog.cities]}
              onSelect={setCity}
            />
          </View>
          <View style={styles.heroInputWrap}>
            <Search size={18} color="#77839C" />
            <TextInput
              accessibilityLabel={t('searchHint')}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={t('searchHint')}
              placeholderTextColor="#69768D"
              style={styles.heroInput}
              value={q}
              onChangeText={setQ}
              onSubmitEditing={submit}
              returnKeyType="search"
            />
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={t('searchButton')} onPress={submit} style={({ pressed }) => [styles.heroButton, pressed && styles.actionPressed]}>
            <Search color="white" size={17} />
            {!compact && <Text style={styles.primaryText}>{t('searchButton')}</Text>}
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function Categories({ catalog, active, choose, compact, t }: {
  catalog: Catalog; active?: string; choose: (id: string) => void; compact: boolean; t: T;
}) {
  const entries = catalog.categories.map((item) => {
    const visual = icons.find(({ id }) => id === item.id) ?? icons[icons.length - 1]!;
    return { ...item, ...visual, id: item.id };
  });

  const cards = entries.map(({ id, Icon, ink, fill }) => (
        <Pressable
          key={id}
          accessibilityRole="button"
          accessibilityState={{ selected: active === id }}
          style={({ pressed }) => [
            styles.categoryCard,
            compact && styles.categoryMobile,
            (pressed || active === id) && styles.categorySelected,
          ]}
          onPress={() => choose(active === id ? '' : id)}
        >
          <View style={[styles.categoryIcon, { backgroundColor: fill }]}>
            <Icon size={22} color={ink} strokeWidth={2} />
          </View>
          <Text numberOfLines={2} style={styles.categoryLabel}>{categoryName(id, catalog, t)}</Text>
        </Pressable>
  ));

  if (compact) {
    return (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.categoryRail}>
        {cards}
      </ScrollView>
    );
  }
  return <View style={styles.categoriesGrid}>{cards}</View>;
}

function PortfolioThumbs({ item }: { item: Professional }) {
  const pictures = item.projects.flatMap((project) => project.images).slice(0, 3);

  if (pictures.length === 0) {
    return (
      <View style={[styles.pictureRow, styles.picturePlaceholder]}>
        <BriefcaseBusiness color="#7785A4" size={26} />
      </View>
    );
  }

  return (
    <View style={styles.pictureRow}>
      {pictures.map((uri, index) => (
        <Image key={uri + index} source={{ uri: imageUri(uri) }} style={styles.thumbnail} resizeMode="cover" />
      ))}
    </View>
  );
}

function ProfessionalCard({ item, catalog, locale, t, saved, open, toggle }: {
  item: Professional; catalog: Catalog; locale: Locale; t: T; saved: boolean; open: () => void; toggle: () => void;
}) {
  const name = item.firstName + ' ' + item.lastName;
  const availability = item.effectiveAvailability === 'away' ? 'away' : item.availability;
  const display = availabilityColors[availability] ?? availabilityColors.away;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  const money = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  return (
    <View style={styles.proCard}>
      <Pressable accessibilityRole="button" accessibilityLabel={name} onPress={open} style={({ pressed }) => [styles.proCardInner, pressed && styles.proCardPressed]}>
        <View style={styles.proIdentity}>
          <View style={styles.avatarWrap}>
            {item.avatar ? (
              <Image source={{ uri: imageUri(item.avatar) }} style={styles.avatar} />
            ) : (
              <View style={[styles.avatar, styles.avatarFallback]}>
                <Text style={styles.initial}>{item.firstName[0]}{item.lastName[0]}</Text>
              </View>
            )}
            <View
              accessibilityLabel={t(item.online ? 'presence.online' : 'presence.offline')}
              style={[styles.presence, { backgroundColor: item.online ? '#2DB675' : '#9DA9BC' }]}
            />
          </View>
          <View style={styles.proNameBlock}>
            <Text numberOfLines={1} style={styles.proName}>{name}</Text>
            <Text numberOfLines={1} style={styles.proCategory}>{categoryName(item.categoryId, catalog, t)}</Text>
          </View>
        </View>
        <View style={styles.proMeta}>
          <View style={styles.locationRow}>
            <MapPin color="#667694" size={15} />
            <Text numberOfLines={1} style={styles.locationText}>{professionalArea(item, catalog)}</Text>
          </View>
          <View style={[styles.availability, { backgroundColor: display.background }]}>
            <View style={[styles.availabilityDot, { backgroundColor: display.dot }]} />
            <Text style={[styles.availabilityText, { color: display.ink }]}>{t('status.' + availability)}</Text>
          </View>
        </View>
        <PortfolioThumbs item={item} />
        <View style={styles.proFooter}>
          <View style={styles.rating}>
            <Star size={16} color="#E6A518" fill="#F5B82A" />
            <Text style={styles.ratingValue}>{item.rating === null ? t('unrated') : number.format(item.rating)}</Text>
            {item.rating !== null && <Text style={styles.ratingCount}>({item.reviewCount})</Text>}
          </View>
          <Text numberOfLines={1} style={styles.proPrice}>
            {item.price === null ? t('negotiable') : t('priceFrom', { price: money.format(item.price) + ' AZN' })}
          </Text>
        </View>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={t(saved ? 'unsave' : 'save')} onPress={toggle} style={({ pressed }) => [styles.bookmark, pressed && styles.optionActive]}>
        <Bookmark size={19} color={saved ? colors.primary : '#65718B'} fill={saved ? colors.primary : 'transparent'} />
      </Pressable>
    </View>
  );
}

function useResults(mode: DiscoveryProps['mode'], filters: Filters, saved: string[]) {
  const revision = useLiveRevision();
  const [items, setItems] = useState<Professional[]>([]);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [limit, setLimit] = useState(1);
  const [retry, setRetry] = useState(0);
  const initialQuery = discoveryQuery(mode === 'home' ? allFilters : filters, 1);
  const savedKey = mode === 'saved' ? saved.join('|') : '';
  const key = mode + ':' + initialQuery + ':' + savedKey;
  const lastKey = useRef('');

  useEffect(() => {
    setLimit(1);
  }, [key]);

  useEffect(() => {
    const controller = new AbortController();
    if (lastKey.current !== key) {
      lastKey.current = key;
      setItems([]);
      setHasMore(false);
      setLoading(true);
    }

    async function load() {
      if (mode === 'saved') {
        const outcomes = await Promise.allSettled(savedKey.split('|').filter(Boolean).map((id) =>
          api<Professional>('/professionals/' + encodeURIComponent(id), { signal: controller.signal }),
        ));
        if (controller.signal.aborted) return;
        const visible = outcomes.flatMap((item) => item.status === 'fulfilled' ? [item.value] : []);
        const allUnavailable = outcomes.length > 0 && visible.length === 0 &&
          outcomes.some((item) => item.status === 'rejected' && item.reason?.status !== 404);
        setItems(visible);
        setError(allUnavailable);
        return;
      }

      const results = await Promise.all(Array.from({ length: limit }, (_, index) => {
        const path = initialQuery.replace(/([?&]page=)1(?=&|$)/, (_, prefix: string) => prefix + (index + 1));
        return api<Result>(path, { signal: controller.signal });
      }));
      if (controller.signal.aborted) return;
      setItems(results.flatMap((result) => result.items));
      setHasMore(results.at(-1)?.hasMore ?? false);
      setError(false);
    }

    void load().catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [initialQuery, key, limit, mode, retry, revision, savedKey]);

  return { items, error, loading, hasMore, retry: () => setRetry((value) => value + 1), more: () => setLimit((value) => value + 1) };
}

export function Discover({
  catalog, t, locale, filters, onFilters, onSearch, onProfessional, saved, onSave,
  mode, onHome, onProfessionalSignup,
}: DiscoveryProps) {
  const { width } = useWindowDimensions();
  const compact = width < 760;
  const oneColumn = width < 660;
  const result = useResults(mode, filters, saved);
  const [typed, setTyped] = useState(filters.q);
  const city = catalog.cities.find((item) => item.id === filters.city);
  const items = mode === 'home' ? result.items.slice(0, 6) : result.items;
  const update = (patch: Partial<Filters>) => onFilters({ ...filters, ...patch });

  useEffect(() => setTyped(filters.q), [filters.q, mode]);

  return (
    <ScrollView key={mode} style={styles.scroll} contentContainerStyle={styles.scrollInner} keyboardShouldPersistTaps="handled">
      <View style={[styles.page, compact && styles.pageMobile]}>
        {mode === 'home' && (
          <>
            <MarketplaceHero catalog={catalog} filters={filters} t={t} compact={compact} onSearch={onSearch} />
            <View style={styles.section}>
              <View style={styles.sectionHeading}>
                <Text accessibilityRole="header" style={styles.sectionTitle}>{t('categoriesTitle')}</Text>
                <Pressable accessibilityRole="button" style={styles.inlineAction} onPress={() => onSearch(allFilters)}>
                  <Text style={styles.inlineActionText}>{t('allCategories')}</Text>
                  <ArrowRight size={15} color={colors.primary} />
                </Pressable>
              </View>
              <Categories catalog={catalog} choose={(category) => onSearch({ ...allFilters, category })} compact={compact} t={t} />
            </View>
            <View style={[styles.section, styles.featuredSection]}>
              <View style={styles.sectionHeading}>
                <View style={styles.headingBody}>
                  <Text accessibilityRole="header" style={styles.sectionTitle}>{t('featuredTitle')}</Text>
                  <Text style={styles.sectionCopy}>{t('featuredBody')}</Text>
                </View>
                <Pressable accessibilityRole="button" style={styles.inlineAction} onPress={() => onSearch(allFilters)}>
                  <Text style={styles.inlineActionText}>{t('seeAll')}</Text>
                  <ArrowRight size={15} color={colors.primary} />
                </Pressable>
              </View>
            </View>
          </>
        )}

        {mode !== 'home' && (
          <View style={styles.subpage}>
            <Pressable accessibilityRole="button" onPress={onHome} style={styles.inlineAction}>
              <ArrowLeft size={17} color={colors.primary} />
              <Text style={styles.inlineActionText}>{t('nav.home')}</Text>
            </Pressable>
            <Text accessibilityRole="header" style={styles.pageTitle}>{t(mode === 'saved' ? 'savedTitle' : 'searchTitle')}</Text>
            {mode === 'search' && (
              <>
                <Text style={styles.sectionCopy}>{t('searchSubtitle')}</Text>
                <View style={styles.searchPanel}>
                  <View style={styles.searchPanelQuery}>
                    <Search color={colors.primary} size={20} />
                    <TextInput
                      accessibilityLabel={t('searchHint')}
                      placeholder={t('searchHint')}
                      placeholderTextColor={colors.muted}
                      value={typed}
                      onChangeText={setTyped}
                      onSubmitEditing={() => update({ q: typed.trim() })}
                      returnKeyType="search"
                      style={styles.filterInput}
                    />
                    {typed !== '' && (
                      <Pressable accessibilityLabel={t('resetFilters')} onPress={() => { setTyped(''); update({ q: '' }); }} style={styles.plainButton}>
                        <X color={colors.muted} size={18} />
                      </Pressable>
                    )}
                    <Pressable accessibilityRole="button" accessibilityLabel={t('searchButton')} onPress={() => update({ q: typed.trim() })} style={styles.heroButton}>
                      {compact ? <ArrowRight size={20} color="white" /> : <Text style={styles.primaryText}>{t('searchButton')}</Text>}
                    </Pressable>
                  </View>
                  <View style={styles.filterRow}>
                    <View style={styles.filterField}>
                      <Text style={styles.filterLabel}>{t('cityLabel')}</Text>
                      <Select icon={<MapPin color={colors.primary} size={16} />} label={t('cityLabel')} value={filters.city} options={[{ id: '', name: t('allCities') }, ...catalog.cities]} onSelect={(next) => update({ city: next, locality: '' })} />
                    </View>
                    <View style={styles.filterField}>
                      <Text style={styles.filterLabel}>{t('localityLabel')}</Text>
                      <Select label={t('localityLabel')} value={filters.locality} options={[{ id: '', name: t('allLocalities') }, ...(city?.localities ?? [])]} onSelect={(locality) => update({ locality })} />
                    </View>
                    <View style={styles.filterField}>
                      <Text style={styles.filterLabel}>{t('categoriesTitle')}</Text>
                      <Select icon={<SlidersHorizontal color={colors.primary} size={16} />} label={t('categoriesTitle')} value={filters.category} options={[{ id: '', name: t('allCategories') }, ...catalog.categories.map(({ id }) => ({ id, name: categoryName(id, catalog, t) }))]} onSelect={(category) => update({ category })} />
                    </View>
                    <View style={styles.filterField}>
                      <Text style={styles.filterLabel}>{t('sortLabel')}</Text>
                      <Select icon={<ArrowDownUp color={colors.primary} size={16} />} label={t('sortLabel')} value={filters.sort} options={(['rating', 'priceAsc', 'priceDesc'] as const).map((id) => ({ id, name: t('sort.' + id) }))} onSelect={(sort) => update({ sort: sort as Sort })} />
                    </View>
                  </View>
                </View>
              </>
            )}
          </View>
        )}

        {result.loading && !items.length ? (
          <View accessibilityRole="progressbar" accessibilityLabel={t('loading')} style={styles.empty}>
            <ActivityIndicator color={colors.primary} />
            <Text style={styles.sectionCopy}>{t('loading')}</Text>
          </View>
        ) : result.error && !items.length ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{t('loadError')}</Text>
            <Pressable accessibilityRole="button" onPress={result.retry} style={styles.secondaryButton}><Text style={styles.inlineActionText}>{t('retry')}</Text></Pressable>
          </View>
        ) : items.length === 0 ? (
          <View style={styles.empty}>
            {mode === 'saved' ? <Bookmark color={colors.primary} size={30} /> : <Search color={colors.primary} size={30} />}
            <Text style={styles.emptyTitle}>{t(mode === 'saved' ? 'savedTitle' : 'noResults')}</Text>
            <Text style={styles.sectionCopy}>{t(mode === 'saved' ? 'savedEmpty' : 'noResultsBody')}</Text>
            <Pressable accessibilityRole="button" onPress={() => mode === 'saved' ? onSearch(allFilters) : onFilters(allFilters)} style={styles.secondaryButton}>
              <Text style={styles.inlineActionText}>{t(mode === 'saved' ? 'welcomeAction' : 'resetFilters')}</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.cardsGrid}>
            {items.map((item) => (
              <View key={item.id} style={[styles.cardColumn, oneColumn ? styles.cardSingle : width < 1020 ? styles.cardHalf : styles.cardThird]}>
                <ProfessionalCard item={item} catalog={catalog} t={t} locale={locale} saved={saved.includes(item.id)} open={() => onProfessional(item.id)} toggle={() => onSave(item.id)} />
              </View>
            ))}
          </View>
        )}
        {mode === 'search' && result.hasMore && (
          <Pressable accessibilityRole="button" onPress={result.more} style={[styles.secondaryButton, styles.moreButton]}>
            <Text style={styles.inlineActionText}>{t('loadMore')}</Text><ChevronDown size={16} color={colors.primary} />
          </Pressable>
        )}
        {mode === 'home' && (
          <View style={[styles.professionalBanner, compact && styles.professionalBannerMobile]}>
            <View style={styles.bannerIcon}><BriefcaseBusiness color={colors.primary} size={27} /></View>
            <View style={styles.bannerText}>
              <Text accessibilityRole="header" style={styles.sectionTitle}>{t('proTitle')}</Text>
              <Text style={styles.sectionCopy}>{t('proBody')}</Text>
            </View>
            <Pressable accessibilityRole="button" onPress={onProfessionalSignup} style={styles.heroButton}>
              <Text style={styles.primaryText}>{t('proAction')}</Text>
              <ArrowRight size={17} color="white" />
            </Pressable>
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: colors.canvas },
  scrollInner: { flexGrow: 1 },
  page: { width: '100%', maxWidth: contentWidth + 48, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 27, paddingBottom: 46 },
  pageMobile: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 26 },
  hero: { backgroundColor: colors.navy, borderRadius: 22, position: 'relative', minHeight: 345, zIndex: 4 },
  heroMobile: { minHeight: 320, borderRadius: 17 },
  heroGradient: { borderRadius: 22 },
  heroGradientMobile: { borderRadius: 17 },
  heroPhoto: { position: 'absolute', right: 0, top: 0, bottom: 0, width: '67%', height: '100%', borderTopRightRadius: 22, borderBottomRightRadius: 22 },
  heroPhotoMobile: { width: '100%', borderRadius: 17, opacity: 0.82 },
  heroContent: { alignItems: 'flex-start', paddingVertical: 34, paddingHorizontal: 39, maxWidth: 650 },
  heroContentMobile: { maxWidth: '100%', paddingHorizontal: 19, paddingVertical: 26 },
  heroBadge: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: '#263A618F', borderWidth: 1, borderColor: '#4C6185', borderRadius: 20 },
  heroBadgeText: { color: '#C5D1EE', fontWeight: '700', fontSize: 10, letterSpacing: 1.1 },
  heroTitle: { color: 'white', fontSize: 52, fontWeight: '800', lineHeight: 54, letterSpacing: -2.4, marginTop: 13 },
  heroAccent: { color: '#90A9FF' },
  heroTitleMobile: { fontSize: 36, lineHeight: 39, letterSpacing: -1.1 },
  heroCopy: { marginTop: 11, color: '#D1DBEB', fontSize: 14, lineHeight: 21, maxWidth: 400 },
  heroSearch: { backgroundColor: 'white', borderRadius: 12, flexDirection: 'row', alignItems: 'center', padding: 5, marginTop: 22, width: '100%', minHeight: 53, zIndex: 5 },
  heroSearchMobile: { marginTop: 19 },
  heroCity: { flexBasis: '29%', borderRightWidth: 1, borderRightColor: colors.line, zIndex: 3 },
  heroCityMobile: { flexBasis: '34%' },
  heroInputWrap: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 9, gap: 8 },
  heroInput: { flex: 1, minWidth: 0, paddingVertical: 10, color: colors.ink, fontSize: 14 },
  heroButton: { minHeight: 42, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 7, backgroundColor: colors.primary, paddingHorizontal: 13, paddingVertical: 8, borderRadius: 9 },
  actionPressed: { backgroundColor: '#1D41CB' },
  primaryText: { color: 'white', fontSize: 14, fontWeight: '700' },
  section: { marginTop: 26 },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 13 },
  sectionTitle: { fontSize: 23, fontWeight: '800', letterSpacing: -0.53, color: colors.ink },
  sectionCopy: { color: colors.muted, fontSize: 14, lineHeight: 21, marginTop: 3 },
  headingBody: { flexShrink: 1 },
  inlineAction: { flexDirection: 'row', flexShrink: 1, alignItems: 'center', gap: 6, minHeight: 38 },
  inlineActionText: { color: colors.primary, fontSize: 13, fontWeight: '700' },
  categoriesGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },
  categoryCard: { flex: 1, minWidth: 80, backgroundColor: 'white', borderWidth: 1, borderColor: colors.line, borderRadius: 13, minHeight: 92, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 7 },
  categoryRail: { flexDirection: 'row', alignItems: 'stretch', gap: 8 },
  categoryMobile: { flex: 0, width: 88, minHeight: 81 },
  categorySelected: { backgroundColor: '#F4F7FF', borderColor: '#B7C7F5' },
  categoryIcon: { width: 40, height: 39, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  categoryLabel: { color: colors.ink, fontSize: 12, textAlign: 'center', fontWeight: '700' },
  featuredSection: { marginTop: 26 },
  cardsGrid: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -6 },
  cardColumn: { padding: 6 },
  cardSingle: { flexBasis: '100%' },
  cardHalf: { flexBasis: '50%' },
  cardThird: { flexBasis: '33.3333%' },
  proCard: { borderRadius: 16, backgroundColor: 'white', borderWidth: 1, borderColor: colors.line },
  proCardInner: { padding: 13, gap: 11, borderRadius: 16 },
  proCardPressed: { backgroundColor: '#F7F9FF' },
  proIdentity: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingRight: 37 },
  avatarWrap: { position: 'relative' },
  avatar: { width: 43, height: 43, borderRadius: 22, backgroundColor: colors.blueTint },
  avatarFallback: { alignItems: 'center', justifyContent: 'center' },
  initial: { fontSize: 16, color: colors.primary, fontWeight: '800' },
  presence: { width: 12, height: 12, borderRadius: 6, borderWidth: 2, borderColor: 'white', position: 'absolute', bottom: 0, right: 0 },
  proNameBlock: { flex: 1 },
  proName: { color: colors.ink, fontSize: 16, fontWeight: '800', letterSpacing: -0.15 },
  proCategory: { color: colors.muted, fontSize: 12, fontWeight: '600', marginTop: 3 },
  bookmark: { position: 'absolute', top: 10, right: 9, width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 9 },
  proMeta: { flexDirection: 'row', alignItems: 'center', gap: 6, justifyContent: 'space-between' },
  locationRow: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, gap: 4 },
  locationText: { color: colors.muted, fontSize: 12, flexShrink: 1 },
  availability: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 12, paddingHorizontal: 7, paddingVertical: 4 },
  availabilityDot: { width: 6, height: 6, borderRadius: 3 },
  availabilityText: { fontSize: 10, fontWeight: '700' },
  pictureRow: { flexDirection: 'row', alignItems: 'stretch', height: 69, gap: 5 },
  thumbnail: { flex: 1, borderRadius: 7, backgroundColor: colors.line },
  picturePlaceholder: { justifyContent: 'center', alignItems: 'center', backgroundColor: '#EFF3FA', borderRadius: 8 },
  proFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 5 },
  rating: { flexDirection: 'row', gap: 4, alignItems: 'center' },
  ratingValue: { color: colors.ink, fontSize: 13, fontWeight: '800' },
  ratingCount: { color: colors.muted, fontSize: 12 },
  proPrice: { color: colors.primary, flexShrink: 1, fontSize: 13, fontWeight: '800', textAlign: 'right' },
  professionalBanner: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.blueTint, borderWidth: 1, borderColor: '#DEE7FF', padding: 21, borderRadius: 16, gap: 14, marginTop: 26 },
  professionalBannerMobile: { flexWrap: 'wrap' },
  bannerIcon: { backgroundColor: 'white', width: 48, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  bannerText: { flex: 1, minWidth: 160 },
  subpage: { marginBottom: 14, zIndex: 3 },
  pageTitle: { marginTop: 5, fontSize: 34, color: colors.ink, fontWeight: '800', letterSpacing: -1 },
  searchPanel: { zIndex: 5, backgroundColor: 'white', borderWidth: 1, borderColor: colors.line, borderRadius: 15, marginTop: 14, padding: 12 },
  searchPanelQuery: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 12 },
  filterInput: { flex: 1, minWidth: 0, fontSize: 15, paddingVertical: 10, color: colors.ink },
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  filterField: { flex: 1, flexBasis: '20%', minWidth: 130, backgroundColor: colors.canvas, borderWidth: 1, borderColor: colors.line, borderRadius: 9 },
  filterLabel: { color: colors.muted, fontSize: 11, paddingLeft: 10, paddingTop: 6, fontWeight: '600' },
  select: { position: 'relative', zIndex: 1 },
  activeSelect: { zIndex: 20 },
  selectTrigger: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 37, paddingHorizontal: 9 },
  compactSelect: { minHeight: 39, paddingHorizontal: 7 },
  selectText: { flex: 1, minWidth: 0, fontSize: 13, color: colors.ink, fontWeight: '700' },
  options: { position: 'absolute', top: '100%', left: 0, minWidth: '100%', width: 205, zIndex: 100, backgroundColor: 'white', borderWidth: 1, borderColor: colors.line, borderRadius: 10, elevation: 8, shadowColor: '#142344', shadowOpacity: 0.16, shadowRadius: 16, shadowOffset: { width: 0, height: 7 }, padding: 4 },
  optionScroll: { maxHeight: 220 },
  option: { paddingHorizontal: 9, minHeight: 38, justifyContent: 'center', borderRadius: 6 },
  optionActive: { backgroundColor: colors.blueTint },
  optionText: { color: colors.ink, fontSize: 13, fontWeight: '600' },
  plainButton: { padding: 5 },
  empty: { minHeight: 190, alignItems: 'center', justifyContent: 'center', padding: 22, gap: 7, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.line, borderRadius: 14, backgroundColor: '#FBFCFF' },
  emptyTitle: { fontSize: 18, color: colors.ink, fontWeight: '800', textAlign: 'center' },
  secondaryButton: { borderWidth: 1, borderColor: '#D4DEF8', minHeight: 39, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, alignItems: 'center', flexDirection: 'row', gap: 6, backgroundColor: colors.surface, marginTop: 6 },
  moreButton: { alignSelf: 'center', marginTop: 14 },
});
