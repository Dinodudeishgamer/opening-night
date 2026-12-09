-- A batch of movies, dropped all at once.
--
-- 1. A night posted quietly is a draft: members do not see it until Dino
--    tells everyone. He can post a dozen movies, fix their posters and
--    backdrops in peace, and members see them all appear together. Ended
--    nights stay visible either way (their history is everyone's).
--
-- 2. announce_events takes an optional title and body, so a batch can go
--    out as one notification in Dino's own words ("The rest of 2026
--    awaits!") instead of "12 new movie nights: <every title>". Older app
--    versions call it with the ids only and behave as before.

-- ---------------------------------------------------------------------------
-- 1. Quiet nights are drafts
-- ---------------------------------------------------------------------------

drop policy "active members read events" on public.events;

create policy "active members read events" on public.events
  for select to authenticated
  using (
    (select private.current_member_id()) is not null
    and (announced_at is not null or ended_at is not null or (select private.current_owner_id()) is not null)
  );

-- ---------------------------------------------------------------------------
-- 2. One notification, in Dino's words
-- ---------------------------------------------------------------------------

drop function public.announce_events(uuid[]);
drop function private.announce_events_impl(uuid[]);

create function private.announce_events_impl(p_event_ids uuid[], p_title text default null, p_body text default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_owner  uuid := private.require_owner();
  v_ids    uuid[];
  v_titles text;
  v_title  text := nullif(btrim(coalesce(p_title, '')), '');
  v_body   text := coalesce(nullif(btrim(coalesce(p_body, '')), ''), 'Are you in? RSVP in the app.');
  v_key    text := 'event_created:batch:' || gen_random_uuid()::text;
begin
  select array_agg(distinct x) into v_ids from unnest(coalesce(p_event_ids, '{}')) x;
  if v_ids is null then
    raise exception 'Pick at least one night.' using errcode = '22023';
  end if;
  if char_length(coalesce(v_title, '')) > 120 or char_length(v_body) > 300 then
    raise exception 'That notification is too long.' using errcode = '22023';
  end if;
  -- Lock them all; each must exist, be quiet, and not be over.
  perform private.lock_event(x) from unnest(v_ids) x;
  if exists (select 1 from public.events e where e.id = any (v_ids) and (e.announced_at is not null or e.ended_at is not null)) then
    raise exception 'Everyone has already been told about one of those nights.' using errcode = 'P0001';
  end if;

  if cardinality(v_ids) = 1 and v_title is null then
    perform private.announce_new_event(v_ids[1]);
  else
    if v_title is null then
      select cardinality(v_ids) || ' new movie nights: ' || string_agg(coalesce(e.title_override, mv.title), ', ' order by e.created_at)
      into v_title
      from public.events e join public.movies mv on mv.id = e.movie_id where e.id = any (v_ids);
    end if;
    update public.events e set announced_at = now() where e.id = any (v_ids);
    -- Not tied to one night, so the title is sent exactly as written.
    perform private.notify(m.id, null, 'event_created', v_title, v_body, jsonb_build_object('event_ids', to_jsonb(v_ids)), v_key)
    from public.members m
    where m.status = 'active' and m.id <> v_owner;
  end if;

  perform private.write_audit('event.announced', 'public.events', x,
    jsonb_build_object('together', cardinality(v_ids), 'custom_message', nullif(btrim(coalesce(p_title, '')), '') is not null))
  from unnest(v_ids) x;
  return cardinality(v_ids);
end;
$$;

create function public.announce_events(p_event_ids uuid[], p_title text default null, p_body text default null)
returns integer language sql security invoker set search_path = ''
as $$ select private.announce_events_impl(p_event_ids, p_title, p_body) $$;

select private.grant_rpc('announce_events', 'authenticated');
