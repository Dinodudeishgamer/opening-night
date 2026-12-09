// Unit tests for the app's pure logic.
//
//   npm run test:lib
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ARRIVE_EARLY_MINUTES, arriveBy, DATE_LOCALE, dayTime, firstEmoji, isInviteCodeComplete, memberName, money, parseMoney, parseScore, score, timeUntil, tmdbImage, formatLabel, isCinemark } from '../format.ts';
import { bySeat, isShowday, tidySeat } from '../seats.ts';
import { byYear, happensAt, soonestFirst } from '../order.ts';
import { inboxShows, inboxTarget } from '../inbox.ts';
import { audienceMembers, chargeState, checkInNotice, doorGroups, endNightWarning, doorState, doorTodos, nightBadge, nightLine, requestId, settleDoor } from '../organizer.ts';
import { ANDROID_INSTALL_LINK, appleCashLink, letterboxdLink, calendarEnd, calendarLocation, calendarNotes, INSTALL_LINK, inviteMessage, mapsLink, trailerLink, venmoLinks } from '../links.ts';
import { confirmationOpen, isPast, ownerNextStep, predictionOpen, ratingOpen, rsvpOpen, stageOf } from '../stage.ts';
import { forgetSettings, readSavedSettings, SETTINGS_KEY, settingsWithFallback } from '../settings-cache.ts';
import { runBatch } from '../batch.ts';
import { forgetSaved, loadOrSaved, readCopy, SAVED_PREFIX } from '../offline-cache.ts';
import { type DoorCall, flush, patchOf } from '../outbox.ts';
import { eventStats, memberTotals, summarize, tiedNames, verdict } from '../stats.ts';

const NOW = new Date('2026-10-05T12:00:00Z');
const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();

// --- format -----------------------------------------------------------------

test('names are first name and last initial', () => {
  assert.equal(memberName({ first_name: 'Alice', last_initial: 'A' }), 'Alice A.');
  assert.equal(memberName(null), 'Someone');
});

test('money formats and parses whole cents', () => {
  assert.equal(money(1667), '$16.67');
  assert.equal(money(5), '$0.05');
  assert.equal(money(0), '$0.00');
  assert.equal(money(120000), '$1200.00');
  assert.equal(parseMoney('16.67'), 1667);
  assert.equal(parseMoney('$16'), 1600);
  assert.equal(parseMoney('1,200.5'), 120050);
  assert.equal(parseMoney('0'), 0);
  for (const bad of ['', 'abc', '1.234', '-5', '1e3', '12.']) assert.equal(parseMoney(bad), null, bad);
});

test('scores: out of 5, two decimals, and 0.00 is a real score', () => {
  assert.equal(score(4), '4.00');
  assert.equal(score(4.88), '4.88');
  assert.equal(score(0), '0.00');
  assert.equal(parseScore('4'), 4);
  assert.equal(parseScore('4.5'), 4.5);
  assert.equal(parseScore('4.88'), 4.88);
  assert.equal(parseScore('0'), 0);
  assert.equal(parseScore('0.00'), 0);
  assert.equal(parseScore('5'), 5);
  assert.equal(parseScore(' 5.00 '), 5);
  for (const bad of ['4.885', '5.01', '5.1', '7', '10', '-1', '', 'abc', '4.', '.5', '04']) assert.equal(parseScore(bad), null, bad);
});

test('an avatar emoji is the first emoji typed, whole, and nothing else', () => {
  assert.equal(firstEmoji('🦄'), '🦄');
  assert.equal(firstEmoji(' 🍿🎬 '), '🍿', 'only the first one');
  assert.equal(firstEmoji('👍🏽 nice'), '👍🏽', 'keeps its skin tone');
  assert.equal(firstEmoji('❤️'), '❤️', 'keeps its variation selector');
  assert.equal(firstEmoji('👨‍👩‍👧‍👦!'), '👨‍👩‍👧‍👦', 'keeps a joined family together');
  assert.equal(firstEmoji('🇺🇸🇨🇦'), '🇺🇸', 'a flag is two indicators');
  assert.equal(firstEmoji('🏴󠁧󠁢󠁳󠁣󠁴󠁿'), '🏴󠁧󠁢󠁳󠁣󠁴󠁿', 'a subdivision flag keeps its tags');
  for (const bad of ['', '  ', 'a', 'hi 🦄', '7', '!', '🇺', 'Dino']) assert.equal(firstEmoji(bad), null, bad);
});

