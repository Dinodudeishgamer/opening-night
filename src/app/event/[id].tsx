// One movie night, one page, from "are you in?" to the photos. The page does
// not change into other pages as the night moves along: sections appear when
// their question is live and give way when it is not.
import { type Href, useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo } from 'react';

import { buildPeople, type EventCtx, useEventBundle } from '@/components/event/context';
import { Hero } from '@/components/event/hero';
import { ConfirmSection, PaymentSection, PredictionSection, RatingSection, RsvpSection, VotingSection } from '@/components/event/member-sections';
import { PeopleSection, ResultsSection } from '@/components/event/people-results';
import { PhotosSection } from '@/components/event/photos-section';
import { ShowdaySection } from '@/components/event/showday';
import { BackHeader } from '@/components/ui/back-header';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { SavedCopyNote } from '@/components/ui/kit';
import { RefreshScreen } from '@/components/ui/refresh-screen';
import { useSession } from '@/lib/session';

export default function EventScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { me, isOwner, memberById } = useSession();
  const { bundle, settings, state, savedAt, refresh } = useEventBundle(id);

  const ctx = useMemo<EventCtx | null>(() => {
    if (!bundle || !me) return null;
    const people = buildPeople(bundle, me, memberById);
    const mine = people.filter((person) => person.isMine).sort((a, b) => Number(b.isMe) - Number(a.isMe));
    // The page is the same for Dino as for every member: his tools live in
    // Manage. (What the database lets him see is still his, e.g. predictions
    // stay hidden from him until he has made his own, like anyone.)
    return { bundle, settings, me, isOwner: false, people, mine, refresh };
  }, [bundle, settings, me, memberById, refresh]);

  if (!ctx) {
    return (
      <RefreshScreen onRefresh={refresh} edges={['top', 'bottom', 'left', 'right']}>
        <BackHeader />
        {state === 'missing' ? (
          <EmptyState icon="🎞️" title="This movie night is gone" subtitle="Dino deleted it, or the link is old." />
        ) : state === 'failed' ? (
          <EmptyState icon="📡" title="Could not load" subtitle="Check your connection and pull down to try again." />
        ) : (
          <EmptyState loading title="Loading" />
        )}
      </RefreshScreen>
    );
  }

  return (
    // No top inset: the hero's still runs up under the status bar and carries the back button.
    <RefreshScreen onRefresh={refresh} edges={['bottom', 'left', 'right']}>
      <Hero ctx={ctx} />
      <SavedCopyNote savedAt={savedAt} />
      {isOwner && <Button title="Manage this night" icon="construct-outline" size="sm" variant="secondary" onPress={() => router.push(`/organizer/${id}` as Href)} />}
      <ShowdaySection ctx={ctx} />
      <RatingSection ctx={ctx} />
      {/* Dino's own share is recorded as paid; he has nobody to pay, so his payment card stays hidden. */}
      <PaymentSection ctx={{ ...ctx, isOwner }} />
      <ConfirmSection ctx={ctx} />
      <RsvpSection ctx={ctx} />
      <VotingSection ctx={ctx} />
      <PredictionSection ctx={ctx} />
      <ResultsSection ctx={ctx} />
      {/* He can still take down any photo from the photo viewer. */}
      <PhotosSection ctx={{ ...ctx, isOwner }} />
      <PeopleSection ctx={ctx} />
    </RefreshScreen>
  );
}
