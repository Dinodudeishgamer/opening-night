// The Organizer's reading of a night: one line on where it stands and a
// badge for what it needs, and who a message "to the confirmed" reaches.
// Pure; no React Native.
import type { ConfirmationStatus, EventRow, RsvpStatus } from './types.ts';
import { confirmationOpen, rsvpOpen, stageOf } from './stage.ts';

export type Tone = 'success' | 'warning' | 'danger' | 'muted' | 'accent';

export interface NightFacts {
  /** When the selected showtime starts, if one is selected. */
  startsAt: string | null;
  showtimeOptions: number;
  participants: { rsvp_status: RsvpStatus | null; confirmation_status: ConfirmationStatus | null; checked_in_at: string | null; seat_label: string | null }[];
  unpaid: number;
}

type Night = Pick<
  EventRow,
  'rsvp_deadline' | 'selected_showtime_id' | 'tickets_purchased_at' | 'ended_at' | 'confirmation_deadline' | 'voting_closed_at' | 'announced_at'
>;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What a night needs from Dino, as a short badge, and how loudly. */
export function nightBadge(event: Night, facts: NightFacts, now: Date = new Date()): { label: string; tone: Tone } {
  const coming = facts.participants.filter((p) => p.rsvp_status === 'going' || p.rsvp_status === 'maybe');
  const owes = facts.unpaid > 0 ? `${facts.unpaid} unpaid` : null;
  if (!event.announced_at && !event.ended_at) return { label: facts.showtimeOptions === 0 ? 'Not announced · add showtimes' : 'Not announced', tone: 'accent' };

  switch (stageOf(event, now)) {
    case 'rsvp':
    case 'voting':
      if (facts.showtimeOptions === 0) return { label: 'Add showtimes', tone: 'warning' };
      if (event.voting_closed_at || !rsvpOpen(event, now)) return { label: 'Pick the showtime', tone: 'warning' };
      return { label: 'Waiting on members', tone: 'muted' };
    case 'confirming': {
      const waiting = coming.filter((p) => p.confirmation_status === null).length;
      if (waiting > 0 && confirmationOpen(event, now)) return { label: 'Waiting on members', tone: 'muted' };
      return { label: 'Buy the tickets', tone: 'warning' };
    }
    case 'ticketed': {
      if (facts.startsAt && new Date(facts.startsAt).getTime() <= now.getTime()) return { label: 'End the night', tone: 'warning' };
      const seated = facts.participants.filter((p) => p.confirmation_status === 'attending' || p.checked_in_at);
      const missing = seated.some((p) => !p.seat_label);
      const label = [missing ? 'Seats to enter' : null, owes].filter(Boolean).join(' · ');
      return label ? { label, tone: 'warning' } : { label: 'All set', tone: 'success' };
    }
    case 'rating':
      return owes ? { label: owes, tone: 'warning' } : { label: 'Ratings open', tone: 'success' };
    case 'past':
      return owes ? { label: owes, tone: 'warning' } : { label: 'Done', tone: 'muted' };
  }
}

/** Where a night stands, in a few words, under its title. */
export function nightLine(event: Night, facts: NightFacts, now: Date = new Date()): string {
  const coming = facts.participants.filter((p) => p.rsvp_status === 'going' || p.rsvp_status === 'maybe').length;
  switch (stageOf(event, now)) {
    case 'rsvp':
      return `${event.announced_at ? 'RSVP open' : 'Posted quietly'} · ${coming} coming · ${plural(facts.showtimeOptions, 'showtime')}`;
    case 'voting':
      return `RSVP closed · ${coming} coming · ${plural(facts.showtimeOptions, 'showtime')}`;
    case 'confirming': {
      const answered = facts.participants.filter((p) => (p.rsvp_status === 'going' || p.rsvp_status === 'maybe') && p.confirmation_status !== null).length;
      return `Confirming · ${answered} of ${coming} answered`;
    }
    case 'ticketed':
      return `Tickets bought · ${facts.participants.filter((p) => p.confirmation_status === 'attending').length} confirmed`;
    case 'rating':
    case 'past':
      return `Ended · ${facts.participants.filter((p) => p.checked_in_at).length} were there`;
  }
}

/** Who a message about one night can go to. */
export type Audience = 'everyone' | 'coming' | 'confirmed' | 'waiting' | 'unpaid' | 'pick';

export const AUDIENCE_LABEL: Record<Audience, string> = {
  everyone: 'Everyone',
  coming: 'Going + Maybe',
  confirmed: 'Confirmed',
  waiting: 'No answer yet',
  unpaid: 'Unpaid',
  pick: 'Picked people',
};

export interface AudienceInput {
  /** Active members of the club. */
  members: string[];
  me: string;
  selected: boolean;
  participants: { id: string; member_id: string | null; guest_id: string | null; rsvp_status: RsvpStatus | null; confirmation_status: ConfirmationStatus | null; checked_in_at: string | null }[];
  /** A guest's host: the guest's messages go to them. */
  hostOf: (guestId: string) => string | null | undefined;
  unpaidParticipants: Set<string>;
}