test('the inbox keeps only what is still about something', () => {
  const now = new Date('2026-10-20T12:00:00Z');
  const item = (kind: string, daysAgo = 1, event_id: string | null = 'e') => ({ kind, event_id, created_at: new Date(now.getTime() - daysAgo * 86_400_000).toISOString() });
  const upcoming = { endedAt: null, owes: false };
  const justEnded = { endedAt: '2026-10-20T04:00:00Z', owes: false };
  const longOver = { endedAt: '2026-10-10T04:00:00Z', owes: false };

  // A night still to come: everything from the last 30 days.
  for (const kind of ['event_created', 'rsvp_reminder', 'showtime_selected', 'payment_posted', 'announcement']) {
    assert.equal(inboxShows(item(kind), upcoming, now), true, kind);
  }
  assert.equal(inboxShows(item('event_created', 31), upcoming, now), false, 'older than 30 days');
  assert.equal(inboxShows(item('announcement', 31, null), undefined, now), false, 'even Dino\'s own');

  // The moment a night ends, the planning chatter goes.
  for (const kind of ['event_created', 'rsvp_reminder', 'vote_reminder', 'voting_complete', 'showtime_selected', 'event_rescheduled', 'confirm_reminder', 'event_reminder']) {
    assert.equal(inboxShows(item(kind), justEnded, now), false, kind);
  }
  // Rating notices last as long as rating does.
  assert.equal(inboxShows(item('rating_open'), justEnded, now), true);
  assert.equal(inboxShows(item('rating_reminder'), justEnded, now), true);
  assert.equal(inboxShows(item('rating_open', 9), longOver, now), false);
  // Payment notices last as long as the debt does, however long the night has been over.
  assert.equal(inboxShows(item('payment_reminder'), longOver, now), false);
  assert.equal(inboxShows(item('payment_reminder'), { ...longOver, owes: true }, now), true);
  assert.equal(inboxShows(item('payment_posted'), { ...justEnded, owes: true }, now), true);
  // Dino's own messages are never tidied by a night ending.
  assert.equal(inboxShows(item('announcement'), longOver, now), true);
  // Not about a night, or about one that no longer exists: shown.
  assert.equal(inboxShows(item('announcement', 2, null), undefined, now), true);
  assert.equal(inboxShows(item('event_created', 2, 'gone'), undefined, now), true);
});

test('invite codes know when they are complete, however they are typed', () => {
  assert.equal(isInviteCodeComplete('abcd-2345-efgh'), true);
  assert.equal(isInviteCodeComplete('ABCD 2345 EFGH JKLM'), true);
  assert.equal(isInviteCodeComplete('ABCD-2345'), false);
});

test('time and image helpers', () => {
  assert.equal(timeUntil(at(-1), NOW), 'passed');
  assert.equal(timeUntil(at(0.5), NOW), 'in 30 minutes');
  assert.equal(timeUntil(at(5), NOW), 'in 5 hours');
  assert.equal(timeUntil(at(72), NOW), 'in 3 days');
  assert.match(dayTime(at(0)), /·/);
  assert.equal(tmdbImage('/abc.jpg', 'w500'), 'https://image.tmdb.org/t/p/w500/abc.jpg');
  assert.equal(tmdbImage('https://evil.test/x.jpg'), null);
  assert.equal(tmdbImage(null), null);
  assert.equal(formatLabel({ format: 'imax', format_other: null }), 'IMAX');
  assert.equal(formatLabel({ format: 'other', format_other: '70mm' }), '70mm');
  // The rewards QR is offered only at Cinemark.
  assert.equal(isCinemark('Cinemark Pflugerville 20'), true);
  assert.equal(isCinemark('CINEMARK Hill Country'), true);
  assert.equal(isCinemark('Regal Gateway'), false);
  assert.equal(isCinemark(null), false);
});

// --- stage ------------------------------------------------------------------

const base = {
  rsvp_deadline: at(48),
  selected_showtime_id: null as string | null,
  tickets_purchased_at: null as string | null,
  ended_at: null as string | null,
  confirmation_deadline: null as string | null,
  voting_closed_at: null as string | null,
};

test('an event moves through its stages from its milestones alone', () => {
  assert.equal(stageOf(base, NOW), 'rsvp');
  assert.equal(rsvpOpen(base, NOW), true);
  assert.equal(stageOf({ ...base, rsvp_deadline: at(-1) }, NOW), 'voting');
  const selected = { ...base, rsvp_deadline: at(-1), selected_showtime_id: 's1', confirmation_deadline: at(24) };
  assert.equal(stageOf(selected, NOW), 'confirming');
  assert.equal(rsvpOpen(selected, NOW), false);
  assert.equal(confirmationOpen(selected, NOW), true);
  assert.equal(confirmationOpen({ ...selected, confirmation_deadline: at(-1) }, NOW), false);
  const ticketed = { ...selected, tickets_purchased_at: at(-2) };
  assert.equal(stageOf(ticketed, NOW), 'ticketed');
  assert.equal(confirmationOpen(ticketed, NOW), false);
  assert.equal(stageOf({ ...ticketed, ended_at: at(-47) }, NOW), 'rating');
  assert.equal(stageOf({ ...ticketed, ended_at: at(-48) }, NOW), 'past');
  assert.equal(isPast({ ended_at: at(-49) }, NOW), true);
  assert.equal(isPast({ ended_at: null }, NOW), false);
});

test('Dino is told the next step', () => {
  const facts = { activeShowtimes: 0, eligible: 0, voted: 0, pendingConfirmations: 0, unpaid: 0 };
  assert.match(ownerNextStep(base, facts, NOW)!, /Add showtimes/);
  assert.equal(ownerNextStep(base, { ...facts, activeShowtimes: 2, eligible: 3, voted: 1 }, NOW), null);
  assert.match(ownerNextStep(base, { ...facts, activeShowtimes: 2, eligible: 3, voted: 3 }, NOW)!, /Select the showtime/);
  assert.match(ownerNextStep({ ...base, voting_closed_at: at(-1) }, { ...facts, activeShowtimes: 2 }, NOW)!, /Select the showtime/);
  const selected = { ...base, selected_showtime_id: 's1', confirmation_deadline: at(24) };
  assert.equal(ownerNextStep(selected, { ...facts, pendingConfirmations: 2 }, NOW), null);
  assert.match(ownerNextStep(selected, facts, NOW)!, /Buy the tickets/);
  assert.match(ownerNextStep({ ...selected, tickets_purchased_at: at(-1) }, { ...facts, unpaid: 2 }, NOW)!, /2 unpaid/);
  assert.equal(ownerNextStep({ ...selected, tickets_purchased_at: at(-1), ended_at: at(-100) }, facts, NOW), null);
});

