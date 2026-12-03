-- Seats saved together.
--
-- The Organizer's seat editor wrote one set_seat call per changed seat, one
-- after another: fifteen round trips for a full row, and with bad signal it
-- could stop halfway with some seats saved and some not. set_seats takes
-- them all and saves them in one transaction: all or none.
--
-- set_seat stays as it was. Only additions.

-- p_seats: [{"participant_id": "...", "seat": "F12"}, ...]; an empty or null
-- seat clears it. Every person must be on this event.
create function private.set_seats_impl(p_event_id uuid, p_seats jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := private.require_owner();
  v_entry jsonb;
  v_part  uuid;
  v_count integer := 0;
begin
  if p_seats is null or jsonb_typeof(p_seats) <> 'array' then
    raise exception 'Seats come as a list.' using errcode = '22023';
  end if;
  perform private.lock_event(p_event_id);
  for v_entry in select * from jsonb_array_elements(p_seats)
  loop
    begin
      v_part := (v_entry ->> 'participant_id')::uuid;
    exception when invalid_text_representation then
      v_part := null;
    end;
    if v_part is null or not exists (
      select 1 from public.event_participants p where p.id = v_part and p.event_id = p_event_id
    ) then
      raise exception 'That person is not on this event.' using errcode = 'P0002';
    end if;
    perform private.set_seat_impl(v_part, v_entry ->> 'seat');
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

create function public.set_seats(p_event_id uuid, p_seats jsonb)
returns integer language sql security invoker set search_path = ''
as $$ select private.set_seats_impl(p_event_id, p_seats) $$;

select private.grant_rpc('set_seats', 'authenticated');
