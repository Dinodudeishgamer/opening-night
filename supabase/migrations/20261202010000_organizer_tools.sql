-- The Organizer area: the things Dino used to ask Claude to do by hand.
--
-- 1. Scheduled messages. Dino writes a notification now and picks when it
--    goes out ("Doors at 7", an hour before the movie). The 5-minute tick
--    sends whatever is due, so one can arrive up to five minutes late. Until
--    then it can be cancelled. Who gets it is fixed when it is written.
--
-- 2. Telling everyone about several quiet nights at once, in one
--    notification instead of one per night.
--
-- 3. Changing the selected showtime's time quietly: nobody is asked to
--    confirm again and nobody is notified (Dino tells the people coming
--    himself, or sends them a message from the Organizer). Reminders are
--    planned again for the new time.
--
-- Only additions, plus private.tick() learning to send what is due.

-- ---------------------------------------------------------------------------
-- 1. Scheduled messages
-- ---------------------------------------------------------------------------

create table private.scheduled_notifications (
  id           uuid        primary key default gen_random_uuid(),
  title        text        not null,
  body         text,
  event_id     uuid        references public.events (id) on delete cascade,
  -- null means every active member.
  member_ids   uuid[],
  send_at      timestamptz not null,
  -- How long it stays in the Inbox once sent; null means until removed.
  lasts_hours  integer,
  -- Who it was written for, in words ("Confirmed"), for the list.
  audience     text,
  created_at   timestamptz not null default now(),
  sent_at      timestamptz,
  canceled_at  timestamptz,
  recipients   integer,
  constraint scheduled_notifications_title_check check (btrim(title) <> '' and char_length(title) <= 120),
  constraint scheduled_notifications_body_check check (char_length(coalesce(body, '')) <= 500),
  constraint scheduled_notifications_lasts_check check (lasts_hours is null or lasts_hours between 1 and 720),
  constraint scheduled_notifications_audience_check check (char_length(coalesce(audience, '')) <= 60)
);

create index scheduled_notifications_due_idx on private.scheduled_notifications (send_at)
  where sent_at is null and canceled_at is null;

alter table private.scheduled_notifications enable row level security;
revoke all on table private.scheduled_notifications from public, anon, authenticated, service_role;

-- Writes one announcement to every chosen active member's Inbox (which
-- pushes it). Shared by sending now and by the tick. Returns the batch and
-- how many it reached.
create function private.deliver_announcement(
  p_title text, p_body text, p_event_id uuid, p_member_ids uuid[], p_expires_at timestamptz
)
returns table (batch text, recipients integer) language plpgsql set search_path = '' as $$
declare
  v_batch text := gen_random_uuid()::text;
  v_count integer;
begin
  select count(*) into v_count from public.members m
  where m.status = 'active' and (p_member_ids is null or m.id = any (p_member_ids));
  perform private.notify(m.id, p_event_id, 'announcement', btrim(p_title), nullif(btrim(p_body), ''),
                         case when p_event_id is null then '{}'::jsonb else jsonb_build_object('event_id', p_event_id) end,
                         'announcement:' || v_batch)
  from public.members m
  where m.status = 'active' and (p_member_ids is null or m.id = any (p_member_ids));
  if p_expires_at is not null then
    update public.notifications n set expires_at = p_expires_at
    where n.kind = 'announcement' and n.dedupe_key = 'announcement:' || v_batch;
  end if;
  return query select v_batch, v_count;
end;
$$;

revoke all on function private.deliver_announcement(text, text, uuid, uuid[], timestamptz) from public, anon, authenticated, service_role;