// --- stats ------------------------------------------------------------------

test('summarize: average, min, max, spread, population standard deviation', () => {
  assert.equal(summarize([]), null);
  assert.deepEqual(summarize([7]), { count: 1, average: 7, min: 7, max: 7, spread: 0, stdDev: 0 });
  assert.deepEqual(summarize([2, 4, 4, 4, 5, 5, 7, 9]), { count: 8, average: 5, min: 2, max: 9, spread: 7, stdDev: 2 });
  assert.deepEqual(summarize([0, 10]), { count: 2, average: 5, min: 0, max: 10, spread: 10, stdDev: 5 });
});

test('event stats: prediction against final, biggest changes, accuracy; 0.0 counts', () => {
  const attendees = [
    { participantId: 'a', name: 'Alice A.', isGuest: false },
    { participantId: 'b', name: 'Bob B.', isGuest: false },
    { participantId: 'c', name: 'Carol C.', isGuest: false },
    { participantId: 'g', name: 'Gina', isGuest: true },
  ];
  const stats = eventStats(
    attendees,
    [{ participant_id: 'a', score: 4 }, { participant_id: 'b', score: 2.5 }, { participant_id: 'c', score: 0 }, { participant_id: 'g', score: 3 },
     { participant_id: 'ghost', score: 5 }], // not an attendee: ignored
    [{ participant_id: 'a', score: 3.25 }, { participant_id: 'b', score: 4.5 }, { participant_id: 'c', score: 0 }],
  );
  assert.equal(stats.predictions!.count, 4);
  assert.equal(stats.predictions!.average, 2.38);
  assert.equal(stats.predictions!.min, 0);
  assert.equal(stats.ratings!.average, 2.58);
  assert.equal(stats.ratings!.min, 0);
  // To the hundredth: a 4.88 against a 4.5 is +0.38, not +0.4.
  assert.deepEqual(stats.people.map((p) => p.change), [-0.75, 2, 0, null]);
  assert.equal(eventStats(attendees.slice(0, 1), [{ participant_id: 'a', score: 4.5 }], [{ participant_id: 'a', score: 4.88 }]).people[0].change, 0.38);
  const who = (list: { name: string }[]) => list.map((person) => person.name);
  assert.deepEqual(who(stats.biggestRise), ['Bob B.']);
  assert.deepEqual(who(stats.biggestDrop), ['Alice A.']);
  assert.deepEqual(who(stats.closest), ['Carol C.']);
  assert.deepEqual(who(stats.fan), ['Bob B.']);
  assert.deepEqual(who(stats.critic), ['Carol C.']);
  assert.equal(stats.predictionVsFinal, 0.42);
  // Mean miss (0.75 + 2 + 0) / 3 = 0.92 on a 5-point scale.
  assert.equal(stats.accuracy, 82);

  const empty = eventStats(attendees, [], []);
  assert.equal(empty.predictions, null);
  assert.equal(empty.accuracy, null);
  assert.deepEqual(empty.biggestRise, []);
  const perfect = eventStats(attendees.slice(0, 1), [{ participant_id: 'a', score: 3.5 }], [{ participant_id: 'a', score: 3.5 }]);
  assert.equal(perfect.accuracy, 100);
  // One rating, or everyone agreeing, has no fan and no critic.
  assert.deepEqual(perfect.fan, []);
  assert.deepEqual(perfect.critic, []);

  // A tie is shared by everyone level on the number.
  const tied = eventStats(
    attendees,
    [{ participant_id: 'a', score: 4 }, { participant_id: 'b', score: 4 }, { participant_id: 'c', score: 3 }, { participant_id: 'g', score: 5 }],
    [{ participant_id: 'a', score: 5 }, { participant_id: 'b', score: 5 }, { participant_id: 'c', score: 3 }, { participant_id: 'g', score: 3 }],
  );
  assert.deepEqual(who(tied.fan), ['Alice A.', 'Bob B.']);
  assert.deepEqual(who(tied.critic).sort(), ['Carol C.', 'Gina']);
  assert.deepEqual(who(tied.biggestRise), ['Alice A.', 'Bob B.']);
  assert.deepEqual(who(tied.biggestDrop), ['Gina']);
  assert.deepEqual(who(tied.closest), ['Carol C.']);
  assert.equal(tiedNames(tied.fan), 'Alice A. & Bob B.');
  assert.equal(tiedNames(tied.fan, true), 'Alice & Bob');
  assert.equal(tiedNames([{ name: 'A A.' }, { name: 'B B.' }, { name: 'C C.' }]), 'A A., B B. & C C.');
  assert.equal(tiedNames([{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }]), '4 people tied');
  assert.equal(tiedNames([]), '');
  assert.deepEqual(perfect.biggestRise, []);
  assert.deepEqual(perfect.biggestDrop, []);
});