/** The members a message to `audience` reaches: guests count as their host, nobody twice, never Dino himself. */
export function audienceMembers(audience: Exclude<Audience, 'pick'>, input: AudienceInput): string[] {
  const active = new Set(input.members);
  const coming = (p: AudienceInput['participants'][number]) => p.rsvp_status === 'going' || p.rsvp_status === 'maybe';
  let people: AudienceInput['participants'];
  if (audience === 'everyone') return input.members.filter((id) => id !== input.me);
  if (audience === 'coming') people = input.participants.filter(coming);
  else if (audience === 'confirmed') people = input.participants.filter((p) => p.confirmation_status === 'attending' || p.checked_in_at !== null);
  else if (audience === 'unpaid') people = input.participants.filter((p) => input.unpaidParticipants.has(p.id));
  else if (input.selected) people = input.participants.filter((p) => coming(p) && p.confirmation_status === null && p.checked_in_at === null);
  else {
    // Before the showtime is picked, "no answer" is anyone who has not RSVPed at all.
    const answered = new Set(input.participants.filter((p) => p.member_id && p.rsvp_status).map((p) => p.member_id));
    return input.members.filter((id) => id !== input.me && !answered.has(id));
  }
  const ids = people.map((p) => p.member_id ?? (p.guest_id ? input.hostOf(p.guest_id) : null)).filter((id): id is string => !!id && active.has(id) && id !== input.me);
  return [...new Set(ids)];
}

/**
 * What is still missing for someone at the door: their prediction (until the
 * night ends, when predictions close) and an unpaid ticket. Nothing missing
 * means one tap checks them in.
 */
export function doorTodos(person: { predicted: boolean; charge?: { status: 'paid' | 'unpaid' } | null }, ended: boolean): { prediction: boolean; payment: boolean; any: boolean } {
  const prediction = !person.predicted && !ended;
  const payment = person.charge?.status === 'unpaid';
  return { prediction, payment, any: prediction || payment };
}

/** What the check-in list shows for one person: in or not, predicted, ticket paid. */
export interface DoorState {
  checkedIn: boolean;
  predicted: boolean;
  paid: boolean;
}

/** What a tap at the door has changed, shown at once while the server catches up. */
export type DoorPatch = Partial<DoorState>;

/** The server's state with the taps it has not caught up with yet on top. */
export function doorState(server: DoorState, patch: DoorPatch | undefined): DoorState {
  const out = { ...server };
  for (const key of Object.keys(patch ?? {}) as (keyof DoorState)[]) {
    if (patch![key] !== undefined) out[key] = patch![key]!;
  }
  return out;
}

/**
 * Drops each part of each patch the server now agrees with, so a fresh load
 * takes over field by field (the roster and the event load separately, so
 * one may agree before the other). A person the server no longer lists loses
 * their patch.
 */
export function settleDoor(patches: Record<string, DoorPatch>, server: (id: string) => DoorState | undefined): Record<string, DoorPatch> {
  const left: Record<string, DoorPatch> = {};
  for (const [id, patch] of Object.entries(patches)) {
    const now = server(id);
    if (!now) continue;
    const rest: DoorPatch = {};
    for (const key of Object.keys(patch) as (keyof DoorState)[]) {
      if (patch[key] !== undefined && patch[key] !== now[key]) rest[key] = patch[key];
    }
    if (Object.keys(rest).length > 0) left[id] = rest;
  }
  return left;
}

/**
 * A fresh id for one attempt at something that must not happen twice (a
 * walk-in): the phone keeps it across retries, so the server can tell a
 * retry from a new request. Shaped like a v4 UUID; not a secret.
 */
export function requestId(random: () => number = Math.random): string {
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(random() * 16).toString(16)).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${(8 + Math.floor(random() * 4)).toString(16)}${hex(3)}-${hex(12)}`;
}

/**
 * The check-in list in three groups: who is still to arrive (in the order
 * given), who said they are not coming (they may still turn up), and who is
 * already in. Someone moves to the last group the moment they are tapped in.
 */
export function doorGroups<T>(items: T[], state: (item: T) => { checkedIn: boolean; declined: boolean }): { toArrive: T[]; declined: T[]; checkedIn: T[] } {
  const groups = { toArrive: [] as T[], declined: [] as T[], checkedIn: [] as T[] };
  for (const item of items) {
    const now = state(item);
    (now.checkedIn ? groups.checkedIn : now.declined ? groups.declined : groups.toArrive).push(item);
  }
  return groups;
}

/** What the check-in screen warns about before the first tap, if anything. */
export function checkInNotice(event: Pick<EventRow, 'selected_showtime_id' | 'tickets_purchased_at' | 'ended_at'>): { text: string; tone: Tone } | null {
  if (!event.selected_showtime_id) return { text: 'Select a showtime before checking anyone in.', tone: 'warning' };
  if (!event.tickets_purchased_at && !event.ended_at) {
    return { text: 'Tickets are not recorded yet, so nobody has a charge to mark paid here. Record them in Manage first to take payment at the door.', tone: 'warning' };
  }
  return null;
}

/**
 * The warning on End the night: who is confirmed but not checked in. Ending
 * the night without them means they cannot rate and their prediction does
 * not count, so Dino sees their names first. Null when everyone is in.
 */
export function endNightWarning(missing: string[]): string | null {
  if (missing.length === 0) return null;
  const names = missing.length <= 6 ? missing.join(', ') : `${missing.slice(0, 5).join(', ')} and ${missing.length - 5} more`;
  return `Not checked in yet: ${names}. If they were there, check them in first: until then they cannot rate, and their predictions do not count.`;
}

/** Where a ticket charge stands: paid, said to be sent and waiting for Dino, or owed. */
export function chargeState(charge: { status: 'paid' | 'unpaid'; claimed_paid_at?: string | null }): 'paid' | 'claimed' | 'unpaid' {
  if (charge.status === 'paid') return 'paid';
  return charge.claimed_paid_at ? 'claimed' : 'unpaid';
}
