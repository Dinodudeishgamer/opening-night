// Check-in at the theater. Dino only, full screen, one tap per person.
//
// Each row shows what Dino needs at the door: did they confirm, have they
// predicted, have they paid. Someone with nothing missing is checked in by
// tapping their row. Anyone else opens one sheet with only what is missing
// (their prediction, their ticket) and a single Check in, saved together in
// one step. Tapping someone already in opens the same sheet for anything
// left over, and Undo, so a mis-tap in the line never undoes a check-in.
//
// Made for a lobby with bad signal: a tap shows on its row at once and the
// next person can be tapped straight away. Only that row waits for the
// server; the page reloads quietly once the taps stop. A tap that fails puts
// its row back and says so.
//
// Whether someone has predicted is shown; what they predicted is not, so
// Dino stays as blind as everyone else until he has made his own.
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { buildPeople, type Person, useEventBundle } from '@/components/event/context';
import { eventTitle } from '@/components/event-card';
import { GuestAvatar, MemberAvatar } from '@/components/member-avatar';
import { ThemedText } from '@/components/themed-text';
import { BackHeader } from '@/components/ui/back-header';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { EmptyState } from '@/components/ui/empty-state';
import { Choices, Fact, SavedCopyNote, ScoreField, Sheet, useAction } from '@/components/ui/kit';
import { RefreshScreen } from '@/components/ui/refresh-screen';
import { StatusBadge } from '@/components/ui/status-badge';
import { TextField } from '@/components/ui/text-field';
import { Font, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { messageOf, owner } from '@/lib/api';
import { showAlert } from '@/lib/dialogs';
import { CONFIRMATION_LABEL, memberName, money, parseScore, timeOnly } from '@/lib/format';
import { checkInNotice, type DoorPatch, type DoorState, doorGroups, doorState, doorTodos, requestId, settleDoor } from '@/lib/organizer';
import { tidySeat } from '@/lib/seats';
import { useSession } from '@/lib/session';

/** How long after the last tap the page reloads from the server. */
const SETTLE_MS = 1200;

export default function CheckInScreen() {
  const theme = useTheme();
  const { id, walkin } = useLocalSearchParams<{ id: string; walkin?: string }>();
  const { me, isOwner, members, memberById } = useSession();
  // Reloaded after every tap, so it leaves out the settings and their QR picture.
  const { bundle, state, savedAt, refresh } = useEventBundle(id, { withSettings: false });
  const [open, setOpen] = useState<Person | null>(null);
  // Opened from the Organizer's "Add a walk-in", the sheet is already up.
  const [walkIn, setWalkIn] = useState(walkin === '1');
  const [patches, setPatches] = useState<Record<string, DoorPatch>>({});
  const [working, setWorking] = useState<Record<string, boolean>>({});

  // Whether each person has predicted comes from the organizer's roster: the
  // predictions themselves are hidden from Dino until he has made his own.
  // Until it has loaded, nobody is assumed to have predicted, so a tap asks
  // rather than skipping someone's prediction.
  const [predicted, setPredicted] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (!isOwner || !bundle) return;
    let current = true;
    owner
      .roster(id)
      .then((roster) => {
        if (current) setPredicted(new Set(roster.filter((row) => row.has_prediction).map((row) => row.participant_id)));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [id, isOwner, bundle]);

  // One quiet reload once the taps stop, rather than one per tap.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reloadSoon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void refresh(), SETTLE_MS);
  }, [refresh]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const people = useMemo(() => (bundle && me ? buildPeople(bundle, me, memberById) : []), [bundle, me, memberById]);
  const serverState = useCallback(
    (person: Person): DoorState => ({
      checkedIn: person.participant.checked_in_at !== null,
      predicted: predicted?.has(person.participant.id) ?? false,
      paid: person.charge?.status === 'paid',
    }),
    [predicted],
  );

  // As fresh loads arrive, the server takes over from the taps it has caught up with.
  useEffect(() => {
    const byId = new Map(people.map((person) => [person.participant.id, person]));
    setPatches((current) => {
      const next = settleDoor(current, (pid) => {
        const person = byId.get(pid);
        return person && !working[pid] ? serverState(person) : undefined;
      });
      // Rows still waiting on the server keep their patch as it is.
      for (const pid of Object.keys(working)) if (current[pid]) next[pid] = current[pid];
      return next;
    });
  }, [people, serverState, working]);

  if (!isOwner) {
    return (
      <RefreshScreen onRefresh={refresh} edges={['top', 'bottom', 'left', 'right']}>
        <BackHeader />
        <EmptyState icon="🔒" title="Organizer only" />
      </RefreshScreen>
    );
  }
  if (!bundle) {
    return (
      <RefreshScreen onRefresh={refresh} edges={['top', 'bottom', 'left', 'right']}>
        <BackHeader />
        <EmptyState loading={state === 'loading'} icon="🎞️" title={state === 'loading' ? 'Loading' : 'Could not load this movie night'} />
      </RefreshScreen>
    );
  }

  const { event } = bundle;
  const ended = event.ended_at !== null;
  const notice = checkInNotice(event);
  const shown = (person: Person) => doorState(serverState(person), patches[person.participant.id]);
  const todosOf = (person: Person) => {
    const now = shown(person);
    return doorTodos({ predicted: now.predicted, charge: person.charge ? { status: now.paid ? 'paid' : 'unpaid' } : null }, ended);
  };
  // Expected first (confirmed, then undecided), then the people who said no, who can still turn up.
  const rank = (person: Person) =>
    person.participant.confirmation_status === 'attending' ? 0 : person.participant.rsvp_status === 'cant_go' || person.participant.confirmation_status === 'not_attending' ? 2 : 1;
  const list = [...people].sort((a, b) => rank(a) - rank(b));
  const groups = doorGroups(list, (person) => ({ checkedIn: shown(person).checkedIn, declined: rank(person) === 2 }));
  const checkedIn = people.filter((person) => shown(person).checkedIn).length;
  const onList = new Set(people.filter((person) => person.member).map((person) => person.member!.id));

  const row = (person: Person) => {
    const p = person.participant;
    const now = shown(person);
    const todos = todosOf(person);
    const waiting = working[p.id] === true;
    return (
      <Pressable
        key={p.id}
        onPress={() => tap(person)}
        disabled={waiting || !event.selected_showtime_id}
        accessibilityRole="button"
        accessibilityLabel={now.checkedIn ? `${person.name}, checked in` : `Check in ${person.name}`}>
        <Card style={[styles.row, now.checkedIn && { borderColor: theme.success }]}>
          {person.guest ? <GuestAvatar name={person.name} size={44} /> : <MemberAvatar member={person.member} size={44} />}
          <View style={styles.text}>
            <ThemedText style={styles.name}>{person.name}</ThemedText>
            {person.note && <ThemedText type="small" themeColor="textSecondary">{person.note}</ThemedText>}
            <View style={styles.badges}>
              <StatusBadge
                label={p.confirmation_status ? CONFIRMATION_LABEL[p.confirmation_status] : p.rsvp_status === 'cant_go' ? "Can't Go" : 'No answer'}
                tone={p.confirmation_status === 'attending' ? 'success' : 'muted'}
              />
              {predicted !== null && (
                <StatusBadge label={now.predicted ? 'Predicted' : 'No prediction'} tone={now.predicted ? 'success' : ended ? 'muted' : 'warning'} />
              )}
              {person.charge && (
                <StatusBadge
                  label={now.paid ? 'Paid' : person.charge.claimed_paid_at ? `Says paid ${money(person.charge.amount_cents)}` : `Owes ${money(person.charge.amount_cents)}`}
                  tone={now.paid ? 'success' : person.charge.claimed_paid_at ? 'accent' : 'danger'}
                />
              )}
            </View>
          </View>
          {waiting ? (
            <ActivityIndicator style={styles.state} color={theme.textSecondary} />
          ) : (
            <Ionicons
              name={now.checkedIn ? (todos.any ? 'checkmark-circle-outline' : 'checkmark-circle') : todos.any ? 'create-outline' : 'ellipse-outline'}
              size={34}
              color={now.checkedIn ? theme.success : todos.any ? theme.warning : theme.textSecondary}
            />
          )}
        </Card>
      </Pressable>
    );
  };

  /** Shows the change on the row at once, sends it, and puts the row back if it fails. */
  function send(person: Person, patch: DoorPatch, call: () => Promise<string | null>) {
    const pid = person.participant.id;
    setPatches((current) => ({ ...current, [pid]: { ...current[pid], ...patch } }));
    setWorking((current) => ({ ...current, [pid]: true }));
    call()
      .then((problem) => {
        if (problem) showAlert(person.name, problem);
      })
      .catch((error) => {
        setPatches((current) => {
          const { [pid]: _dropped, ...rest } = current;
          return rest;
        });
        showAlert(`${person.name}: that did not go through`, `${messageOf(error)}\n\nTheir row is back as it was. Try again.`);
      })
      .finally(() => {
        setWorking((current) => {
          const { [pid]: _done, ...rest } = current;
          return rest;
        });
        reloadSoon();
      });
  }

  function checkIn(person: Person, prediction: number | null, paid: boolean) {
    const patch: DoorPatch = { checkedIn: true };
    if (prediction !== null) patch.predicted = true;
    if (paid) patch.paid = true;
    send(person, patch, async () => {
      const result = await owner.doorCheckIn(person.participant.id, prediction, paid);
      if (result.prediction === 'kept') return 'They made their own prediction on their phone, so theirs was kept. The one you typed was not saved.';
      if (paid && result.charge !== 'paid') {
        // The row must not go on saying Paid.
        setPatches((current) => ({ ...current, [person.participant.id]: { ...current[person.participant.id], paid: undefined } }));
        return 'They have no ticket charge to mark paid. Check the amounts in Manage.';
      }
      return null;
    });
  }

  function undo(person: Person) {
    send(person, { checkedIn: false }, async () => {
      await owner.undoCheckIn(person.participant.id);
      return null;
    });
  }

  function tap(person: Person) {
    if (!shown(person).checkedIn && !todosOf(person).any && predicted !== null) checkIn(person, null, false);
    else setOpen(person);
  }

  return (
    <RefreshScreen onRefresh={refresh} edges={['top', 'bottom', 'left', 'right']}>
      <BackHeader title="Check-in" />
      <View>
        <ThemedText style={styles.title}>{eventTitle(event)}</ThemedText>
        <ThemedText themeColor="textSecondary">
          {checkedIn} checked in · {people.filter((person) => person.participant.confirmation_status === 'attending').length} confirmed
        </ThemedText>
      </View>
      <SavedCopyNote savedAt={savedAt} />
      {notice && <Fact icon="alert-circle-outline" tone={notice.tone} text={notice.text} />}

      {groups.toArrive.length > 0 && <GroupLabel text={`Still to arrive · ${groups.toArrive.length}`} />}
      {groups.toArrive.map(row)}
      {groups.declined.length > 0 && <GroupLabel text={`Said they're not coming · ${groups.declined.length}`} />}
      {groups.declined.map(row)}
      {groups.checkedIn.length > 0 && <GroupLabel text={`Checked in · ${groups.checkedIn.length}`} />}
      {groups.checkedIn.map(row)}

      {event.selected_showtime_id && <Button title="Add a walk-in" icon="person-add-outline" variant="secondary" onPress={() => setWalkIn(true)} />}

      {open && (
        <DoorSheet
          key={open.participant.id}
          person={open}
          checkedIn={shown(open).checkedIn}
          todos={predicted === null ? { prediction: !ended, payment: open.charge?.status === 'unpaid', any: true } : todosOf(open)}
          onClose={() => setOpen(null)}
          onCheckIn={(prediction, paid) => checkIn(open, prediction, paid)}
          onUndo={() => undo(open)}
        />
      )}

      <WalkInSheet
        visible={walkIn}
        onClose={() => setWalkIn(false)}
        eventId={event.id}
        ticketsBought={event.tickets_purchased_at !== null}
        candidates={members.filter((member) => member.status === 'active' && !onList.has(member.id)).map((member) => ({ id: member.id, name: memberName(member) }))}
        hosts={members.filter((member) => member.status === 'active').map((member) => ({ id: member.id, name: memberName(member) }))}
        onDone={refresh}
      />
    </RefreshScreen>
  );
}

function GroupLabel({ text }: { text: string }) {
  return (
    <ThemedText type="smallBold" themeColor="textSecondary" style={styles.group}>
      {text}
    </ThemedText>
  );
}

/**
 * One person at the door: only what they are missing, and one button that
 * saves it all with the check-in. For someone already in: the leftovers, and
 * Undo. It closes at once; the row shows the change while it is sent.
 */
function DoorSheet({
  person, checkedIn, todos, onClose, onCheckIn, onUndo,
}: {
  person: Person;
  checkedIn: boolean;
  todos: { prediction: boolean; payment: boolean; any: boolean };
  onClose: () => void;
  onCheckIn: (prediction: number | null, paid: boolean) => void;
  onUndo: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [paid, setPaid] = useState(false);
  const checkedAt = person.participant.checked_in_at;
  const prediction = draft.trim() === '' ? null : parseScore(draft);
  const valid = draft.trim() === '' || prediction !== null;
  const changed = prediction !== null || paid;

  const save = () => {
    onCheckIn(todos.prediction ? prediction : null, todos.payment && paid);
    onClose();
  };

  return (
    <Sheet visible title={checkedIn ? person.name : `Check in ${person.name}`} onClose={onClose}>
      {person.note && <ThemedText themeColor="textSecondary">{person.note}</ThemedText>}
      {checkedIn && <Fact icon="checkmark-circle" tone="success" text={checkedAt ? `Checked in at ${timeOnly(checkedAt)}.` : 'Checked in.'} />}

      {todos.prediction && (
        <>
          <ScoreField label="Their prediction" value={draft} onChangeText={setDraft} autoFocus={!checkedIn} />
          <ThemedText type="small" themeColor="textSecondary">
            {checkedIn ? 'Locked in once saved, like any prediction.' : 'Leave it blank to check them in without one. Locked in once saved.'}
          </ThemedText>
        </>
      )}

      {todos.payment && person.charge && (
        <>
          <ThemedText type="smallBold">
            Ticket · {money(person.charge.amount_cents)}
            {person.charge.claimed_paid_at ? ' · they say they sent it' : ''}
          </ThemedText>
          <Choices<'owes' | 'paid'>
            options={[{ value: 'owes', label: 'Not paid yet' }, { value: 'paid', label: 'Paid' }]}
            value={paid ? 'paid' : 'owes'}
            onChange={(value) => setPaid(value === 'paid')}
          />
        </>
      )}

      {checkedIn && !todos.any && <ThemedText themeColor="textSecondary">Nothing missing.</ThemedText>}

      {!checkedIn ? (
        <Button title="Check in" icon="checkmark" onPress={save} disabled={!valid} />
      ) : (
        todos.any && <Button title="Save" onPress={save} disabled={!valid || !changed} />
      )}
      {checkedIn && (
        <Button
          title="Undo check-in"
          variant="destructiveOutline"
          onPress={() => {
            onUndo();
            onClose();
          }}
        />
      )}
    </Sheet>
  );
}

function WalkInSheet({
  visible, onClose, eventId, ticketsBought, candidates, hosts, onDone,
}: {
  visible: boolean;
  onClose: () => void;
  eventId: string;
  ticketsBought: boolean;
  candidates: { id: string; name: string }[];
  hosts: { id: string; name: string }[];
  onDone: () => Promise<void>;
}) {
  const [kind, setKind] = useState<'member' | 'guest'>('guest');
  const [memberId, setMemberId] = useState<string | null>(null);
  const [guestName, setGuestName] = useState('');
  const [hostId, setHostId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [seat, setSeat] = useState('');
  const [paid, setPaid] = useState(false);
  const { busy, run } = useAction(onDone);
  const prediction = draft.trim() === '' ? null : parseScore(draft);
  const ready = (kind === 'member' ? memberId !== null : guestName.trim() !== '' && hostId !== null) && (draft.trim() === '' || prediction !== null);

  // One id per walk-in, kept through retries so a lost answer never adds them twice.
  const request = useRef(requestId());

  const add = async () => {
    const who = kind === 'member' ? { memberId: memberId! } : { guestName: guestName.trim(), hostMemberId: hostId! };
    const added = () => owner.walkIn(eventId, request.current, who, { prediction, seat: tidySeat(seat), paid });
    if (await run('add', added)) {
      request.current = requestId();
      setMemberId(null);
      setGuestName('');
      setHostId(null);
      setDraft('');
      setSeat('');
      setPaid(false);
      onClose();
    }
  };

  return (
    <Sheet visible={visible} title="Add a walk-in" onClose={onClose}>
      <Choices<'member' | 'guest'> options={[{ value: 'guest', label: 'A guest' }, { value: 'member', label: 'A member' }]} value={kind} onChange={setKind} />
      {kind === 'member' ? (
        candidates.length === 0 ? (
          <ThemedText type="small" themeColor="textSecondary">Every active member is already on the list above.</ThemedText>
        ) : (
          <View style={styles.badges}>
            {candidates.map((member) => (
              <Chip key={member.id} label={member.name} selected={memberId === member.id} onPress={() => setMemberId(member.id)} />
            ))}
          </View>
        )
      ) : (
        <>
          <TextField label="Guest's name" value={guestName} onChangeText={setGuestName} autoCapitalize="words" maxLength={60} />
          <ThemedText type="smallBold">Who brought them?</ThemedText>
          <View style={styles.badges}>
            {hosts.map((member) => (
              <Chip key={member.id} label={member.name} selected={hostId === member.id} onPress={() => setHostId(member.id)} />
            ))}
          </View>
        </>
      )}
      <ScoreField label="Their prediction (optional)" value={draft} onChangeText={setDraft} />
      <TextField label="Seat (optional)" value={seat} onChangeText={setSeat} placeholder="F12" autoCapitalize="characters" autoCorrect={false} maxLength={20} />
      {ticketsBought && (
        <Choices<'owes' | 'paid'>
          options={[{ value: 'owes', label: 'Owes for the ticket' }, { value: 'paid', label: 'Paid already' }]}
          value={paid ? 'paid' : 'owes'}
          onChange={(value) => setPaid(value === 'paid')}
        />
      )}
      <Fact
        icon="information-circle-outline"
        text={ticketsBought ? 'They are added as attending, checked in, and charged the same as everyone else. You can change the amount afterwards.' : 'They are added as attending and checked in. They get a charge when you record the tickets.'}
      />
      <Button title="Add and check in" onPress={add} loading={busy === 'add'} disabled={!ready} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: Font.serifBold, fontSize: 24, lineHeight: 30 },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  text: { flex: 1, gap: 2 },
  name: { fontFamily: Font.bold, fontSize: 17, lineHeight: 22 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one + 2, marginTop: 2 },
  state: { width: 34, height: 34 },
  group: { textTransform: 'uppercase', letterSpacing: 1, marginTop: Spacing.two },
});
