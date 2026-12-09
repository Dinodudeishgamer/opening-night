// The Organizer's own tools: scheduled messages, announcing quiet nights
// together, and changing the showtime quietly.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';

import type { PGlite } from '@electric-sql/pglite';
import { club, createDb, inDays, inTx, MOVIE, night } from './harness.ts';

let pg: PGlite;
before(async () => {
  pg = await createDb();
});

const inbox = (t: any, uid: string) => t.q(uid, `select title, body, event_id, expires_at from public.notifications where kind = 'announcement' order by created_at`);

test('scheduled messages wait for their time, reach only who was picked, and can be cancelled', () =>
  inTx(pg, async (t) => {
    const c = await club(t);
    const n = await night(t, c);
    const args = { p_title: 'Doors at 7', p_body: 'Meet in the lobby.', p_event_id: n.event, p_member_ids: [c.alice.id], p_send_at: inDays(1), p_lasts_hours: 24, p_audience: 'Confirmed' };

    await t.rpcFails(c.alice.uid, 'schedule_notification', args, /organizer/i);
    await t.rpcFails(c.owner.uid, 'schedule_notification', { ...args, p_send_at: inDays(-1) }, /future/);
    await t.rpcFails(c.owner.uid, 'schedule_notification', { ...args, p_member_ids: [] }, /at least one/);
    await t.rpcFails(c.owner.uid, 'schedule_notification', { ...args, p_title: ' ' }, /short title/);

    const id = await t.rpc(c.owner.uid, 'schedule_notification', args);
    const listed = await t.rpc(c.owner.uid, 'list_scheduled_notifications');
    assert.equal(listed.length, 1);
    assert.equal(listed[0].audience, 'Confirmed');
    assert.equal(listed[0].recipients, 1);
    await t.rpcFails(c.alice.uid, 'list_scheduled_notifications', {}, /organizer/i);
    await t.fails(c.alice.uid, `select * from private.scheduled_notifications`, [], /permission denied/);

    // Not due yet: the tick leaves it alone.
    await t.sql(`select private.tick()`);
    assert.equal((await inbox(t, c.alice.uid)).length, 0);

    // Due: it goes to Alice only, with the movie in front and an expiry.
    await t.sql(`update private.scheduled_notifications set send_at = now() - interval '1 minute' where id = $1`, [id]);
    await t.sql(`select private.tick()`);
    const got = await inbox(t, c.alice.uid);
    assert.equal(got.length, 1);
    assert.match(got[0].title, /· Doors at 7$/);
    assert.equal(got[0].event_id, n.event);
    assert.ok(got[0].expires_at);
    assert.equal((await inbox(t, c.bob.uid)).length, 0);
    assert.equal((await t.rpc(c.owner.uid, 'list_scheduled_notifications')).length, 0);
    // Once only.
    await t.sql(`select private.tick()`);
    assert.equal((await inbox(t, c.alice.uid)).length, 1);
    await t.rpcFails(c.owner.uid, 'cancel_scheduled_notification', { p_id: id }, /already gone out/);

    // Everyone (no list), cancelled before its time: nothing is sent.
    const later = await t.rpc(c.owner.uid, 'schedule_notification', { ...args, p_member_ids: null, p_event_id: null, p_lasts_hours: null });
    await t.rpc(c.owner.uid, 'cancel_scheduled_notification', { p_id: later });
    await t.sql(`update private.scheduled_notifications set send_at = now() - interval '1 minute' where id = $1`, [later]);
    await t.sql(`select private.tick()`);
    assert.equal((await inbox(t, c.bob.uid)).length, 0);
  }));

test('quiet nights can be announced together in one notification', () =>
  inTx(pg, async (t) => {
    const c = await club(t);
    const quiet = (title: string, tmdb: number) =>
      t.rpc(c.owner.uid, 'create_event', { p_movie: JSON.stringify({ ...MOVIE, tmdb_id: tmdb, title }), p_rsvp_deadline: inDays(3), p_notify: false });
    const a = await quiet('Sinners', 501);
    const b = await quiet('Hamnet', 502);
    const created = `select title, data from public.notifications where kind = 'event_created' order by created_at`;

    await t.rpcFails(c.alice.uid, 'announce_events', { p_event_ids: [a, b] }, /organizer/i);
    await t.rpcFails(c.owner.uid, 'announce_events', { p_event_ids: [] }, /at least one/);
    assert.equal(await t.rpc(c.owner.uid, 'announce_events', { p_event_ids: [a, b, a] }), 2);

    const mine = await t.q(c.alice.uid, created);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].title, '2 new movie nights: Sinners, Hamnet');
    assert.deepEqual([...mine[0].data.event_ids].sort(), [a, b].sort());
    assert.equal((await t.q(c.owner.uid, created)).length, 0); // not Dino himself
    assert.equal(await t.val('postgres', `select count(*)::int from public.events where id = any($1) and announced_at is not null`, [[a, b]]), 2);
    await t.rpcFails(c.owner.uid, 'announce_events', { p_event_ids: [a] }, /already been told/);

    // A single night is the usual "New movie night!" on that night.
    const one = await quiet('Marty Supreme', 503);
    await t.rpc(c.owner.uid, 'announce_events', { p_event_ids: [one] });
    const latest = await t.q(c.alice.uid, `select title from public.notifications where event_id = $1`, [one]);
    assert.match(latest[0].title, /New movie night!/);
  }));