// --- links ------------------------------------------------------------------

test('payment links carry the amount and note and nothing else', () => {
  const [app, web] = venmoLinks('@dino-w', { amountCents: 1667, note: 'Opening Night: The Matrix' });
  assert.equal(app, 'venmo://paycharge?txn=pay&recipients=dino-w&amount=16.67&note=Opening%20Night%3A%20The%20Matrix');
  assert.ok(web.startsWith('https://venmo.com/dino-w?'));
  assert.equal(appleCashLink('(415) 555-0100', { amountCents: 500, note: 'Movie' }), 'sms:4155550100&body=Movie%3A%20%245.00%20via%20Apple%20Cash');
});

test('the invite message walks someone from no app to signed in', () => {
  const text = inviteMessage('Gavin G.', 'kirbyisthebest', true);
  assert.ok(text.startsWith('Hey Gavin!'));
  // TestFlight first, then the link, then the code on a line of its own, in that order.
  const at = (piece: string) => text.indexOf(piece);
  assert.ok(at('TestFlight') > 0 && at('TestFlight') < at(INSTALL_LINK) && at(INSTALL_LINK) < at('\nkirbyisthebest\n'));
  assert.match(text, /expires in 48 hours/);
  assert.match(inviteMessage('Tad W.', 'ABCD-EFGH-JKLM-NPQR', false), /expires in 14 days/);
  assert.ok(inviteMessage('', 'x', false).startsWith('Hey there!'));
  // Android: the download link instead of TestFlight, then the same code.
  const android = inviteMessage('Tad W.', 'KMTAHCWBPRDGFNEJ', false, 'android');
  assert.ok(android.includes(ANDROID_INSTALL_LINK) && !android.includes('TestFlight'));
  assert.ok(android.indexOf(ANDROID_INSTALL_LINK) < android.indexOf('\nKMTAHCWBPRDGFNEJ\n'));
});

test('calendar entry: runs past the credits, and says where and what', () => {
  const entry = {
    eventId: 'e1', revision: 2, title: 'Opening Night: The Matrix', startsAt: '2026-10-09T00:30:00Z',
    runtimeMinutes: 136, theater: 'Cinemark', address: '1 Main St, Austin', format: 'IMAX',
  };
  // 136 minutes plus 25 of trailers and shuffling out.
  assert.equal(calendarEnd(entry).toISOString(), '2026-10-09T03:11:00.000Z');
  assert.equal(calendarEnd({ startsAt: entry.startsAt, runtimeMinutes: null }).toISOString(), '2026-10-09T03:00:00.000Z');
  assert.equal(calendarLocation(entry), 'Cinemark, 1 Main St, Austin');
  assert.equal(calendarLocation({ theater: 'Cinemark', address: null }), 'Cinemark');
  assert.equal(calendarNotes(entry), 'Format: IMAX\nOpening Night: openingnight://event/e1');
});

test('directions open the phone\'s own maps app; trailers open YouTube', () => {
  assert.equal(mapsLink('Cinemark, 1 Main St & 2nd', 'ios'), 'https://maps.apple.com/?q=Cinemark%2C%201%20Main%20St%20%26%202nd');
  assert.equal(mapsLink(' Cinemark ', 'android'), 'https://www.google.com/maps/search/?api=1&query=Cinemark');
  assert.equal(trailerLink('vKQi3bBA1y8', 'The Matrix', '1999'), 'https://www.youtube.com/watch?v=vKQi3bBA1y8');
  // No id on file (or something that is not one): search for it instead.
  assert.equal(trailerLink(null, 'The Matrix', '1999'), 'https://www.youtube.com/results?search_query=The%20Matrix%201999%20official%20trailer');
  assert.equal(trailerLink('x&list=evil', 'Up'), 'https://www.youtube.com/results?search_query=Up%20official%20trailer');
});

test('member totals: nights, average rating, accuracy, from the nights they were at', () => {
  const places = [
    { id: 'p1', event_id: 'e1', member_id: 'a', checked_in_at: 'x' },
    { id: 'p2', event_id: 'e2', member_id: 'a', checked_in_at: 'x' },
    { id: 'p3', event_id: 'e3', member_id: 'a', checked_in_at: null }, // said yes, did not come
    { id: 'p4', event_id: 'e1', member_id: null, checked_in_at: 'x' }, // a guest
    { id: 'p5', event_id: 'e1', member_id: 'b', checked_in_at: 'x' },
  ];
  const totals = memberTotals(places, [{ participant_id: 'p1', score: 4 }, { participant_id: 'p2', score: 3 }], [{ participant_id: 'p1', score: 5 }, { participant_id: 'p2', score: 3 }]);
  assert.deepEqual(totals.a, { nights: 2, averageRating: 4, accuracy: 90, rated: [{ eventId: 'e1', rating: 5 }, { eventId: 'e2', rating: 3 }] });
  // Came, but no rating visible yet.
  assert.deepEqual(totals.b, { nights: 1, averageRating: null, accuracy: null, rated: [] });
  assert.equal(Object.keys(totals).length, 2);
  assert.equal(letterboxdLink('alice_w'), 'https://letterboxd.com/alice_w/');
});

