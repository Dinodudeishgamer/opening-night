-- Predictions lock when the movie starts.
--
-- A prediction is a guess before the lights go down, but the app took them
-- until Dino ended the night, so one could be made during the movie or on
-- the way home. Now members (for themselves and their guests) can predict
-- until the selected showtime starts. Dino is not bound by it: at check-in
-- he can still enter a late arrival's prediction (check_in, door_check_in,
-- walk_in), and his own and his corrections work as before, until the night
-- ends.
--
-- The "predict" to-do follows the same rule, and is now due at the
-- showtime, so Home says when it closes.
--
-- private.submit_prediction_impl() and private.pending_actions() as before,
-- with the lock added.

create or replace function private.submit_prediction_impl(p_participant_id uuid, p_score numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_me     uuid := private.require_member();
  v_part   public.event_participants%rowtype;
  v_event  public.events%rowtype;
  v_mine   boolean;
  v_starts timestamptz;
begin
  if not private.valid_score(p_score) then
    raise exception 'A prediction is 0.00 to 5.00.' using errcode = '22023';
  end if;
  select * into v_part from public.event_participants p where p.id = p_participant_id;
  if not found then
    raise exception 'That person is not on this event.' using errcode = 'P0002';
  end if;
  v_event := private.lock_event(v_part.event_id);
  v_mine := v_part.member_id is not distinct from v_me or exists (
    select 1 from public.guests g where g.id = v_part.guest_id and g.host_member_id = v_me);
  if not v_mine then
    perform private.require_owner();
  end if;
  if v_event.ended_at is not null then
    raise exception 'This movie night is over.' using errcode = 'P0001';
  end if;
  if v_part.confirmation_status is distinct from 'attending' then
    raise exception 'Only confirmed attendees predict.' using errcode = 'P0001';
  end if;
  select s.starts_at into v_starts from public.showtimes s where s.id = v_event.selected_showtime_id;
  if v_starts is not null and now() >= v_starts and private.current_owner_id() is null then
    raise exception 'Predictions closed when the movie started.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.predictions pr where pr.participant_id = p_participant_id) then
    raise exception 'That prediction is locked in.' using errcode = 'P0001';
  end if;

  insert into public.predictions (participant_id, event_id, score, is_active)
  values (p_participant_id, v_event.id, p_score, true);
  if not v_mine then
    perform private.write_audit('prediction.entered_by_owner', 'public.predictions', p_participant_id,
      jsonb_build_object('event_id', v_event.id));
  end if;
end;
$$;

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
    -- Pay: every unpaid charge, for as long as it is unpaid (into Past).
    select c.event_id, coalesce(p.member_id, g.host_member_id), p.id, 'pay', null
    from public.charges c
    join public.event_participants p on p.id = c.participant_id
    left join public.guests g on g.id = p.guest_id
    where c.status = 'unpaid'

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
