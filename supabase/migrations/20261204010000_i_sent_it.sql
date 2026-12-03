-- "I sent it": a member says they have paid, Dino confirms.
--
-- Paying Dino happens in Venmo or Apple Cash, outside the app, and the app
-- only learned about it when Dino matched it up by hand and tapped Mark paid.
-- Until then the member kept getting reminders for money already sent.
--
-- Now the member taps "I sent it" after paying (say_paid). That records the
-- claim on each of their unpaid charges for the night (their own and their
-- guests'), pauses their payment reminders and their "pay" to-do, and tells
-- Dino. Dino confirms with Mark paid as before, which clears the claim, or
-- taps Not received (not_received), which clears it, resumes the reminders
-- and lets the member know.
--
-- Additions, plus set_charge_paid clearing the claim, and pending_actions
-- and plan_notifications leaving claimed charges alone.

alter table public.charges
  add column claimed_paid_at timestamptz,
  add column claimed_by_member_id uuid references public.members (id) on delete set null,
  add constraint charges_claim_check check (claimed_paid_at is null or status = 'unpaid');

comment on column public.charges.claimed_paid_at is
  'When the payer said they sent the money ("I sent it"), until Dino marks it paid or not received.';

-- ---------------------------------------------------------------------------
-- 1. Saying it, and Dino's answers
-- ---------------------------------------------------------------------------

create function private.say_paid_impl(p_event_id uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_me     uuid := private.require_member();
  v_owner  uuid;
  v_count  integer;
  v_cents  integer;
  v_name   text;
begin
  with mine as (
    update public.charges c
    set claimed_paid_at = now(), claimed_by_member_id = v_me
    from public.event_participants p
    left join public.guests g on g.id = p.guest_id
    where c.participant_id = p.id and c.event_id = p_event_id and c.status = 'unpaid'
      and c.claimed_paid_at is null
      and coalesce(p.member_id, g.host_member_id) = v_me
    returning c.id, c.amount_cents
  )
  select count(*), coalesce(sum(amount_cents), 0) into v_count, v_cents from mine;

  if v_count = 0 then
    if exists (
      select 1 from public.charges c join public.event_participants p on p.id = c.participant_id
      left join public.guests g on g.id = p.guest_id
      where c.event_id = p_event_id and c.status = 'unpaid' and coalesce(p.member_id, g.host_member_id) = v_me
    ) then
      return 0; -- already said; nothing new
    end if;
    raise exception 'There is nothing to pay for this night.' using errcode = 'P0001';
  end if;

  perform private.write_audit('charge.said_paid', 'public.events', p_event_id,
    jsonb_build_object('charges', v_count, 'amount_cents', v_cents));
  select m.id into v_owner from public.members m where m.role = 'owner' and m.status = 'active';
  select m.first_name || ' ' || m.last_initial || '.' into v_name from public.members m where m.id = v_me;
  if v_owner is not null and v_owner <> v_me then
    perform private.notify(v_owner, p_event_id, 'payment_claimed', v_name || ' says they paid',
      '$' || to_char(v_cents / 100.0, 'FM999990.00') || '. Mark it paid once you see it.',
      jsonb_build_object('event_id', p_event_id, 'kind', 'payment_claimed'),
      'claimed:' || p_event_id || ':' || v_me || ':' || extract(epoch from now())::bigint);
  end if;
  return v_count;
end;
$$;

-- Dino has not seen it: the claim goes, reminders resume, and the payer is told.
create function private.not_received_impl(p_charge_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_owner  uuid := private.require_owner();
  v_charge public.charges%rowtype;
  v_payer  uuid;
begin
  select * into v_charge from public.charges c where c.id = p_charge_id for update;
  if not found then
    raise exception 'That charge no longer exists.' using errcode = 'P0002';
  end if;
  if v_charge.claimed_paid_at is null then
    return;
  end if;
  update public.charges c set claimed_paid_at = null, claimed_by_member_id = null where c.id = p_charge_id;
  select coalesce(p.member_id, g.host_member_id) into v_payer
  from public.event_participants p left join public.guests g on g.id = p.guest_id
  where p.id = v_charge.participant_id;
  perform private.notify(v_payer, v_charge.event_id, 'payment_not_received', 'Dino has not seen your payment yet',
    'Check that it went through in Venmo or Apple Cash, then tap I sent it again.',
    jsonb_build_object('event_id', v_charge.event_id),
    'not_received:' || p_charge_id || ':' || extract(epoch from now())::bigint);
  perform private.write_audit('charge.not_received', 'public.charges', p_charge_id,
    jsonb_build_object('event_id', v_charge.event_id, 'amount_cents', v_charge.amount_cents));
end;
$$;

-- As in tickets_payments, with the claim cleared on any change.
create or replace function private.set_charge_paid_impl(p_charge_id uuid, p_paid boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_owner  uuid := private.require_owner();
  v_charge public.charges%rowtype;
begin
  if p_paid is null then
    raise exception 'Paid or not paid?' using errcode = '22023';
  end if;
  select * into v_charge from public.charges c where c.id = p_charge_id for update;
  if not found then
    raise exception 'That charge no longer exists.' using errcode = 'P0002';
  end if;
  if (v_charge.status = 'paid') = p_paid then
    return;
  end if;
  update public.charges c
  set status = case when p_paid then 'paid' else 'unpaid' end,
      paid_at = case when p_paid then now() end,
      marked_paid_by_member_id = case when p_paid then v_owner end,
      claimed_paid_at = null,
      claimed_by_member_id = null
  where c.id = p_charge_id;
  perform private.write_audit(case when p_paid then 'charge.marked_paid' else 'charge.marked_unpaid' end,
    'public.charges', p_charge_id, jsonb_build_object('event_id', v_charge.event_id, 'amount_cents', v_charge.amount_cents));
end;
$$;

create function public.say_paid(p_event_id uuid)
returns integer language sql security invoker set search_path = ''
as $$ select private.say_paid_impl(p_event_id) $$;

create function public.not_received(p_charge_id uuid)
returns void language sql security invoker set search_path = ''
as $$ select private.not_received_impl(p_charge_id) $$;

select private.grant_rpc('say_paid', 'authenticated');
select private.grant_rpc('not_received', 'authenticated');

-- ---------------------------------------------------------------------------
-- 2. No "pay" to-do and no payment reminder while a claim waits
-- ---------------------------------------------------------------------------

-- As in predictions_lock_at_showtime, with claimed charges left out of "pay".
create or replace function private.pending_actions()
returns table (event_id uuid, member_id uuid, participant_id uuid, kind text, due_at timestamptz)
language sql stable set search_path = '' as $$
  -- RSVP: every active member who has not answered an open event.
  select e.id, m.id, p.id, 'rsvp', e.rsvp_deadline
  from public.events e
  cross join public.members m
  left join public.event_participants p on p.event_id = e.id and p.member_id = m.id
  where m.status = 'active' and e.selected_showtime_id is null and e.ended_at is null
    and now() < e.rsvp_deadline and p.rsvp_status is null

  union all
  select x.event_id, x.actor_id, x.participant_id, x.kind, x.due_at
  from (
    -- Vote: Going/Maybe with no current ballot while voting is open.
    select e.id as event_id, coalesce(p.member_id, g.host_member_id) as actor_id, p.id as participant_id,
           'vote' as kind, null::timestamptz as due_at
    from public.events e
    join public.event_participants p on p.event_id = e.id and p.rsvp_status in ('going', 'maybe')
    left join public.guests g on g.id = p.guest_id
    left join public.showtime_ballots b
      on b.participant_id = p.id and b.voting_revision = e.voting_revision and b.invalidated_at is null
    where e.selected_showtime_id is null and e.voting_closed_at is null and e.ended_at is null
      and b.participant_id is null
      and exists (select 1 from public.showtimes s where s.event_id = e.id and s.removed_at is null)

    union all
    -- Confirm: Going/Maybe, pending, while confirmation is open.
    select e.id, coalesce(p.member_id, g.host_member_id), p.id, 'confirm', e.confirmation_deadline
    from public.events e
    join public.event_participants p on p.event_id = e.id and p.rsvp_status in ('going', 'maybe')
    left join public.guests g on g.id = p.guest_id
    where e.selected_showtime_id is not null and e.tickets_purchased_at is null and e.ended_at is null
      and now() < e.confirmation_deadline and p.confirmation_status is null

    union all
    -- Pay: every unpaid charge, for as long as it is unpaid (into Past),
    -- except while the payer says they sent it and Dino has not checked.
    select c.event_id, coalesce(p.member_id, g.host_member_id), p.id, 'pay', null
    from public.charges c
    join public.event_participants p on p.id = c.participant_id
    left join public.guests g on g.id = p.guest_id
    where c.status = 'unpaid' and c.claimed_paid_at is null

    union all
    -- Predict: confirmed, no prediction yet, until the movie starts (Dino,
    -- who may still enter one, until the night ends). Due at the showtime.
    select e.id, coalesce(p.member_id, g.host_member_id), p.id, 'predict', s.starts_at
    from public.events e
    join public.showtimes s on s.id = e.selected_showtime_id
    join public.event_participants p on p.event_id = e.id and p.confirmation_status = 'attending'
    left join public.guests g on g.id = p.guest_id
    where e.ended_at is null
      and not exists (select 1 from public.predictions pr where pr.participant_id = p.id)
      and (now() < s.starts_at or exists (
        select 1 from public.members o where o.id = coalesce(p.member_id, g.host_member_id) and o.role = 'owner'))

    union all
    -- Rate: everyone who was checked in, inside the 48 hours, no rating yet.
    -- A guest's rating is their host's to enter.
    select e.id, coalesce(p.member_id, g.host_member_id), p.id, 'rate', e.ended_at + interval '48 hours'
    from public.events e
    join public.event_participants p on p.event_id = e.id and p.checked_in_at is not null
    left join public.guests g on g.id = p.guest_id
    where e.ended_at is not null and now() < e.ended_at + interval '48 hours'
      and not exists (select 1 from public.ratings r where r.participant_id = p.id)
  ) x
  join public.members m on m.id = x.actor_id and m.status = 'active'
$$;

-- As in predict_nudge, with claimed charges left out of payment reminders.
create or replace function private.plan_notifications()
returns void language plpgsql set search_path = '' as $$
declare
  a record;
  v_title text;
  -- The club's own clock, for telling today from tomorrow.
  v_zone  text := 'America/Chicago';
  -- Be in our seats this long before the showtime: traffic, snacks, previews.
  v_early interval := interval '20 minutes';
begin
  for a in
    select pa.*, e.rsvp_deadline, e.confirmation_deadline, coalesce(e.announced_at, e.created_at) as event_created_at, e.ended_at,
           e.voting_revision, e.schedule_revision,
           coalesce(e.title_override, mv.title) as title
    from private.pending_actions() pa
    join public.events e on e.id = pa.event_id
    join public.movies mv on mv.id = e.movie_id
    -- A night posted quietly asks nothing of anyone until Dino tells everyone.
    where e.announced_at is not null
  loop
    v_title := a.title;
    if a.kind = 'rsvp' then
      if a.rsvp_deadline - now() <= interval '6 hours' then
        perform private.notify(a.member_id, a.event_id, 'rsvp_reminder', 'Last call: RSVP closes ' || private.when_text(a.rsvp_deadline),
          'Going, Maybe, or Can''t Go?', jsonb_build_object('event_id', a.event_id),
          'rsvp:' || a.event_id || ':final');
      elsif exists (
        select 1 from public.notifications n
        where n.recipient_member_id = a.member_id and n.event_id = a.event_id
          and n.kind = 'event_created' and n.created_at > now() - interval '12 hours'
      ) then
        -- Just told about the night: the reminder would only repeat it.
        null;
      elsif a.rsvp_deadline - now() <= interval '48 hours' then
        perform private.notify(a.member_id, a.event_id, 'rsvp_reminder', 'RSVP by ' || private.when_text(a.rsvp_deadline),
          'Going, Maybe, or Can''t Go? Let Dino know.', jsonb_build_object('event_id', a.event_id),
          'rsvp:' || a.event_id || ':near');
      elsif now() - a.event_created_at >= interval '24 hours' then
        perform private.notify(a.member_id, a.event_id, 'rsvp_reminder', 'Are you in? RSVP by ' || private.when_text(a.rsvp_deadline),
          'Let Dino know either way.', jsonb_build_object('event_id', a.event_id),
          'rsvp:' || a.event_id || ':gentle');
      end if;

    elsif a.kind = 'vote' then
      if now() - (select max(s.updated_at) from public.showtimes s where s.event_id = a.event_id) >= interval '12 hours' then
        perform private.notify(a.member_id, a.event_id, 'vote_reminder', 'Which showtimes work?',
          'Mark every time you can make for ' || v_title || '.', jsonb_build_object('event_id', a.event_id),
          'vote:' || a.event_id || ':' || a.voting_revision || ':' || to_char(now(), 'YYYY-MM-DD'));
      end if;

    elsif a.kind = 'confirm' then
      if a.confirmation_deadline - now() <= interval '6 hours' then
        perform private.notify(a.member_id, a.event_id, 'confirm_reminder', 'Last call: confirm by ' || private.when_text(a.confirmation_deadline),
          'Can you make the showtime? No answer means Not Attending.', jsonb_build_object('event_id', a.event_id),
          'confirm:' || a.event_id || ':' || a.schedule_revision || ':final');
      elsif not exists (
        select 1 from public.notifications n
        where n.recipient_member_id = a.member_id and n.event_id = a.event_id
          and n.kind in ('showtime_selected', 'event_rescheduled')
          and n.created_at > now() - interval '12 hours'
      ) then
        perform private.notify(a.member_id, a.event_id, 'confirm_reminder', 'Confirm by ' || private.when_text(a.confirmation_deadline),
          'Can you make the showtime for ' || v_title || '?', jsonb_build_object('event_id', a.event_id),
          'confirm:' || a.event_id || ':' || a.schedule_revision || ':' || to_char(now(), 'YYYY-MM-DD'));
      end if;

    elsif a.kind = 'rate' then
      if now() - a.ended_at >= interval '24 hours' then
        perform private.notify(a.member_id, a.event_id, 'rating_reminder', 'Rate it by ' || private.when_text(a.ended_at + interval '48 hours'),
          'Ratings lock 48 hours after the movie.', jsonb_build_object('event_id', a.event_id),
          'rating_reminder:' || a.event_id);
      end if;
    end if;
  end loop;

  -- Payments: per charge, keyed on its own age.
  for a in
    select c.id as charge_id, c.event_id, c.created_at, coalesce(p.member_id, g.host_member_id) as member_id,
           coalesce(e.title_override, mv.title) as title
    from public.charges c
    join public.event_participants p on p.id = c.participant_id
    left join public.guests g on g.id = p.guest_id
    join public.events e on e.id = c.event_id
    join public.movies mv on mv.id = e.movie_id
    where c.status = 'unpaid' and c.claimed_paid_at is null and now() - c.created_at >= interval '2 days'
  loop
    perform private.notify(a.member_id, a.event_id, 'payment_reminder', 'Movie night payment',
      'You still owe Dino for ' || a.title || '. Open the app to pay.', jsonb_build_object('event_id', a.event_id),
      'pay:' || a.charge_id || ':' || floor(extract(epoch from now() - a.created_at) / 259200)::integer);
  end loop;

  -- The day before: everyone still coming. The title is the when ("Tomorrow at 7:00 PM").
  for a in
    select e.id as event_id, e.schedule_revision, coalesce(p.member_id, g.host_member_id) as member_id,
           exists (
             select 1 from public.event_participants p2
             left join public.guests g2 on g2.id = p2.guest_id
             where p2.event_id = e.id and p2.confirmation_status = 'attending'
               and coalesce(p2.member_id, g2.host_member_id) = coalesce(p.member_id, g.host_member_id)
               and not exists (select 1 from public.predictions pr where pr.participant_id = p2.id)
           ) as missing_prediction,
           coalesce(e.title_override, mv.title) as title, t.name as theater,
           s.starts_at,
           to_char(s.starts_at at time zone v_zone, 'FMHH12:MI AM') as starts,
           to_char((s.starts_at - v_early) at time zone v_zone, 'FMHH12:MI AM') as arrive
    from public.events e
    join public.showtimes s on s.id = e.selected_showtime_id
    join public.theaters t on t.id = s.theater_id
    join public.movies mv on mv.id = e.movie_id
    join public.event_participants p on p.event_id = e.id and p.rsvp_status in ('going', 'maybe')
         and p.confirmation_status is distinct from 'not_attending'
    left join public.guests g on g.id = p.guest_id
    where e.ended_at is null and s.starts_at > now() and s.starts_at - now() <= interval '24 hours'
  loop
    perform private.notify(a.member_id, a.event_id, 'event_reminder',
      private.capitalized(private.when_text(a.starts_at)),
      'Starts ' || a.starts || ' at ' || a.theater || '. Be there by ' || a.arrive || ' to get seats and catch the previews.' || case when a.missing_prediction then ' Predict before it starts: it locks when the movie begins.' else '' end,
      jsonb_build_object('event_id', a.event_id),
      'event_reminder:' || a.event_id || ':' || a.schedule_revision);
  end loop;

  -- An hour before it is time to be there: head out. Same people as the day-before reminder.
  for a in
    select e.id as event_id, e.schedule_revision, coalesce(p.member_id, g.host_member_id) as member_id,
           exists (
             select 1 from public.event_participants p2
             left join public.guests g2 on g2.id = p2.guest_id
             where p2.event_id = e.id and p2.confirmation_status = 'attending'
               and coalesce(p2.member_id, g2.host_member_id) = coalesce(p.member_id, g.host_member_id)
               and not exists (select 1 from public.predictions pr where pr.participant_id = p2.id)
           ) as missing_prediction,
           coalesce(e.title_override, mv.title) as title, t.name as theater,
           to_char(s.starts_at at time zone v_zone, 'FMHH12:MI AM') as starts,
           to_char((s.starts_at - v_early) at time zone v_zone, 'FMHH12:MI AM') as arrive
    from public.events e
    join public.showtimes s on s.id = e.selected_showtime_id
    join public.theaters t on t.id = s.theater_id
    join public.movies mv on mv.id = e.movie_id
    join public.event_participants p on p.event_id = e.id and p.rsvp_status in ('going', 'maybe')
         and p.confirmation_status is distinct from 'not_attending'
    left join public.guests g on g.id = p.guest_id
    where e.ended_at is null and s.starts_at - v_early > now() and s.starts_at - v_early - now() <= interval '1 hour'
  loop
    perform private.notify(a.member_id, a.event_id, 'arrival_reminder', 'Head out soon: be there by ' || a.arrive,
      'Starts ' || a.starts || ' at ' || a.theater || '.' || case when a.missing_prediction then ' Predict before it starts: it locks when the movie begins.' else '' end,
      jsonb_build_object('event_id', a.event_id),
      'arrival:' || a.event_id || ':' || a.schedule_revision);
  end loop;
end;
$$;