test('verdict: what a member is told about their own guess', () => {
  assert.equal(verdict(0), 'You called it.');
  assert.equal(verdict(-0.1), 'You called it.');
  assert.equal(verdict(0.3), 'Better than you expected.');
  assert.equal(verdict(1.2), 'Way better than you expected.');
  assert.equal(verdict(-0.45), 'Not quite what you hoped.');
  assert.equal(verdict(-1.5), 'Nowhere near what you hoped.');
});

test('inbox notices open their night, or the screen a message talks about', () => {
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  assert.equal(inboxTarget({ event_id: id, title: 'Showtime picked', body: null }), `/event/${id}`);
  assert.equal(inboxTarget({ event_id: null, title: 'Link your Letterboxd', body: 'Go to You to add it.' }), '/(tabs)/you');
  assert.equal(inboxTarget({ event_id: null, title: 'The welcome tour is here', body: 'Go to You → Watch the welcome tour' }), '/intro?replay=1');
  assert.equal(inboxTarget({ event_id: null, title: 'Check out the Club', body: 'Everyone is on the Past tab.' }), '/(tabs)/past');
  assert.equal(inboxTarget({ event_id: null, title: 'Happy Thanksgiving!', body: 'See you soon.' }), null);
});

test('arriveBy is twenty minutes before the showtime', () => {
  assert.equal(ARRIVE_EARLY_MINUTES, 20);
  const showtime = new Date(2026, 10, 21, 19, 0, 5).toISOString();
  assert.equal(arriveBy(showtime), new Date(2026, 10, 21, 18, 40, 5).toLocaleTimeString(DATE_LOCALE, { hour: 'numeric', minute: '2-digit', hour12: true }));
});

test('showday is the day of the showtime, until a few hours after it', () => {
  const start = new Date(2026, 10, 21, 19, 0);
  assert.equal(isShowday(start.toISOString(), new Date(2026, 10, 21, 8, 0)), true, 'that morning');
  assert.equal(isShowday(start.toISOString(), new Date(2026, 10, 21, 22, 30)), true, 'during');
  assert.equal(isShowday(start.toISOString(), new Date(2026, 10, 20, 23, 59)), false, 'the night before');
  assert.equal(isShowday(new Date(2026, 10, 21, 13, 0).toISOString(), new Date(2026, 10, 21, 18, 0)), false, 'long over');
});

test('seats are tidied and sorted by row, larger numbers on the left', () => {
  assert.equal(tidySeat(' f 12 '), 'F12');
  assert.equal(tidySeat('   '), null);
  const people = [{ n: 'a', s: 'F10' }, { n: 'b', s: null }, { n: 'c', s: 'F9' }, { n: 'd', s: 'E14' }];
  assert.deepEqual(bySeat(people, (p) => p.s).map((p) => p.n), ['d', 'a', 'c', 'b']);
  // Tonight: C11 on the far left to C7 on the far right.
  const row = ['C7', 'C9', 'C11', 'C8', 'C10'].map((s) => ({ s }));
  assert.deepEqual(bySeat(row, (p) => p.s).map((p) => p.s), ['C11', 'C10', 'C9', 'C8', 'C7']);
});

test('rating opens when the night is ended, and locks 48 hours later', () => {
  const now = new Date(2026, 10, 21, 23, 0);
  assert.equal(ratingOpen({ ended_at: null }, now), false, 'checked in, movie still on');
  assert.equal(ratingOpen({ ended_at: new Date(2026, 10, 21, 22, 0).toISOString() }, now), true);
  assert.equal(ratingOpen({ ended_at: new Date(2026, 10, 19, 22, 0).toISOString() }, now), false, 'locked');
});

test('Coming Soon is soonest first, by when a night happens', () => {
  const now = new Date('2026-11-24T18:00:00Z');
  assert.equal(happensAt('2026-12-01T01:00:00Z', ['2026-11-28T17:00:00Z'], now), '2026-12-01T01:00:00Z', 'a picked showtime wins');
  assert.equal(happensAt(undefined, ['2026-11-30T22:30:00Z', '2026-11-28T17:00:00Z', '2026-11-20T01:00:00Z'], now), '2026-11-28T17:00:00Z', 'first option still to come');
  assert.equal(happensAt(undefined, [], now), null);
  const nights = [
    { id: 'doomsday', rsvp_deadline: '2026-11-25T05:59:00Z', at: '2026-12-18T04:10:00Z' },
    { id: 'hexed', rsvp_deadline: '2026-11-30T02:00:00Z', at: '2026-12-05T00:00:00Z' },
    { id: 'tba', rsvp_deadline: '2026-11-26T00:00:00Z', at: null },
    { id: 'cliff', rsvp_deadline: '2026-11-26T03:00:00Z', at: '2026-11-28T17:00:00Z' },
  ];
  assert.deepEqual(soonestFirst(nights, (n) => n.at).map((n) => n.id), ['cliff', 'hexed', 'doomsday', 'tba']);
});

test('the Past tab groups nights by year, newest year first, order kept', () => {
  const nights = [
    { id: 'c', at: '2026-11-21T19:00:00' },
    { id: 'b', at: '2026-03-14T19:00:00' },
    { id: 'a', at: '2025-12-20T19:00:00' },
    { id: 'd', at: '2026-07-04T19:00:00' },
  ];
  const groups = byYear(nights, (night) => night.at);
  assert.deepEqual(groups.map((group) => group.year), [2026, 2025]);
  assert.deepEqual(groups[0].items.map((night) => night.id), ['c', 'b', 'd']);
  assert.deepEqual(groups[1].items.map((night) => night.id), ['a']);
  assert.deepEqual(byYear([], (night: { at: string }) => night.at), []);
});

