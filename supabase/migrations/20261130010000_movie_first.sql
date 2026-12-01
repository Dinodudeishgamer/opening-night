-- Movie first. A notification about a movie night now starts with the movie,
-- so a lock screen full of them says at a glance which night each is about:
--   "Showtime picked · Dune: Part Three"  ->  "Dune: Part Three · Showtime picked"
-- Titles that already start with the movie, or that Dino wrote with the
-- movie in them, are left as they are.

create or replace function private.notify(
  p_member_id uuid, p_event_id uuid, p_kind text, p_title text, p_body text,
  p_data jsonb default '{}'::jsonb, p_dedupe_key text default null
)
returns void language plpgsql set search_path = '' as $$
declare
  v_title text := p_title;
  v_movie text;
begin
  if p_event_id is not null then
    select coalesce(e.title_override, mv.title) into v_movie
    from public.events e join public.movies mv on mv.id = e.movie_id
    where e.id = p_event_id;
    if v_movie is not null and position(lower(v_movie) in lower(p_title)) = 0 then
      v_title := v_movie || ' · ' || p_title;
    end if;
  end if;

  insert into public.notifications (recipient_member_id, event_id, kind, title, body, data, dedupe_key)
  select m.id, p_event_id, p_kind, v_title, p_body, coalesce(p_data, '{}'::jsonb), p_dedupe_key
  from public.members m
  where m.id = p_member_id and m.status = 'active'
  on conflict (recipient_member_id, dedupe_key) do nothing;
end;
$$;

-- "Hexed · New movie night!" rather than "New movie night: Hexed".
create or replace function private.announce_new_event(p_event_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  update public.events e set announced_at = now() where e.id = p_event_id;
  perform private.notify(m.id, p_event_id, 'event_created', 'New movie night!',
                         'Are you in? RSVP in the app.', jsonb_build_object('event_id', p_event_id), 'event_created:' || p_event_id)
  from public.members m
  where m.status = 'active'
    and m.id is distinct from (select e.created_by_member_id from public.events e where e.id = p_event_id);
end;
$$;
