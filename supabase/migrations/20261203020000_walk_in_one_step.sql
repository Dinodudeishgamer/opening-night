-- A walk-in in one step, safe to retry.
--
-- "Add and check in" used to be four calls from the phone: add the walk-in,
-- set their seat, look up their charge, mark it paid. With bad signal in the
-- lobby one of the later calls could fail after the first had gone through,
-- and tapping the button again added the guest (and their charge) a second
-- time.
--
-- walk_in does all of it in one transaction, and takes a request id the
-- phone makes when the form opens and keeps until it succeeds. A retry with
-- the same id (because the answer was lost, not the work) returns the person
-- already added instead of adding them again.
--
-- add_walk_in stays as it was for app builds that still call it.
--
-- Only additions.

create table private.walk_in_requests (
  request_id     uuid        primary key,
  participant_id uuid        not null references public.event_participants (id) on delete cascade,
  created_at     timestamptz not null default now()
);

alter table private.walk_in_requests enable row level security;
revoke all on table private.walk_in_requests from public, anon, authenticated, service_role;

create function private.walk_in_impl(
  p_event_id uuid, p_request_id uuid, p_member_id uuid default null, p_guest_name text default null,
  p_host_member_id uuid default null, p_prediction numeric default null, p_seat text default null,
  p_paid boolean default false
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := private.require_owner();
  v_part  uuid;
begin
  if p_request_id is null then
    raise exception 'A walk-in needs a request id.' using errcode = '22023';
  end if;
  -- Holding the event serializes two tries of the same request.
  perform private.lock_event(p_event_id);
  select r.participant_id into v_part from private.walk_in_requests r where r.request_id = p_request_id;
  if found then
    return v_part;
  end if;

  v_part := private.add_walk_in_impl(p_event_id, p_member_id, p_guest_name, p_host_member_id, p_prediction);
  if nullif(btrim(coalesce(p_seat, '')), '') is not null then
    perform private.set_seat_impl(v_part, p_seat);
  end if;
  if p_paid then
    perform private.door_check_in_impl(v_part, null, true);
  end if;
  insert into private.walk_in_requests (request_id, participant_id) values (p_request_id, v_part);
  return v_part;
end;
$$;

create function public.walk_in(
  p_event_id uuid, p_request_id uuid, p_member_id uuid default null, p_guest_name text default null,
  p_host_member_id uuid default null, p_prediction numeric default null, p_seat text default null,
  p_paid boolean default false
)
returns uuid language sql security invoker set search_path = ''
as $$ select private.walk_in_impl(p_event_id, p_request_id, p_member_id, p_guest_name, p_host_member_id, p_prediction, p_seat, p_paid) $$;

select private.grant_rpc('walk_in', 'authenticated');
