// One night's organizer tools, opened from Manage (or the movie page's
// "Manage this night"). Dino only.
import { type Href, useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { buildPeople, type EventCtx, useEventBundle } from '@/components/event/context';
import { eventTitle } from '@/components/event-card';
import { NightTools } from '@/components/organizer/night-tools';
import { ThemedText } from '@/components/themed-text';
import { BackHeader } from '@/components/ui/back-header';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { SavedCopyNote } from '@/components/ui/kit';
import { Poster } from '@/components/ui/poster';
import { RefreshScreen } from '@/components/ui/refresh-screen';
import { StatusBadge } from '@/components/ui/status-badge';
import { Font, Spacing } from '@/constants/theme';
import { formatLabel, weekdayTime } from '@/lib/format';
import { useSession } from '@/lib/session';
import { STAGE_LABEL, stageOf } from '@/lib/stage';

export default function OrganizerNightScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { me, isOwner, memberById } = useSession();
  const { bundle, settings, state, savedAt, refresh } = useEventBundle(id);

  const ctx = useMemo<EventCtx | null>(() => {
    if (!bundle || !me) return null;
    const people = buildPeople(bundle, me, memberById);
    const mine = people.filter((person) => person.isMine).sort((a, b) => Number(b.isMe) - Number(a.isMe));
    return { bundle, settings, me, isOwner, people, mine, refresh };
  }, [bundle, settings, me, isOwner, memberById, refresh]);

  if (!isOwner || !ctx) {
    return (
      <RefreshScreen onRefresh={refresh} edges={['top', 'bottom', 'left', 'right']}>
        <BackHeader title="Organizer" />
        {!isOwner ? (
          <EmptyState icon="🔒" title="Organizer only" />
        ) : state === 'missing' ? (
          <EmptyState icon="🎞️" title="This movie night is gone" />
        ) : state === 'failed' ? (
          <EmptyState icon="📡" title="Could not load" subtitle="Check your connection and pull down to try again." />
        ) : (
          <EmptyState loading title="Loading" />
        )}
      </RefreshScreen>
    );
  }

  const { event, showtimes } = ctx.bundle;
  const selected = showtimes.find((showtime) => showtime.id === event.selected_showtime_id);
  const quiet = !event.announced_at && !event.ended_at;

  return (
    <RefreshScreen onRefresh={refresh} edges={['top', 'bottom', 'left', 'right']}>
      <BackHeader title="Organizer" />
      <SavedCopyNote savedAt={savedAt} />
      <View style={styles.hero}>
        <Poster path={event.poster_path ?? event.movie.poster_path} width={64} />
        <View style={styles.heroText}>
          <ThemedText style={styles.title}>{eventTitle(event)}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {selected ? `${weekdayTime(selected.starts_at)} · ${selected.theater.name} · ${formatLabel(selected)}` : 'No showtime picked yet'}
          </ThemedText>
          <View style={styles.badges}>
            <StatusBadge label={quiet ? 'Not announced' : event.ended_at ? 'Ended' : 'Announced'} tone={quiet ? 'accent' : 'success'} />
            <StatusBadge label={STAGE_LABEL[stageOf(event)]} tone="muted" />
          </View>
        </View>
      </View>
      <Button title="Open the movie page" icon="film-outline" size="sm" variant="secondary" onPress={() => router.push(`/event/${event.id}` as Href)} />
      <NightTools ctx={ctx} />
    </RefreshScreen>
  );
}

const styles = StyleSheet.create({
  hero: { flexDirection: 'row', gap: Spacing.three, alignItems: 'center' },
  heroText: { flex: 1, gap: 4 },
  title: { fontFamily: Font.serifBold, fontSize: 24, lineHeight: 29 },
  badges: { flexDirection: 'row', gap: Spacing.two, flexWrap: 'wrap' },
});