create function private.schedule_notification_impl(
  p_title text, p_body text, p_event_id uuid, p_member_ids uuid[], p_send_at timestamptz,
  p_lasts_hours integer default null, p_audience text default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := private.require_owner();
  v_id    uuid;
begin
  if p_title is null or btrim(p_title) = '' or char_length(p_title) > 120 or char_length(coalesce(p_body, '')) > 500 then
    raise exception 'A notification needs a short title.' using errcode = '22023';
  end if;
  if p_send_at is null or p_send_at <= now() then
    raise exception 'Pick a time in the future.' using errcode = '22023';
  end if;
  if p_send_at > now() + interval '90 days' then
    raise exception 'Schedule it within the next 90 days.' using errcode = '22023';
  end if;
  if p_lasts_hours is not null and (p_lasts_hours < 1 or p_lasts_hours > 720) then
    raise exception 'It can stay in the Inbox for up to 30 days.' using errcode = '22023';
  end if;
  if p_member_ids is not null and cardinality(p_member_ids) = 0 then
    raise exception 'Pick at least one person.' using errcode = '22023';
  end if;
  if p_event_id is not null and not exists (select 1 from public.events e where e.id = p_event_id) then
    raise exception 'That event no longer exists.' using errcode = 'P0002';
  end if;
  insert into private.scheduled_notifications (title, body, event_id, member_ids, send_at, lasts_hours, audience)
  values (btrim(p_title), nullif(btrim(p_body), ''), p_event_id, p_member_ids, p_send_at, p_lasts_hours,
          nullif(btrim(left(coalesce(p_audience, ''), 60)), ''))
  returning id into v_id;
  perform private.write_audit('notification.scheduled', 'private.scheduled_notifications', v_id,
    jsonb_build_object('event_id', p_event_id, 'send_at', p_send_at,
                       'recipients', case when p_member_ids is null then null else cardinality(p_member_ids) end));
  return v_id;
end;
$$;

create function private.cancel_scheduled_notification_impl(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_owner uuid := private.require_owner();
begin
  update private.scheduled_notifications s set canceled_at = now()
  where s.id = p_id and s.sent_at is null and s.canceled_at is null;
  if not found then
    raise exception 'That message has already gone out or was cancelled.' using errcode = 'P0001';
  end if;
  perform private.write_audit('notification.schedule_cancelled', 'private.scheduled_notifications', p_id, '{}'::jsonb);
end;
$$;

-- What is still waiting to go out, soonest first.
create function private.list_scheduled_notifications_impl()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_owner();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', s.id, 'title', s.title, 'body', s.body, 'event_id', s.event_id, 'send_at', s.send_at,
             'lasts_hours', s.lasts_hours, 'audience', s.audience,
             'recipients', case when s.member_ids is null
                                then (select count(*) from public.members m where m.status = 'active')
                                else cardinality(s.member_ids) end)
           order by s.send_at)
    from private.scheduled_notifications s
    where s.sent_at is null and s.canceled_at is null
  ), '[]'::jsonb);
end;
$$;

-- Sends what is due. Called by the tick.
create function private.send_scheduled_notifications()
returns void language plpgsql set search_path = '' as $$
declare
  s record;
  d record;
begin
  for s in
    select * from private.scheduled_notifications x
    where x.sent_at is null and x.canceled_at is null and x.send_at <= now()
    order by x.send_at
    for update skip locked
  loop
    select * into d from private.deliver_announcement(
      s.title, s.body, s.event_id, s.member_ids,
      case when s.lasts_hours is null then null else now() + make_interval(hours => s.lasts_hours) end);
    update private.scheduled_notifications x set sent_at = now(), recipients = d.recipients where x.id = s.id;
    perform private.write_audit('notification.sent', 'public.notifications', null,
      jsonb_build_object('recipients', d.recipients, 'event_id', s.event_id, 'batch', d.batch, 'scheduled', s.id));
  end loop;
end;
$$;

revoke all on function private.send_scheduled_notifications() from public, anon, authenticated, service_role;

-- The tick from 20261006100000_notifications, now also sending scheduled messages.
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
end;
$$;

revoke all on function private.tick() from public, anon, authenticated, service_role;

create function public.schedule_notification(
  p_title text, p_body text, p_event_id uuid, p_member_ids uuid[], p_send_at timestamptz,
  p_lasts_hours integer default null, p_audience text default null
)
returns uuid language sql security invoker set search_path = ''
as $$ select private.schedule_notification_impl(p_title, p_body, p_event_id, p_member_ids, p_send_at, p_lasts_hours, p_audience) $$;

create function public.cancel_scheduled_notification(p_id uuid)
returns void language sql security invoker set search_path = ''
as $$ select private.cancel_scheduled_notification_impl(p_id) $$;

create function public.list_scheduled_notifications()
returns jsonb language sql stable security invoker set search_path = ''
as $$ select private.list_scheduled_notifications_impl() $$;