// --- organizer --------------------------------------------------------------


const night = (over: Record<string, unknown> = {}) => ({
  rsvp_deadline: at(48), selected_showtime_id: null, tickets_purchased_at: null, ended_at: null,
  confirmation_deadline: null, voting_closed_at: null, announced_at: at(-24), ...over,
}) as any;
const person = (over: Record<string, unknown> = {}) => ({ rsvp_status: 'going', confirmation_status: null, checked_in_at: null, seat_label: null, ...over }) as any;

test('the organizer list says what each night needs', () => {
  const facts = (over: Record<string, unknown> = {}) => ({ startsAt: null, showtimeOptions: 2, participants: [person(), person({ rsvp_status: 'maybe' })], unpaid: 0, ...over }) as any;
  assert.equal(nightBadge(night({ announced_at: null }), facts(), NOW).label, 'Not announced');
  assert.equal(nightBadge(night(), facts({ showtimeOptions: 0 }), NOW).label, 'Add showtimes');
  assert.deepEqual(nightBadge(night(), facts(), NOW), { label: 'Waiting on members', tone: 'muted' });
  assert.equal(nightBadge(night({ voting_closed_at: at(-1) }), facts(), NOW).label, 'Pick the showtime');
  assert.equal(nightBadge(night({ rsvp_deadline: at(-1) }), facts(), NOW).label, 'Pick the showtime');
  assert.equal(nightBadge(night({ selected_showtime_id: 's', confirmation_deadline: at(5) }), facts(), NOW).label, 'Waiting on members');
  assert.equal(nightBadge(night({ selected_showtime_id: 's', confirmation_deadline: at(-5) }), facts(), NOW).label, 'Buy the tickets');
  const ticketed = night({ selected_showtime_id: 's', tickets_purchased_at: at(-2) });
  const seated = [person({ confirmation_status: 'attending', seat_label: 'C9' }), person({ confirmation_status: 'attending' })];
  assert.equal(nightBadge(ticketed, facts({ startsAt: at(30), participants: seated, unpaid: 2 }), NOW).label, 'Seats to enter · 2 unpaid');
  assert.deepEqual(nightBadge(ticketed, facts({ startsAt: at(30), participants: seated.slice(0, 1) }), NOW), { label: 'All set', tone: 'success' });
  assert.equal(nightBadge(ticketed, facts({ startsAt: at(-1), participants: seated }), NOW).label, 'End the night');
  assert.equal(nightBadge(night({ ended_at: at(-2) }), facts(), NOW).label, 'Ratings open');
  assert.equal(nightBadge(night({ ended_at: at(-100) }), facts({ unpaid: 1 }), NOW).label, '1 unpaid');
  assert.equal(nightLine(night({ announced_at: null }), facts(), NOW), 'Posted quietly · 2 coming · 2 showtimes');
  assert.equal(nightLine(night({ selected_showtime_id: 's' }), facts({ participants: [person({ confirmation_status: 'attending' }), person()] }), NOW), 'Confirming · 1 of 2 answered');
});

test('a message to part of a night reaches members, with guests counted as their host', () => {
  const participants = [
    { id: 'p1', member_id: 'dino', guest_id: null, rsvp_status: 'going', confirmation_status: 'attending', checked_in_at: null },
    { id: 'p2', member_id: 'gavin', guest_id: null, rsvp_status: 'going', confirmation_status: 'attending', checked_in_at: null },
    { id: 'p3', member_id: null, guest_id: 'sam', rsvp_status: 'going', confirmation_status: 'attending', checked_in_at: null },
    { id: 'p4', member_id: 'alex', guest_id: null, rsvp_status: 'maybe', confirmation_status: null, checked_in_at: null },
    { id: 'p5', member_id: 'bob', guest_id: null, rsvp_status: 'cant_go', confirmation_status: null, checked_in_at: null },
    { id: 'p6', member_id: 'eve', guest_id: null, rsvp_status: 'going', confirmation_status: 'attending', checked_in_at: null },
  ] as any[];
  const input = {
    members: ['dino', 'gavin', 'alex', 'bob', 'carol'], me: 'dino', selected: true, participants,
    hostOf: (id: string) => (id === 'sam' ? 'gavin' : null), unpaidParticipants: new Set(['p3', 'p4']),
  };
  assert.deepEqual(audienceMembers('everyone', input), ['gavin', 'alex', 'bob', 'carol']);
  assert.deepEqual(audienceMembers('confirmed', input), ['gavin']); // Sam goes to Gavin once; Eve is not active; never Dino
  assert.deepEqual(audienceMembers('coming', input).sort(), ['alex', 'gavin']);
  assert.deepEqual(audienceMembers('unpaid', input).sort(), ['alex', 'gavin']);
  assert.deepEqual(audienceMembers('waiting', input), ['alex']);
  assert.deepEqual(audienceMembers('waiting', { ...input, selected: false }), ['carol']);
});