test('a batch drop: drafts stay hidden from members, then go out in one notification in Dino\'s words', () =>
  inTx(pg, async (t) => {
    const c = await club(t);
    const draft = (title: string, tmdb: number) =>
      t.rpc(c.owner.uid, 'create_event', { p_movie: JSON.stringify({ ...MOVIE, tmdb_id: tmdb, title }), p_rsvp_deadline: inDays(30), p_notify: false });
    const ids = [await draft('Avatar: Fire and Ash', 601), await draft('Wicked: For Good', 602), await draft('Zootopia 2', 603)];
    const seen = (uid: string) => t.q(uid, `select id from public.events where id = any($1)`, [ids]);

    // Drafts: Dino sees them, members do not.
    assert.equal((await seen(c.owner.uid)).length, 3);
    assert.equal((await seen(c.alice.uid)).length, 0);

    await t.rpcFails(c.owner.uid, 'announce_events', { p_event_ids: ids, p_title: 'x'.repeat(121) }, /too long/);
    const sent = await t.rpc(c.owner.uid, 'announce_events', {
      p_event_ids: ids, p_title: 'The rest of 2026 awaits!', p_body: 'A new batch of movies just dropped. Check them out.',
    });
    assert.equal(sent, 3);

    const got = await t.q(c.alice.uid, `select title, body, event_id from public.notifications where kind = 'event_created'`);
    assert.equal(got.length, 1);
    assert.equal(got[0].title, 'The rest of 2026 awaits!');
    assert.equal(got[0].body, 'A new batch of movies just dropped. Check them out.');
    assert.equal(got[0].event_id, null);
    assert.equal((await seen(c.alice.uid)).length, 3);

    // A single night with Dino's own words is one notification too, with the default body.
    const solo = await draft('Marty Supreme', 604);
    assert.equal((await t.q(c.alice.uid, `select id from public.events where id = $1`, [solo])).length, 0);
    await t.rpc(c.owner.uid, 'announce_events', { p_event_ids: [solo], p_title: 'One more for December' });
    const last = await t.q(c.bob.uid, `select title, body from public.notifications where title = 'One more for December'`);
    assert.equal(last.length, 1);
    assert.equal(last[0].body, 'Are you in? RSVP in the app.');
  }));

test('the showtime can move quietly: no re-confirming, no notification', () =>
  inTx(pg, async (t) => {
    const c = await club(t);
    const n = await night(t, c);
    await t.rpcFails(c.owner.uid, 'change_showtime_quietly', { p_event_id: n.event, p_starts_at: inDays(9) }, /Pick the showtime first/);
    await t.rpc(c.owner.uid, 'select_showtime', { p_event_id: n.event, p_showtime_id: n.early, p_confirmation_deadline: inDays(4) });
    const alice = await t.val('postgres', `select id from public.event_participants where event_id = $1 and member_id = $2`, [n.event, c.alice.id]);
    await t.rpc(c.alice.uid, 'set_confirmation', { p_participant_id: alice, p_status: 'attending' });
    const before = await t.val('postgres', `select count(*)::int from public.notifications where recipient_member_id = $1`, [c.alice.id]);

    await t.rpcFails(c.alice.uid, 'change_showtime_quietly', { p_event_id: n.event, p_starts_at: inDays(9) }, /organizer/i);
    await t.rpcFails(c.owner.uid, 'change_showtime_quietly', { p_event_id: n.event, p_starts_at: inDays(-1) }, /future/);
    const when = inDays(9);
    await t.rpc(c.owner.uid, 'change_showtime_quietly', { p_event_id: n.event, p_starts_at: when });

    assert.equal(new Date(await t.val('postgres', `select starts_at from public.showtimes where id = $1`, [n.early])).toISOString(), when);
    assert.equal(await t.val('postgres', `select confirmation_status from public.event_participants where id = $1`, [alice]), 'attending');
    assert.equal(await t.val('postgres', `select count(*)::int from public.notifications where recipient_member_id = $1`, [c.alice.id]), before);
    assert.equal(await t.val('postgres', `select count(*)::int from private.audit_log where action = 'event.showtime_changed_quietly'`), 1);
  }));
