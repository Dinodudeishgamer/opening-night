-- The end of the night.
--
-- 1. A reminder to end it. Nothing opens ratings until Dino ends the night,
--    and nothing reminded him. Now, an hour after the movie should be over
--    (showtime + runtime, or two hours when the runtime is unknown), Dino gets
--    one "Ready to end the night?" notification, once per schedule.
--
-- 2. Checked in after the night ended. Ending the night sends "How was it?"
--    to everyone checked in. Someone checked in afterwards (Dino forgot, or
--    fixed a mis-tap) never got it. Now check-in sends it to them (or to a
--    guest's host) while the 48 hours are open. The notification's dedupe
--    key is the one end_event uses, so nobody gets it twice.
--
-- The warning on End that lists who is not checked in is in the app.
--
-- Additions, plus private.tick() calling the new reminder and
-- private.check_in_impl() gaining the late notification.

-- ---------------------------------------------------------------------------
-- 1. Reminder to end the night
-- ---------------------------------------------------------------------------

create function private.plan_end_reminders()
returns void language plpgsql set search_path = '' as $$
declare
  v_owner uuid;
  a       record;
begin
  select m.id into v_owner from public.members m where m.role = 'owner' and m.status = 'active';
  if v_owner is null then
    return;
  end if;
  for a in
    select e.id as event_id, e.schedule_revision
    from public.events e
    join public.showtimes s on s.id = e.selected_showtime_id
    join public.movies mv on mv.id = e.movie_id
    where e.ended_at is null
      and now() >= s.starts_at + make_interval(mins => coalesce(mv.runtime_minutes, 120) + 60)
      -- Not for nights long forgotten, should one ever be left open.
      and now() < s.starts_at + interval '7 days'
  loop
    perform private.notify(v_owner, a.event_id, 'end_reminder', 'Ready to end the night?',
      'Ending it opens ratings for 48 hours. Check in anyone you missed first.',
      jsonb_build_object('event_id', a.event_id, 'kind', 'end_reminder'),
      'end_reminder:' || a.event_id || ':' || a.schedule_revision);
  end loop;
end;
$$;

revoke all on function private.plan_end_reminders() from public, anon, authenticated, service_role;

-- As in organizer_tools, with the end reminder added.
create or replace function private.tick()
returns void language plpgsql set search_path = '' as $$
declare e record;
begin
  for e in select ev.id, ev.rsvp_deadline, ev.selected_showtime_id, ev.confirmation_deadline
           from public.events ev where ev.ended_at is null
  loop
    if now() >= e.rsvp_deadline then
      perform private.settle_rsvp(e.id);
    end if;
    perform private.event_changed(e.id);
    if e.selected_showtime_id is not null and now() >= e.confirmation_deadline then
      perform private.settle_confirmations(e.id);
    end if;
  end loop;
  perform private.plan_notifications();
  perform private.send_scheduled_notifications();
  perform private.plan_end_reminders();
end;
$$;

revoke all on function private.tick() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. "How was it?" for a late check-in
-- ---------------------------------------------------------------------------

-- As in predictions_checkin_ratings, with the late notification at the end.
create or replace function private.check_in_impl(p_participant_id uuid, p_prediction numeric default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := private.require_owner();
  v_part  public.event_participants%rowtype;
  v_event public.events%rowtype;
  v_payer uuid;
begin
  if p_prediction is not null and not private.valid_score(p_prediction) then
    raise exception 'A prediction is 0.00 to 5.00.' using errcode = '22023';
  end if;
  select * into v_part from public.event_participants p where p.id = p_participant_id;
  if not found then
    raise exception 'That person is not on this event.' using errcode = 'P0002';
  end if;
  v_event := private.lock_event(v_part.event_id);
  if v_event.selected_showtime_id is null then
    raise exception 'There is no showtime to check in for yet.' using errcode = 'P0001';
  end if;

  update public.event_participants p
  set checked_in_at = coalesce(p.checked_in_at, now()),
      checked_in_by_member_id = coalesce(p.checked_in_by_member_id, v_owner),
      rsvp_status = case when p.rsvp_status in ('going', 'maybe') then p.rsvp_status else 'going' end,
      rsvp_updated_at = case when p.rsvp_status in ('going', 'maybe') then p.rsvp_updated_at else now() end,
      confirmation_status = 'attending',
      confirmation_updated_at = case when p.confirmation_status = 'attending' then p.confirmation_updated_at else now() end
  where p.id = p_participant_id;

  if p_prediction is not null and v_event.ended_at is null then
    insert into public.predictions (participant_id, event_id, score, is_active)
    values (p_participant_id, v_event.id, p_prediction, true)
    on conflict (participant_id) do nothing;
  end if;
  update public.predictions pr set is_active = true where pr.participant_id = p_participant_id;

  perform private.participant_attendance_changed(p_participant_id);
  perform private.write_audit('checkin.recorded', 'public.event_participants', p_participant_id,
    jsonb_build_object('event_id', v_event.id, 'prediction_entered', p_prediction is not null));

  -- The night is already over: they missed "How was it?". Send it now while
  -- rating is open, to them or to the host who rates for a guest.
  if v_part.checked_in_at is null and v_event.ended_at is not null and now() < v_event.ended_at + interval '48 hours' then
    select coalesce(v_part.member_id, g.host_member_id) into v_payer
    from (select 1) x left join public.guests g on g.id = v_part.guest_id;
    perform private.notify(v_payer, v_event.id, 'rating_open', 'How was it?',
                           'Rate the movie by ' || private.when_text(v_event.ended_at + interval '48 hours') || '.',
                           jsonb_build_object('event_id', v_event.id),
                           'rating_open:' || v_event.id);
  end if;
end;
$$;
