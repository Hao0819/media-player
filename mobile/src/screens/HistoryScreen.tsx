import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useI18n } from '../i18n/I18nProvider';
import type { RootStackParamList } from '../navigation/types';
import { listEvents, type HistoryEvent } from '../db';
import { colors, fontSize, radius, spacing } from '../theme';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** How many events one read brings back. */
const PAGE = 100;

/** A day's heading, or one thing that happened under it. */
type Row =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'event'; key: string; event: HistoryEvent };

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

const pad = (n: number) => String(n).padStart(2, '0');

function timeOf(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * What happened to the files in this library, newest first.
 *
 * Reached from Settings, beside "Recently added", rather than shown on the
 * library: it is a thing to go and look at, not a thing to be shown.
 *
 * It reads a page at a time and asks for the next when the list runs out,
 * because this is the one screen that only ever grows -- every import adds a
 * row per file, and a library built out of five hundred file archives would
 * have nothing to gain from being read whole.
 *
 * Nothing from a locked folder appears, the same way nothing from one
 * appears in "Recently added" or in search. The rule is applied in the
 * query, not here.
 */
export function HistoryScreen() {
  const navigation = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();

  const [events, setEvents] = useState<readonly HistoryEvent[]>([]);
  const [loading, setLoading] = useState(true);
  /** No more to fetch: the last read came back short. */
  const ended = useRef(false);

  useEffect(() => {
    navigation.setOptions({
      headerTitle: t('history.title'),
      headerTitleAlign: 'center',
    });
  }, [navigation, t]);

  const loadMore = useCallback(async (before?: number) => {
    const page = await listEvents({ limit: PAGE, before });
    if (page.length < PAGE) ended.current = true;
    setEvents(prev => (before === undefined ? page : [...prev, ...page]));
  }, []);

  useEffect(() => {
    let live = true;
    loadMore()
      .catch(() => {})
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [loadMore]);

  const onEnd = useCallback(() => {
    if (ended.current || loading || events.length === 0) return;
    // Paged by the last id rather than by an offset: rows are only ever
    // added at the top, and an offset would skip or repeat around them.
    loadMore(events[events.length - 1].id).catch(() => {});
  }, [events, loading, loadMore]);

  const rows = useMemo<readonly Row[]>(() => {
    const today = startOfDay(Date.now());
    const out: Row[] = [];
    let day: number | null = null;

    for (const event of events) {
      const its = startOfDay(event.at);
      if (its !== day) {
        day = its;
        const d = new Date(its);
        const label =
          its === today
            ? t('history.today')
            : its === today - 86400000
              ? t('history.yesterday')
              : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        out.push({ kind: 'day', key: `d${its}`, label });
      }
      out.push({ kind: 'event', key: `e${event.id}`, event });
    }
    return out;
  }, [events, t]);

  // An absent folder is Uncategorised, which is a place like any other as
  // far as these lines are concerned.
  const where = useCallback(
    (name: string | undefined) => name ?? t('library.uncategorised'),
    [t],
  );

  /**
   * The line in bold: what this happened to.
   *
   * One file is named. Several are not -- it is the folder they went to, or
   * came out of, that someone would remember, and one name out of five
   * hundred would read as the only one.
   */
  const subject = useCallback(
    (event: HistoryEvent): string => {
      if (event.itemCount === 1 && event.fileName !== undefined) {
        return event.fileName;
      }
      return where(
        event.kind === 'delete' ? event.fromFolder : event.toFolder,
      );
    },
    [where],
  );

  /** The line under it: what was done, and to how many. */
  const describe = useCallback(
    (event: HistoryEvent): string => {
      const count = String(event.itemCount);
      // With several, the folder is already the line above, so these do not
      // say it twice; with one, the file is above and the folder is news.
      if (event.itemCount > 1) {
        if (event.kind === 'import') return t('history.importedN', { count });
        if (event.kind === 'move') {
          return t('history.movedN', { count, from: where(event.fromFolder) });
        }
        return t('history.deletedN', { count });
      }

      if (event.kind === 'import') {
        return t('history.imported', { folder: where(event.toFolder) });
      }
      if (event.kind === 'move') {
        return t('history.moved', {
          from: where(event.fromFolder),
          to: where(event.toFolder),
        });
      }
      return t('history.deleted', { folder: where(event.fromFolder) });
    },
    [t, where],
  );

  const renderItem = useCallback(
    ({ item }: { item: Row }) => {
      if (item.kind === 'day') {
        return <Text style={styles.day}>{item.label}</Text>;
      }
      const { event } = item;
      return (
        <View style={styles.row}>
          <View
            style={[
              styles.mark,
              event.kind === 'import' && styles.markAdd,
              event.kind === 'delete' && styles.markGone,
            ]}>
            <Text style={styles.markGlyph}>
              {event.kind === 'import' ? '+' : event.kind === 'move' ? '→' : '×'}
            </Text>
          </View>
          <View style={styles.rowText}>
            <Text style={styles.name} numberOfLines={1}>
              {subject(event)}
            </Text>
            <Text style={styles.what} numberOfLines={2}>
              {describe(event)}
            </Text>
          </View>
          <Text style={styles.time}>{timeOf(event.at)}</Text>
        </View>
      );
    },
    [describe, subject],
  );

  return (
    <FlatList
      style={styles.root}
      data={rows}
      keyExtractor={row => row.key}
      renderItem={renderItem}
      onEndReached={onEnd}
      onEndReachedThreshold={0.5}
      contentContainerStyle={[
        styles.content,
        { paddingBottom: insets.bottom + spacing.xl },
      ]}
      ListEmptyComponent={
        loading ? undefined : (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{t('history.emptyTitle')}</Text>
            <Text style={styles.emptyBody}>{t('history.emptyBody')}</Text>
          </View>
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.sm },
  day: {
    marginTop: spacing.md,
    color: colors.textSecondary,
    fontSize: fontSize.label,
    fontWeight: '700',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.card,
    backgroundColor: colors.card,
  },
  mark: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceRaised,
  },
  markAdd: { backgroundColor: colors.accent },
  markGone: { backgroundColor: colors.danger },
  markGlyph: { color: colors.textPrimary, fontSize: fontSize.body, fontWeight: '700' },
  rowText: { flex: 1, gap: 2 },
  name: { color: colors.textPrimary, fontSize: fontSize.body },
  what: { color: colors.textSecondary, fontSize: fontSize.meta, lineHeight: 16 },
  time: { color: colors.textSecondary, fontSize: fontSize.meta },
  empty: { paddingTop: spacing.xxl, gap: spacing.sm },
  emptyTitle: {
    color: colors.textPrimary,
    fontSize: fontSize.heading,
    fontWeight: '700',
  },
  emptyBody: {
    color: colors.textSecondary,
    fontSize: fontSize.label,
    lineHeight: 20,
  },
});