test('check-in asks only for what is missing', () => {
  const none = { prediction: false, payment: false, any: false };
  assert.deepEqual(doorTodos({ predicted: true, charge: { status: 'paid' } }, false), none);
  assert.deepEqual(doorTodos({ predicted: true }, false), none); // no tickets yet, nothing to pay
  assert.deepEqual(doorTodos({ predicted: false, charge: null }, false), { prediction: true, payment: false, any: true });
  assert.deepEqual(doorTodos({ predicted: true, charge: { status: 'unpaid' } }, false), { prediction: false, payment: true, any: true });
  // After the night ends predictions are closed, but money can still come in.
  assert.deepEqual(doorTodos({ predicted: false, charge: { status: 'unpaid' } }, true), { prediction: false, payment: true, any: true });
});

test('a tap at the door shows at once and gives way to the server field by field', () => {
  const before = { checkedIn: false, predicted: false, paid: false };
  assert.deepEqual(doorState(before, { checkedIn: true, paid: true }), { checkedIn: true, predicted: false, paid: true });
  assert.deepEqual(doorState(before, undefined), before);
  assert.deepEqual(doorState(before, { checkedIn: true, paid: undefined }), { checkedIn: true, predicted: false, paid: false });

  const patches = { a: { checkedIn: true, predicted: true }, b: { checkedIn: false }, gone: { checkedIn: true } };
  const server: Record<string, { checkedIn: boolean; predicted: boolean; paid: boolean }> = {
    a: { checkedIn: true, predicted: false, paid: false }, // the event reloaded, the roster not yet
    b: { checkedIn: true, predicted: true, paid: true }, // undo not seen yet
  };
  assert.deepEqual(settleDoor(patches, (id) => server[id]), { a: { predicted: true }, b: { checkedIn: false } });
  server.a.predicted = true;
  server.b.checkedIn = false;
  assert.deepEqual(settleDoor(patches, (id) => server[id]), {});
});

test('request ids look like UUIDs and differ', () => {
  const shape = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const ids = new Set(Array.from({ length: 50 }, () => requestId()));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, shape);
  assert.match(requestId(() => 0.9999), shape);
});

test('settings are kept on the phone and stand in when a load fails', async () => {
  const data = new Map<string, string>();
  const store = {
    getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: string) => void data.set(key, value),
    removeItem: async (key: string) => void data.delete(key),
  };
  const settings = { venmo_username: 'dino-w', apple_cash_recipient: null, payment_note: null, rewards_label: 'Platinum', rewards_qr: 'data:image/png;base64,AAAA' } as any;
  const offline = async () => {
    throw new Error('Network request failed');
  };

  // Nothing saved yet: the failure is passed on, so the screen can say so.
  await assert.rejects(settingsWithFallback(store, offline), /Network/);
  assert.equal(await readSavedSettings(store), null);

  assert.deepEqual(await settingsWithFallback(store, async () => settings), settings);
  assert.deepEqual(await settingsWithFallback(store, offline), settings);
  assert.deepEqual(await readSavedSettings(store), settings);

  // A broken saved copy is treated as none; signing out forgets it.
  data.set(SETTINGS_KEY, '{nope');
  assert.equal(await readSavedSettings(store), null);
  await settingsWithFallback(store, async () => settings);
  await forgetSettings(store);
  await assert.rejects(settingsWithFallback(store, offline), /Network/);
});

test('the check-in list groups who is still to arrive, who said no, and who is in', () => {
  const people = [
    { name: 'Ann', checkedIn: false, declined: false },
    { name: 'Bo', checkedIn: true, declined: false },
    { name: 'Cy', checkedIn: false, declined: true },
    { name: 'Di', checkedIn: true, declined: true }, // said no, came anyway: in
    { name: 'Ed', checkedIn: false, declined: false },
  ];
  const groups = doorGroups(people, (p) => p);
  assert.deepEqual(groups.toArrive.map((p) => p.name), ['Ann', 'Ed']);
  assert.deepEqual(groups.declined.map((p) => p.name), ['Cy']);
  assert.deepEqual(groups.checkedIn.map((p) => p.name), ['Bo', 'Di']);
});

test('check-in warns when there is no showtime, or no tickets to take payment for', () => {
  const night = { selected_showtime_id: 's1', tickets_purchased_at: at(-24), ended_at: null };
  assert.equal(checkInNotice(night), null);
  assert.match(checkInNotice({ ...night, selected_showtime_id: null })!.text, /Select a showtime/);
  assert.match(checkInNotice({ ...night, tickets_purchased_at: null })!.text, /Tickets are not recorded/);
  // After the night, there is nothing left to warn about.
  assert.equal(checkInNotice({ ...night, tickets_purchased_at: null, ended_at: at(-1) }), null);
});

