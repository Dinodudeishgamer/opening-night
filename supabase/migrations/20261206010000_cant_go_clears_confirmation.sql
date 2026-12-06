-- Opening Night v3 — Can't Go means not coming, everywhere.
--
-- Switching an RSVP to Can't Go after a showtime was picked left the old
-- "attending" confirmation on the row. Every screen that lists who is coming
-- reads the confirmation, so the person still showed as coming, and when
-- tickets were recorded they were charged a share. (Dino moved someone from
-- one night of a two-night movie to the other; the night they left still
-- counted them.)
--
-- 1. set_rsvp to Can't Go clears the confirmation and makes any prediction
--    inactive, the same as answering Can't Make It. Going back to Going or
--    Maybe later means confirming again, like anyone who has not answered.
-- 2. A row can no longer be "attending" unless its RSVP is Going or Maybe.
-- 3. Rows already in that state are cleared. A charge already created is
--    left alone: who pays is Dino's call (Payments, Delete charge).

-- ---------------------------------------------------------------------------
-- 1. set_rsvp
-- ---------------------------------------------------------------------------

-- The body below is set_rsvp_impl from rsvp_guests with the Can't Go step
-- added after the upsert.
create or replace function private.set_rsvp_impl(p_event_id uuid, p_status text, p_member_id uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_me     uuid := private.require_member();
  v_target uuid := coalesce(p_member_id, v_me);
  v_event  public.events%rowtype := private.lock_event(p_event_id);
  v_old    text;
  v_part   uuid;
begin
  if p_status is null or p_status not in ('going', 'maybe', 'cant_go') then
    raise exception 'RSVP is Going, Maybe, or Can''t Go.' using errcode = '22023';
  end if;
  if v_target <> v_me then
    perform private.require_owner();
    if not exists (select 1 from public.members m where m.id = v_target and m.status = 'active') then
      raise exception 'That member is not active.' using errcode = '22023';
    end if;
  end if;
  if v_event.ended_at is not null then
    raise exception 'This movie night is over.' using errcode = 'P0001';
  end if;
  -- Dino may answer late for anyone, himself included. Members may not.
  if private.current_owner_id() is null and not private.rsvp_open(v_event) then
    raise exception 'RSVP is closed. Ask Dino if your plans changed.' using errcode = 'P0001';
  end if;
  if p_status = 'cant_go' and exists (
    select 1 from public.guests g where g.event_id = p_event_id and g.host_member_id = v_target
  ) then
    raise exception 'Remove the guest first: a guest needs a host who is coming.' using errcode = 'P0001';
  end if;

  select p.rsvp_status into v_old
  from public.event_participants p where p.event_id = p_event_id and p.member_id = v_target;

  -- Can't Go takes the confirmation with it in the same statement, so the
  -- row is never "attending" and Can't Go at once.
  insert into public.event_participants as p (event_id, member_id, rsvp_status, rsvp_updated_at)
  values (p_event_id, v_target, p_status, now())
  on conflict (event_id, member_id) do update
    set rsvp_status = excluded.rsvp_status, rsvp_updated_at = excluded.rsvp_updated_at,
        confirmation_status = case when excluded.rsvp_status = 'cant_go' then null else p.confirmation_status end,
        confirmation_updated_at = case when excluded.rsvp_status = 'cant_go' then null else p.confirmation_updated_at end
  returning p.id into v_part;

  if p_status = 'cant_go' then
    update public.predictions pr set is_active = false
    where pr.participant_id = v_part and pr.is_active;
  end if;

  if v_target <> v_me or not private.rsvp_open(v_event) then
    perform private.write_audit('rsvp.overridden', 'public.event_participants', null,
      jsonb_build_object('event_id', p_event_id, 'member_id', v_target, 'from', v_old, 'to', p_status));
  end if;
  perform private.event_changed(p_event_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2 and 3. Existing rows, then the rule
-- ---------------------------------------------------------------------------

update public.predictions pr set is_active = false
where pr.is_active and exists (
  select 1 from public.event_participants p
  where p.id = pr.participant_id and p.confirmation_status = 'attending'
    and (p.rsvp_status is null or p.rsvp_status not in ('going', 'maybe')));

update public.event_participants p
set confirmation_status = null, confirmation_updated_at = null
where p.confirmation_status = 'attending'
  and (p.rsvp_status is null or p.rsvp_status not in ('going', 'maybe'));

alter table public.event_participants
  add constraint event_participants_attending_needs_rsvp_check
  check (confirmation_status is distinct from 'attending' or rsvp_status in ('going', 'maybe'));
