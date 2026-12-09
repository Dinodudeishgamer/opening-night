// Manage: the Organizer. Dino only. Members never see this tab, and every
// action behind it is refused by the database for anyone but the organizer.
//
// Nights first, because they are the day-to-day work: each opens its own
// page of tools. Then messages waiting to go out, then the club itself.
// Movie pages carry no organizer controls, only a link back here.
import { Ionicons } from '@expo/vector-icons';
import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { eventTitle } from '@/components/event-card';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Fact, Row, useAction } from '@/components/ui/kit';
import { Poster } from '@/components/ui/poster';
import { RefreshScreen } from '@/components/ui/refresh-screen';
import { Section } from '@/components/ui/section';
import { StatusBadge } from '@/components/ui/status-badge';
import { TextField } from '@/components/ui/text-field';
import { ScheduledRow } from '@/components/organizer/scheduled-row';
import { Font, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { type Announcement, countUnpaid, listEvents, listParticipants, listSelectedShowtimes, listShowtimeOptions, owner, type ScheduledMessage } from '@/lib/api';
import { confirmAction, showAlert } from '@/lib/dialogs';
import { formatLabel, timeUntil, weekdayTime } from '@/lib/format';
import { happensAt, soonestFirst } from '@/lib/order';
import { nightBadge, nightLine } from '@/lib/organizer';
import { useSession } from '@/lib/session';
import { isPast } from '@/lib/stage';
import type { EventRow, Participant, Showtime } from '@/lib/types';

interface Board {
  events: EventRow[];
  showtimes: Record<string, Showtime>;
  options: Record<string, string[]>;
  people: Record<string, Participant[]>;
  unpaid: Record<string, number>;
  scheduled: ScheduledMessage[];
  sent: Announcement[];
  access: { has_login: boolean; invite_open: boolean }[];
}

export default function ManageScreen() {
  const router = useRouter();
  const { isOwner, members } = useSession();
  const [board, setBoard] = useState<Board | null>(null);
  // Dino's own words for the "Tell everyone" notification; blank uses the automatic one.
  const [dropTitle, setDropTitle] = useState('');
  const [dropBody, setDropBody] = useState('');

  const load = useCallback(async () => {
    if (!isOwner) return;
    const all = await listEvents();
    const ids = all.map((event) => event.id);
    const [showtimes, options, people, unpaid, scheduled, sent, access] = await Promise.all([
      listSelectedShowtimes(all),
      listShowtimeOptions(all.filter((event) => !event.ended_at).map((event) => event.id)),
      listParticipants(all.filter((event) => !isPast(event)).map((event) => event.id)),
      countUnpaid(ids),
      owner.listScheduled(),
      owner.listAnnouncements(),
      owner.memberAccess(),
    ]);
    setBoard({ events: all, showtimes, options, people, unpaid, scheduled, sent, access });
  }, [isOwner]);

  useFocusEffect(
    useCallback(() => {
      void load().catch(() => {});
    }, [load]),
  );
  const { busy, run } = useAction(load);

  if (!isOwner) return <EmptyState icon="🔒" title="Organizer only" />;
  if (!board) {
    return (
      <RefreshScreen onRefresh={load}>
        <ThemedText type="heading">Manage</ThemedText>
        <EmptyState loading title="Loading" />
      </RefreshScreen>
    );
  }

  const when = (event: EventRow) => happensAt(board.showtimes[event.id]?.starts_at, board.options[event.id] ?? []);
  // Every night still going, soonest first, then finished ones still in their rating window or with money owed.
  const shown = board.events.filter((event) => !isPast(event) || (board.unpaid[event.id] ?? 0) > 0);
  const live = [...soonestFirst(shown.filter((event) => !event.ended_at), when), ...soonestFirst(shown.filter((event) => event.ended_at), when).reverse()];
  const quiet = live.filter((event) => !event.announced_at && !event.ended_at);
  const pastCount = board.events.length - live.length;
  const titleOf = new Map(board.events.map((event) => [event.id, eventTitle(event)]));
  const active = members.filter((member) => member.status === 'active').length;
  const invited = board.access.filter((entry) => entry.invite_open).length;
  const signedOut = active - board.access.filter((entry) => entry.has_login).length;

  const automatic =
    quiet.length === 1 ? `${eventTitle(quiet[0])} · New movie night!` : `${quiet.length} new movie nights: ${quiet.map(eventTitle).join(', ')}`;
  const custom = dropTitle.trim();
  const tellEveryone = () =>
    confirmAction({
      title: quiet.length === 1 ? 'Tell everyone?' : `Tell everyone about ${quiet.length} nights?`,
      message: `Sends one notification to every member: "${custom || automatic}"${custom ? `\n${dropBody.trim() || 'Are you in? RSVP in the app.'}` : ''}`,
      confirmLabel: 'Tell everyone',
      onConfirm: () =>
        void run('announce', async () => {
          await owner.announceEvents(quiet.map((event) => event.id), { title: dropTitle, body: dropBody });
          setDropTitle('');
          setDropBody('');
          try {
            const reach = await owner.reach();
            showAlert('Everyone has been told', `Sent to ${reach.phones} phone${reach.phones === 1 ? '' : 's'}.`);
          } catch {
            // Sent; this is only the receipt.
          }
        }),
    });

  return (
    <RefreshScreen onRefresh={load}>
      <View style={styles.head}>
        <ThemedText type="heading">Manage</ThemedText>
        <Button title="New night" icon="add" size="sm" onPress={() => router.push('/new-event' as Href)} />
      </View>

      {quiet.length > 0 && (
        <Card elevated>
          <CardTitle
            kicker="Posted quietly"
            title={quiet.length === 1 ? `Nobody has been told about ${eventTitle(quiet[0])}` : `${quiet.length} nights nobody has been told about`}
            icon="eye-off-outline"
          />
          <Fact
            icon="eye-off-outline"
            text={
              quiet.length === 1
                ? 'Members can’t see it yet. Fix the poster and showtimes, then tell everyone.'
                : 'Members can’t see these yet. Fix posters and backdrops, then tell everyone: they all appear at once, with one notification. To announce just one, open it below.'
            }
          />
          <TextField
            label="Notification (optional)"
            value={dropTitle}
            onChangeText={setDropTitle}
            placeholder={automatic}
            maxLength={120}
          />
          {custom !== '' && (
            <TextField label="Message" value={dropBody} onChangeText={setDropBody} placeholder="Are you in? RSVP in the app." maxLength={300} multiline />
          )}
          <View style={styles.buttons}>
            <Button
              title={quiet.length === 1 ? 'Tell everyone' : `Tell everyone (1 notification)`}
              icon="megaphone-outline"
              size="sm"
              loading={busy === 'announce'}
              onPress={tellEveryone}
            />
          </View>
        </Card>
      )}

      <Section title="Nights" count={live.length}>
        {live.length === 0 ? (
          <ThemedText type="small" themeColor="textSecondary">
            No movie night is on. Start the next one with New night.
          </ThemedText>
        ) : (
          <View>
            {live.map((event) => {
              const showtime = board.showtimes[event.id];
              const facts = {
                startsAt: showtime?.starts_at ?? null,
                showtimeOptions: (board.options[event.id] ?? []).length,
                participants: board.people[event.id] ?? [],
                unpaid: board.unpaid[event.id] ?? 0,
              };
              const badge = nightBadge(event, facts);
              return (
                <NightRow
                  key={event.id}
                  event={event}
                  line={showtime ? `${weekdayTime(showtime.starts_at)} · ${showtime.theater.name} · ${formatLabel(showtime)}` : nightLine(event, facts)}
                  sub={showtime ? nightLine(event, facts) : null}
                  badge={badge}
                  onPress={() => router.push(`/organizer/${event.id}` as Href)}
                />
              );
            })}
          </View>
        )}
        {pastCount > 0 && <Button title={`Past nights (${pastCount})`} size="sm" variant="secondary" onPress={() => router.push('/(tabs)/past' as Href)} />}
      </Section>

      {board.scheduled.length > 0 && (
        <Section title="Scheduled" count={board.scheduled.length}>
          <View>
            {board.scheduled.map((item) => (
              <ScheduledRow key={item.id} item={item} night={item.event_id ? titleOf.get(item.event_id) : undefined} busy={busy} run={run} />
            ))}
          </View>
        </Section>
      )}

      <Section title="Club">
        <View>
          <Row
            title="Members"
            subtitle={[`${active} active`, invited ? `${invited} invite${invited === 1 ? '' : 's'} open` : null, signedOut > 0 ? `${signedOut} not signed in` : null].filter(Boolean).join(' · ')}
            right={<Chevron />}
            onPress={() => router.push('/members' as Href)}
          />
          <Row title="Message the club" subtitle="Write to everyone, or to anyone you pick, now or later" right={<Chevron />} onPress={() => router.push('/notify' as Href)} />
        </View>
      </Section>

      {board.sent.length > 0 && (
        <Section title="Sent lately" count={board.sent.length}>
          <View>
            {board.sent.map((item) => {
              const expired = item.expires_at !== null && new Date(item.expires_at).getTime() <= Date.now();
              const lasts = expired ? 'Expired' : item.expires_at ? `Gone ${timeUntil(item.expires_at)}` : 'Stays until you remove it';
              return (
                <Row
                  key={item.batch}
                  title={item.title}
                  subtitle={`Seen by ${item.seen} of ${item.recipients} · ${lasts}`}
                  right={
                    <Button
                      title="Remove"
                      size="sm"
                      variant="secondary"
                      loading={busy === `remove:${item.batch}`}
                      onPress={() =>
                        confirmAction({
                          title: `Remove "${item.title}"?`,
                          message: "It disappears from everyone's Inbox. A notification that already popped up on a phone cannot be recalled.",
                          confirmLabel: 'Remove',
                          destructive: true,
                          onConfirm: () => void run(`remove:${item.batch}`, () => owner.removeAnnouncement(item.batch)),
                        })
                      }
                    />
                  }
                />
              );
            })}
          </View>
        </Section>
      )}
    </RefreshScreen>
  );
}

function Chevron() {
  const theme = useTheme();
  return <Ionicons name="chevron-forward" size={16} color={theme.textSecondary} />;
}

/** One night in the list: poster, title, where it stands, and what it needs. */
function NightRow({ event, line, sub, badge, onPress }: { event: EventRow; line: string; sub: string | null; badge: ReturnType<typeof nightBadge>; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [styles.night, { borderColor: theme.border }, pressed && styles.pressed]}>
      <Poster path={event.poster_path ?? event.movie.poster_path} width={44} />
      <View style={styles.text}>
        <ThemedText style={styles.title} numberOfLines={2}>
          {eventTitle(event)}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
          {line}
        </ThemedText>
        {sub ? (
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
            {sub}
          </ThemedText>
        ) : null}
        <View style={styles.badge}>
          <StatusBadge label={badge.label} tone={badge.tone} />
        </View>
      </View>
      <Chevron />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  buttons: { flexDirection: 'row', gap: Spacing.two, flexWrap: 'wrap' },
  night: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, paddingVertical: Spacing.two + 2, borderBottomWidth: StyleSheet.hairlineWidth },
  pressed: { opacity: 0.6 },
  text: { flex: 1, gap: 2 },
  title: { fontFamily: Font.serifBold, fontSize: 17, lineHeight: 22 },
  badge: { flexDirection: 'row', marginTop: 4 },
});