select private.grant_rpc('schedule_notification', 'authenticated');
select private.grant_rpc('cancel_scheduled_notification', 'authenticated');
select private.grant_rpc('list_scheduled_notifications', 'authenticated');

-- ---------------------------------------------------------------------------
-- 2. Telling everyone about several quiet nights at once
-- ---------------------------------------------------------------------------

-- One night: the usual "New movie night!" on that night. Several: one
-- notification naming them all, not tied to any one night.
create function private.announce_events_impl(p_event_ids uuid[])
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_owner  uuid := private.require_owner();
  v_ids    uuid[];
  v_titles text;
  v_key    text := 'event_created:batch:' || gen_random_uuid()::text;
begin
  select array_agg(distinct x) into v_ids from unnest(coalesce(p_event_ids, '{}')) x;
  if v_ids is null then
    raise exception 'Pick at least one night.' using errcode = '22023';
  end if;
  -- Lock them all; each must exist, be quiet, and not be over.
  perform private.lock_event(x) from unnest(v_ids) x;
  if exists (select 1 from public.events e where e.id = any (v_ids) and (e.announced_at is not null or e.ended_at is not null)) then
    raise exception 'Everyone has already been told about one of those nights.' using errcode = 'P0001';
  end if;

  if cardinality(v_ids) = 1 then
    perform private.announce_new_event(v_ids[1]);
  else
    select string_agg(coalesce(e.title_override, mv.title), ', ' order by e.created_at) into v_titles
    from public.events e join public.movies mv on mv.id = e.movie_id where e.id = any (v_ids);
    update public.events e set announced_at = now() where e.id = any (v_ids);
    perform private.notify(m.id, null, 'event_created', cardinality(v_ids) || ' new movie nights: ' || v_titles,
                           'Are you in? RSVP in the app.', jsonb_build_object('event_ids', to_jsonb(v_ids)), v_key)
    from public.members m
    where m.status = 'active' and m.id <> v_owner;
  end if;

  perform private.write_audit('event.announced', 'public.events', x,
    jsonb_build_object('together', cardinality(v_ids)))
  from unnest(v_ids) x;
  return cardinality(v_ids);
end;
$$;

create function public.announce_events(p_event_ids uuid[])
returns integer language sql security invoker set search_path = ''
as $$ select private.announce_events_impl(p_event_ids) $$;

select private.grant_rpc('announce_events', 'authenticated');

-- ---------------------------------------------------------------------------
-- 3. Changing the time quietly
-- ---------------------------------------------------------------------------

create function private.change_showtime_quietly_impl(p_event_id uuid, p_starts_at timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_owner    uuid := private.require_owner();
  v_event    public.events%rowtype := private.lock_event(p_event_id);
  v_showtime public.showtimes%rowtype;
begin
  if v_event.selected_showtime_id is null then
    raise exception 'Pick the showtime first.' using errcode = 'P0001';
  end if;
  if v_event.ended_at is not null then
    raise exception 'This movie night is over.' using errcode = 'P0001';
  end if;
  if p_starts_at is null or p_starts_at <= now() then
    raise exception 'The new time must be in the future.' using errcode = '22023';
  end if;
  select * into v_showtime from public.showtimes s where s.id = v_event.selected_showtime_id;
  if p_starts_at = v_showtime.starts_at then
    return;
  end if;

  update public.showtimes s set starts_at = p_starts_at, revision = s.revision + 1 where s.id = v_showtime.id;
  -- A new schedule revision plans the day-of reminders again for the new
  -- time. Confirmations stand: nobody is asked again.
  update public.events e set schedule_revision = e.schedule_revision + 1 where e.id = p_event_id;
  perform private.write_audit('event.showtime_changed_quietly', 'public.showtimes', v_showtime.id,
    jsonb_build_object('event_id', p_event_id, 'from', v_showtime.starts_at, 'to', p_starts_at));
  perform private.event_changed(p_event_id);
end;
$$;

create function public.change_showtime_quietly(p_event_id uuid, p_starts_at timestamptz)
returns void language sql security invoker set search_path = ''
as $$ select private.change_showtime_quietly_impl(p_event_id, p_starts_at) $$;

select private.grant_rpc('change_showtime_quietly', 'authenticated');
