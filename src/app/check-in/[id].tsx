// Check-in at the theater. Dino only, full screen, one tap per person.
//
// Each row shows what Dino needs at the door: did they confirm, have they
// predicted, have they paid. Someone with nothing missing is checked in by
// tapping their row. Anyone else opens one sheet with only what is missing
// (their prediction, their ticket) and a single Check in, saved together in
// one step. Tapping someone already in opens the same sheet for anything
// left over, and Undo, so a mis-tap in the line never undoes a check-in.
//
// Whether someone has predicted is shown; what they predicted is not, so
// Dino stays as blind as everyone else until he has made his own.
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { buildPeople, type Person, useEventBundle } from '@/components/event/context';
import { eventTitle } from '@/components/event-card';
import { GuestAvatar, MemberAvatar } from '@/components/member-avatar';
import { ThemedText } from '@/components/themed-text';
import { BackHeader } from '@/components/ui/back-header';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { EmptyState } from '@/components/ui/empty-state';
import { Choices, Fact, ScoreField, Sheet, useAction } from '@/components/ui/kit';
import { RefreshScreen } from '@/components/ui/refresh-screen';
import { StatusBadge } from '@/components/ui/status-badge';
import { TextField } from '@/components/ui/text-field';
import { Font, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { actions, type DoorCheckIn, owner } from '@/lib/api';
import { showAlert } from '@/lib/dialogs';
import { CONFIRMATION_LABEL, memberName, money, parseScore, timeOnly } from '@/lib/format';
import { doorTodos } from '@/lib/organizer';
import { tidySeat } from '@/lib/seats';
import { useSession } from '@/lib/session';

export default function CheckInScreen() {
  const theme = useTheme();
  const { id, walkin } = useLocalSearchParams<{ id: string; walkin?: string }>();
  const { me, isOwner, members, memberById } = useSession();
  const { bundle, state, refresh } = useEventBundle(id);
  const { busy, run } = useAction(refresh);
  const [open, setOpen] = useState<Person | null>(null);
  // Opened from the Organizer's "Add a walk-in", the sheet is already up.
  const [walkIn, setWalkIn] = useState(walkin === '1');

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

  const people = useMemo(() => (bundle && me ? buildPeople(bundle, me, memberById) : []), [bundle, me, memberById]);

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
  const hasPrediction = (person: Person) => predicted?.has(person.participant.id) ?? false;
  const todosOf = (person: Person) => doorTodos({ predicted: hasPrediction(person), charge: person.charge }, ended);
  // Expected first (confirmed, then undecided), then the people who said no, who can still turn up.
  const rank = (person: Person) =>
    person.participant.confirmation_status === 'attending' ? 0 : person.participant.rsvp_status === 'cant_go' || person.participant.confirmation_status === 'not_attending' ? 2 : 1;
  const list = [...people].sort((a, b) => rank(a) - rank(b));
  const checkedIn = people.filter((person) => person.participant.checked_in_at).length;
  const onList = new Set(people.filter((person) => person.member).map((person) => person.member!.id));

  function tap(person: Person) {
    if (!person.participant.checked_in_at && !todosOf(person).any && predicted !== null) {
      void run(person.participant.id, () => owner.doorCheckIn(person.participant.id, null, false));
    } else {
      setOpen(person);
    }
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
      {!event.selected_showtime_id && <Fact icon="alert-circle-outline" tone="warning" text="Select a showtime before checking anyone in." />}

      {list.map((person) => {
        const p = person.participant;
        const checked = p.checked_in_at !== null;
        const todos = todosOf(person);
        return (
          <Pressable
            key={p.id}
            onPress={() => tap(person)}
            disabled={busy !== null || !event.selected_showtime_id}
            accessibilityRole="button"
            accessibilityLabel={checked ? `${person.name}, checked in` : `Check in ${person.name}`}>
            <Card style={[styles.row, checked && { borderColor: theme.success }]}>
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
                    <StatusBadge label={hasPrediction(person) ? 'Predicted' : 'No prediction'} tone={hasPrediction(person) ? 'success' : ended ? 'muted' : 'warning'} />
                  )}
                  {person.charge && (
                    <StatusBadge
                      label={person.charge.status === 'paid' ? 'Paid' : `Owes ${money(person.charge.amount_cents)}`}
                      tone={person.charge.status === 'paid' ? 'success' : 'danger'}
                    />
                  )}
                </View>
              </View>
              <Ionicons
                name={checked ? (todos.any ? 'checkmark-circle-outline' : 'checkmark-circle') : todos.any ? 'create-outline' : 'ellipse-outline'}
                size={34}
                color={checked ? theme.success : todos.any ? theme.warning : theme.textSecondary}
              />
            </Card>
          </Pressable>
        );
      })}

      {event.selected_showtime_id && <Button title="Add a walk-in" icon="person-add-outline" variant="secondary" onPress={() => setWalkIn(true)} />}

      {open && (
        <DoorSheet
          key={open.participant.id}
          person={open}
          todos={predicted === null ? { prediction: !ended, payment: open.charge?.status === 'unpaid', any: true } : todosOf(open)}
          onClose={() => setOpen(null)}
          onDone={refresh}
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

/**
 * One person at the door: only what they are missing, and one button that
 * saves it all with the check-in. For someone already in: the leftovers, and
 * Undo.
 */
function DoorSheet({
  person, todos, onClose, onDone,
}: {
  person: Person;
  todos: { prediction: boolean; payment: boolean; any: boolean };
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [draft, setDraft] = useState('');
  const [paid, setPaid] = useState(false);
  const { busy, run } = useAction(onDone);
  const checkedAt = person.participant.checked_in_at;
  const prediction = draft.trim() === '' ? null : parseScore(draft);
  const valid = draft.trim() === '' || prediction !== null;
  const changed = prediction !== null || paid;

  const save = async () => {
    let result: DoorCheckIn | null = null;
    const ok = await run('save', async () => {
      result = await owner.doorCheckIn(person.participant.id, todos.prediction ? prediction : null, todos.payment && paid);
    });
    if (!ok) return;
    onClose();
    const done = result as DoorCheckIn | null;
    if (done?.prediction === 'kept') {
      showAlert('They had already predicted', `${person.name} made their own prediction on their phone, so theirs was kept. The one you typed was not saved.`);
    } else if (todos.payment && paid && done?.charge !== 'paid') {
      showAlert('Not marked paid', `${person.name} has no ticket charge to mark. Check the amounts in Manage.`);
    }
  };

  return (
    <Sheet visible title={checkedAt ? person.name : `Check in ${person.name}`} onClose={onClose}>
      {person.note && <ThemedText themeColor="textSecondary">{person.note}</ThemedText>}
      {checkedAt && <Fact icon="checkmark-circle" tone="success" text={`Checked in at ${timeOnly(checkedAt)}.`} />}

      {todos.prediction && (
        <>
          <ScoreField label="Their prediction" value={draft} onChangeText={setDraft} autoFocus={!checkedAt} />
          <ThemedText type="small" themeColor="textSecondary">
            {checkedAt ? 'Locked in once saved, like any prediction.' : 'Leave it blank to check them in without one. Locked in once saved.'}
          </ThemedText>
        </>
      )}

      {todos.payment && person.charge && (
        <>
          <ThemedText type="smallBold">Ticket · {money(person.charge.amount_cents)}</ThemedText>
          <Choices<'owes' | 'paid'>
            options={[{ value: 'owes', label: 'Not paid yet' }, { value: 'paid', label: 'Paid' }]}
            value={paid ? 'paid' : 'owes'}
            onChange={(value) => setPaid(value === 'paid')}
          />
        </>
      )}

      {checkedAt && !todos.any && <ThemedText themeColor="textSecondary">Nothing missing.</ThemedText>}

      {!checkedAt ? (
        <Button title="Check in" icon="checkmark" onPress={save} loading={busy === 'save'} disabled={!valid || busy !== null} />
      ) : (
        todos.any && <Button title="Save" onPress={save} loading={busy === 'save'} disabled={!valid || !changed || busy !== null} />
      )}
      {checkedAt && (
        <Button
          title="Undo check-in"
          variant="destructiveOutline"
          loading={busy === 'undo'}
          disabled={busy !== null}
          onPress={async () => {
            if (await run('undo', () => owner.undoCheckIn(person.participant.id))) onClose();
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

  const add = async () => {
    const who = kind === 'member' ? { memberId: memberId! } : { guestName: guestName.trim(), hostMemberId: hostId! };
    const added = async () => {
      const participantId = await owner.addWalkIn(eventId, who, prediction);
      // The seat and the money, in the same step, as at the door.
      if (tidySeat(seat)) await actions.setSeat(participantId, tidySeat(seat));
      if (paid) {
        const charge = await owner.chargeFor(participantId);
        if (charge) await owner.setChargePaid(charge, true);
      }
    };
    if (await run('add', added)) {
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
});