test('ending the night names who is confirmed but not checked in', () => {
  assert.equal(endNightWarning([]), null);
  assert.match(endNightWarning(['Alice A.', 'Sam'])!, /^Not checked in yet: Alice A\., Sam\. .*cannot rate/);
  assert.match(endNightWarning(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'])!, /A, B, C, D, E and 3 more/);
});

test('the reminder to end the night opens the night\'s tools', () => {
  const id = '6f1b8a42-6a5e-4e8f-9a51-3b7f0f0b9c11';
  assert.equal(inboxTarget({ event_id: id, title: 'Ready to end the night?', body: null, kind: 'end_reminder' }), `/organizer/${id}`);
  assert.equal(inboxTarget({ event_id: id, title: 'How was it?', body: null, kind: 'rating_open' }), `/event/${id}`);
});

test('predictions close when the movie starts, except for Dino, and when the night ends', () => {
  const open = { ended_at: null };
  assert.equal(predictionOpen(open, at(1), false, NOW), true);
  assert.equal(predictionOpen(open, at(-0.01), false, NOW), false);
  assert.equal(predictionOpen(open, at(-1), true, NOW), true);
  assert.equal(predictionOpen({ ended_at: at(-0.5) }, at(-3), true, NOW), false);
});

test('a batch keeps going past failures, tries each twice, and hands back what failed', async () => {
  const attempts = new Map<string, number>();
  const progress: string[] = [];
  const result = await runBatch(
    ['a', 'flaky', 'broken', 'd'],
    async (item) => {
      const n = (attempts.get(item) ?? 0) + 1;
      attempts.set(item, n);
      if (item === 'broken' || (item === 'flaky' && n === 1)) throw new Error('no signal');
    },
    (finished, total) => progress.push(`${finished}/${total}`),
  );
  assert.deepEqual(result, { done: 3, failed: ['broken'] });
  assert.equal(attempts.get('flaky'), 2);
  assert.equal(attempts.get('broken'), 2);
  assert.equal(attempts.get('a'), 1);
  assert.deepEqual(progress, ['1/4', '2/4', '3/4', '4/4']);
  assert.deepEqual(await runBatch([], async () => {}), { done: 0, failed: [] });
});

test('a charge is paid, said to be sent, or owed', () => {
  assert.equal(chargeState({ status: 'paid', claimed_paid_at: null }), 'paid');
  assert.equal(chargeState({ status: 'unpaid', claimed_paid_at: at(-1) }), 'claimed');
  assert.equal(chargeState({ status: 'unpaid' }), 'unpaid'); // older loads have no claim column
  const id = '6f1b8a42-6a5e-4e8f-9a51-3b7f0f0b9c11';
  assert.equal(inboxTarget({ event_id: id, title: 'Alice says they paid', body: null, kind: 'payment_claimed' }), `/organizer/${id}`);
});

test('loads are saved, and the saved copy stands in (marked as saved) when there is no signal', async () => {
  const data = new Map<string, string>();
  const store = {
    getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: string) => void data.set(key, value),
    getAllKeys: async () => [...data.keys()],
    multiRemove: async (keys: string[]) => keys.forEach((key) => data.delete(key)),
  };
  const offline = async (): Promise<string[]> => {
    throw new Error('Network request failed');
  };
  await assert.rejects(loadOrSaved(store, 'event:e1', offline), /Network/);

  assert.deepEqual(await loadOrSaved(store, 'event:e1', async () => ['fresh'], NOW), { value: ['fresh'], savedAt: null });
  assert.deepEqual(await loadOrSaved(store, 'event:e1', offline), { value: ['fresh'], savedAt: NOW.toISOString() });
  assert.equal(await readCopy(store, 'event:e2'), null);

  // Only saved copies are forgotten on sign-out; other keys stay.
  data.set('opening-night:intro-seen', '1');
  data.set(SAVED_PREFIX + 'broken', '{nope');
  assert.equal(await readCopy(store, 'broken'), null);
  await forgetSaved(store);
  assert.deepEqual([...data.keys()], ['opening-night:intro-seen']);
});

test('check-ins made with no signal wait in order and go out when it returns', async () => {
  const call = (id: string, kind: 'door' | 'undo', extra: Partial<{ prediction: number | null; paid: boolean }> = {}): DoorCall =>
    kind === 'door'
      ? { id, kind, participantId: `p-${id}`, name: id, prediction: extra.prediction ?? null, paid: extra.paid ?? false, queuedAt: at(0) }
      : { id, kind, participantId: `p-${id}`, name: id, queuedAt: at(0) };
  assert.deepEqual(patchOf(call('a', 'door', { prediction: 3.5, paid: true })), { checkedIn: true, predicted: true, paid: true });
  assert.deepEqual(patchOf(call('a', 'door')), { checkedIn: true });
  assert.deepEqual(patchOf(call('a', 'undo')), { checkedIn: false });

  const queue = [call('a', 'door'), call('b', 'door', { prediction: 2 }), call('c', 'door'), call('d', 'undo')];
  // Signal for two calls, then gone again: the rest wait, in order.
  let budget = 2;
  const first = await flush(queue, async () => (budget-- > 0 ? { outcome: 'done' } : { outcome: 'offline' }));
  assert.deepEqual(first.sent.map((c) => c.id), ['a', 'b']);
  assert.deepEqual(first.left.map((c) => c.id), ['c', 'd']);

  // Back: one is refused (dropped, reported), one comes with a note.
  const second = await flush(first.left, async (c) =>
    c.id === 'c' ? { outcome: 'refused', message: 'That person is not on this event.' } : { outcome: 'done', problem: 'Already predicted.' },
  );
  assert.deepEqual(second.left, []);
  assert.deepEqual(second.refused.map((r) => r.call.id), ['c']);
  assert.deepEqual(second.notes.map((n) => [n.call.id, n.problem]), [['d', 'Already predicted.']]);
});
