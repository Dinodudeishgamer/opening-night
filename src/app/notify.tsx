// Writing a notification: to everyone, or to part of one night (Going + Maybe,
// the confirmed, who has not answered, who still owes), or to people Dino
// picks; now, or at a time he chooses. Dino only.
//
// A message for later is sent by the 5-minute tick, so it can arrive up to
// five minutes after the time picked. Who gets it is decided when it is written.
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { eventTitle } from '@/components/event-card';
import { ThemedText } from '@/components/themed-text';
import { BackHeader } from '@/components/ui/back-header';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { DateTimeField } from '@/components/ui/datetime-field';
import { EmptyState } from '@/components/ui/empty-state';
import { Choices, Fact, useAction } from '@/components/ui/kit';
import { Screen } from '@/components/ui/screen';
import { Section } from '@/components/ui/section';
import { TextField } from '@/components/ui/text-field';
import { Font, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { listEvents, loadEvent, owner } from '@/lib/api';
import { showAlert } from '@/lib/dialogs';
import { memberName, weekdayTime } from '@/lib/format';
import { type Audience, AUDIENCE_LABEL, audienceMembers } from '@/lib/organizer';
import { useSession } from '@/lib/session';
import { isPast } from '@/lib/stage';
import type { EventBundle, EventRow } from '@/lib/types';

type Lasting = 'day' | 'week' | 'keep';
const LASTS: { value: Lasting; label: string }[] = [
  { value: 'day', label: 'A day' },
  { value: 'week', label: 'A week' },
  { value: 'keep', label: 'Keep' },
];
const HOURS: Record<Lasting, number | null> = { day: 24, week: 24 * 7, keep: null };
const AUDIENCES: Audience[] = ['everyone', 'coming', 'confirmed', 'waiting', 'unpaid', 'pick'];

/** A sensible "later": an hour before the movie, if that is still ahead; otherwise tomorrow at 6 PM. */
function defaultSendAt(startsAt: string | undefined): Date {
  if (startsAt) {
    const hourBefore = new Date(new Date(startsAt).getTime() - 3_600_000);
    if (hourBefore.getTime() > Date.now() + 10 * 60_000) return hourBefore;
  }
  const tomorrow = new Date(Date.now() + 86_400_000);
  tomorrow.setHours(18, 0, 0, 0);
  return tomorrow;
}

export default function NotifyScreen() {
  const params = useLocalSearchParams<{ event?: string; audience?: string }>();
  const router = useRouter();
  const theme = useTheme();
  const { me, isOwner, members } = useSession();
  const [nights, setNights] = useState<EventRow[]>([]);
  const [eventId, setEventId] = useState<string | null>(params.event ?? null);
  const [bundle, setBundle] = useState<EventBundle | null>(null);
  const [audience, setAudience] = useState<Audience>((params.audience as Audience) ?? (params.event ? 'coming' : 'everyone'));
  const [picked, setPicked] = useState<string[]>([]);
  const [signedIn, setSignedIn] = useState<Set<string> | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [sendAt, setSendAt] = useState(defaultSendAt(undefined));
  const [lasting, setLasting] = useState<Lasting>('day');
  const { busy, run } = useAction();

  useEffect(() => {
    if (!isOwner) return;
    listEvents().then((all) => setNights(all.filter((event) => !isPast(event)))).catch(() => {});
    owner.memberAccess().then((list) => setSignedIn(new Set(list.filter((entry) => entry.has_login).map((entry) => entry.member_id)))).catch(() => {});
  }, [isOwner]);

  useEffect(() => {
    setBundle(null);
    if (!eventId) return;
    let live = true;
    loadEvent(eventId)
      .then((loaded) => {
        if (!live || !loaded) return;
        setBundle(loaded);
        const selected = loaded.showtimes.find((showtime) => showtime.id === loaded.event.selected_showtime_id);
        setSendAt(defaultSendAt(selected?.starts_at));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [eventId]);

  const active = useMemo(() => members.filter((member) => member.status === 'active'), [members]);
  const selected = bundle?.showtimes.find((showtime) => showtime.id === bundle.event.selected_showtime_id);
  const unpaid = new Set((bundle?.charges ?? []).filter((charge) => charge.status === 'unpaid').map((charge) => charge.participant_id));

  // Which audiences make sense for what this is about.
  const offered = AUDIENCES.filter((option) => {
    if (option === 'everyone' || option === 'pick') return true;
    if (!eventId || !bundle) return false;
    if (option === 'confirmed') return selected !== undefined;
    if (option === 'unpaid') return unpaid.size > 0;
    if (option === 'waiting') return !bundle.event.ended_at && !bundle.event.tickets_purchased_at;
    return true;
  });
  const chosen = offered.includes(audience) ? audience : 'everyone';

  const recipients = (option: Audience): string[] => {
    if (option === 'pick') return picked;
    if (option === 'everyone' || !bundle || !me) return active.map((member) => member.id).filter((id) => id !== me?.member_id);
    const hosts = new Map(bundle.guests.map((guest) => [guest.id, guest.host_member_id]));
    return audienceMembers(option, {
      members: active.map((member) => member.id),
      me: me.member_id,
      selected: selected !== undefined,
      participants: bundle.participants,
      hostOf: (guestId) => hosts.get(guestId),
      unpaidParticipants: unpaid,
    });
  };
  const to = recipients(chosen);
  const nameOf = (id: string) => memberName(active.find((member) => member.id === id));
  const notSignedIn = signedIn ? to.filter((id) => !signedIn.has(id)) : [];
  const movie = bundle && eventId ? eventTitle(bundle.event) : null;
  // The server puts the movie in front, unless the title already names it.
  const shown = movie && !title.toLowerCase().includes(movie.toLowerCase()) ? `${movie} · ${title || 'Title'}` : title || 'Title';
  const ready = title.trim() !== '' && to.length > 0 && (when === 'now' || sendAt.getTime() > Date.now());

  if (!isOwner) return <EmptyState icon="🔒" title="Organizer only" />;

  const send = () =>
    run('send', async () => {
      const hours = HOURS[lasting];
      // "Everyone" stays everyone: anyone who joins before a scheduled message goes out gets it too.
      const memberIds = chosen === 'everyone' ? null : to;
      if (when === 'now') {
        const count = await owner.sendNotification(title.trim(), body.trim(), eventId, hours === null ? null : new Date(Date.now() + hours * 3_600_000).toISOString(), memberIds);
        showAlert('Sent', `Sent to ${count} member${count === 1 ? '' : 's'}.`);
      } else {
        await owner.scheduleNotification({
          title: title.trim(), body: body.trim(), eventId, memberIds, sendAt: sendAt.toISOString(), lastsHours: hours, audience: AUDIENCE_LABEL[chosen],
        });
        showAlert('Scheduled', `Goes out ${weekdayTime(sendAt.toISOString())} to ${to.length} member${to.length === 1 ? '' : 's'}. You can cancel it from Manage until then.`);
      }
      router.back();
    });

  return (
    <Screen edges={['top', 'bottom', 'left', 'right']}>
      <BackHeader title="New message" />

      <Section title="About">
        <View style={styles.chips}>
          {nights.map((night) => (
            <Chip key={night.id} label={eventTitle(night)} selected={eventId === night.id} onPress={() => setEventId(night.id)} />
          ))}
          <Chip label="Not about a night" selected={eventId === null} onPress={() => setEventId(null)} />
        </View>
      </Section>

      <Section title="Who gets it">
        <View style={styles.chips}>
          {offered.map((option) => (
            <Chip
              key={option}
              label={option === 'pick' ? 'Pick people' : `${AUDIENCE_LABEL[option]} (${recipients(option).length})`}
              selected={chosen === option}
              onPress={() => setAudience(option)}
            />
          ))}
        </View>
        {chosen === 'pick' ? (
          <View style={styles.chips}>
            {active
              .filter((member) => member.id !== me?.member_id)
              .map((member) => (
                <Chip
                  key={member.id}
                  label={memberName(member)}
                  selected={picked.includes(member.id)}
                  onPress={() => setPicked((list) => (list.includes(member.id) ? list.filter((id) => id !== member.id) : [...list, member.id]))}
                />
              ))}
          </View>
        ) : chosen !== 'everyone' ? (
          <ThemedText type="small" themeColor="textSecondary">
            {to.length === 0 ? 'Nobody right now.' : to.map(nameOf).join(', ')}
            {to.length > 0 && bundle?.guests.length ? ' Guests are reached through whoever brought them.' : ''}
          </ThemedText>
        ) : null}
        {notSignedIn.length > 0 && (
          <Fact
            icon="phone-portrait-outline"
            text={`Not signed in yet, so it waits in their Inbox: ${notSignedIn.length > 4 ? `${notSignedIn.length} people.` : notSignedIn.map(nameOf).join(', ')}`}
          />
        )}
      </Section>

      <Section title="Message">
        <TextField label="Title" value={title} onChangeText={setTitle} maxLength={120} placeholder="Doors at 7" />
        <TextField label="Message (optional)" value={body} onChangeText={setBody} multiline maxLength={500} placeholder="Meet in the lobby." />
      </Section>

      <Section title="On their phone">
        <Card style={styles.push}>
          <View style={styles.pushHead}>
            <View style={[styles.appIcon, { backgroundColor: theme.accent }]}>
              <Ionicons name="star" size={12} color={theme.onAccent} />
            </View>
            <ThemedText type="small" themeColor="textSecondary" style={styles.flex}>
              OPENING NIGHT
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {when === 'now' ? 'now' : weekdayTime(sendAt.toISOString())}
            </ThemedText>
          </View>
          <ThemedText style={styles.pushTitle}>{shown}</ThemedText>
          {body.trim() ? <ThemedText type="small">{body.trim()}</ThemedText> : null}
        </Card>
      </Section>

      <Section title="When">
        <Choices<'now' | 'later'> options={[{ value: 'now', label: 'Send now' }, { value: 'later', label: 'Later' }]} value={when} onChange={setWhen} />
        {when === 'later' && (
          <DateTimeField label="Send at" value={sendAt} onChange={setSendAt} hint="Goes out within five minutes of this time. You can cancel it from Manage until then." />
        )}
      </Section>

      <Section title="Stays in their Inbox">
        <Choices<Lasting> options={LASTS} value={lasting} onChange={setLasting} />
      </Section>

      <Button
        title={when === 'later' ? `Schedule for ${weekdayTime(sendAt.toISOString())}` : `Send to ${to.length} ${to.length === 1 ? 'person' : 'people'}`}
        icon={when === 'later' ? 'time-outline' : 'send-outline'}
        onPress={send}
        loading={busy === 'send'}
        disabled={!ready}
      />
      <ThemedText type="small" themeColor="textSecondary" style={styles.center}>
        Sent messages show in Manage under Sent lately, with how many have seen them.
      </ThemedText>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  push: { gap: 4, borderRadius: Radius.lg },
  pushHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, marginBottom: 2 },
  appIcon: { width: 20, height: 20, borderRadius: 5, alignItems: 'center', justifyContent: 'center' },
  pushTitle: { fontFamily: Font.semibold, fontSize: 15, lineHeight: 20 },
  flex: { flex: 1 },
  center: { textAlign: 'center' },
});
