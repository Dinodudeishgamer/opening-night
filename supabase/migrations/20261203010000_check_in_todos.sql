-- Check-in handles what is missing, in one step.
--
-- At the door Dino checks someone in and, in the same tap, types in the
-- prediction they never made and marks their ticket paid. Members and guests
-- alike. Only Dino.
--
-- 1. predictions.entered_by_member_id: who typed the prediction in (the
--    person, their host for a guest, or Dino), like checked_in_by_member_id
--    and marked_paid_by_member_id. Set by the database on every write of a
--    score, so no write path can forget it. Rows from before this are null.
--
-- 2. door_check_in(participant, prediction?, paid?): check-in, the missing
--    prediction and the payment, in one transaction. Works on someone already
--    checked in too (only the leftovers are done). Returns what happened, so
--    the app can say when the person had predicted on their own phone in the
--    meantime (theirs is kept: a prediction is never replaced here).
--
-- The rules for everyone else do not change: a prediction is still insert
-- only for members, still closes when the night ends, and Dino's entry counts
-- exactly as if the person had submitted it (it opens the group's predictions
-- to them, as their own would). Ratings are untouched. check_in stays as it
-- was for app builds that still call it.
--
-- Only additions, plus a trigger on predictions.

-- ---------------------------------------------------------------------------
-- 1. Who entered a prediction
-- ---------------------------------------------------------------------------

alter table public.predictions
  add column entered_by_member_id uuid references public.members (id) on delete restrict;

comment on column public.predictions.entered_by_member_id is
  'The member who typed the current score in: the participant, a guest''s host, or the organizer. '
  'Null for predictions from before this was recorded. Set by trigger.';

create function private.predictions_record_entered_by()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.score is distinct from old.score then
    new.entered_by_member_id := private.current_member_id();
  else
    new.entered_by_member_id := old.entered_by_member_id;
  end if;
  return new;
end;
$$;

revoke all on function private.predictions_record_entered_by() from public, anon, authenticated, service_role;

create trigger record_entered_by before insert or update on public.predictions
  for each row execute function private.predictions_record_entered_by();

-- ---------------------------------------------------------------------------
-- 2. Check-in with the to-dos
-- ---------------------------------------------------------------------------

create function private.door_check_in_impl(
  p_participant_id uuid, p_prediction numeric default null, p_paid boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_owner  uuid := private.require_owner();
  v_part   public.event_participants%rowtype;
  v_event  public.events%rowtype;
  v_had    boolean;
  v_charge public.charges%rowtype;
begin
  if p_prediction is not null then
    perform private.valid_score(p_prediction);
  end if;
  select * into v_part from public.event_participants p where p.id = p_participant_id;
  if not found then
    raise exception 'That person is not on this event.' using errcode = 'P0002';
  end if;
  v_event := private.lock_event(v_part.event_id);
  if p_prediction is not null and v_event.ended_at is not null then
    raise exception 'This movie night is over, so predictions are closed.' using errcode = 'P0001';
  end if;
  v_had := exists (select 1 from public.predictions pr where pr.participant_id = p_participant_id);

  if v_part.checked_in_at is null then
    perform private.check_in_impl(p_participant_id, p_prediction);
  elsif p_prediction is not null and not v_had then
    -- Already in: only the prediction is missing. It counts if they are
    -- still attending, the same as one they made themselves.
    insert into public.predictions (participant_id, event_id, score, is_active)
    values (p_participant_id, v_event.id, p_prediction, v_part.confirmation_status is not distinct from 'attending')
    on conflict (participant_id) do nothing;
    perform private.write_audit('prediction.entered_by_owner', 'public.predictions', p_participant_id,
      jsonb_build_object('event_id', v_event.id, 'at', 'check_in'));
  end if;

  -- Checking in may have just created their charge (someone who had not
  -- been attending), so it is looked up afterwards.
  if p_paid then
    select * into v_charge from public.charges c where c.participant_id = p_participant_id;
    if found and v_charge.status <> 'paid' then
      perform private.set_charge_paid_impl(v_charge.id, true);
    end if;
  end if;
  select * into v_charge from public.charges c where c.participant_id = p_participant_id;

  return jsonb_build_object(
    'prediction', case when p_prediction is null then null when v_had then 'kept' else 'saved' end,
    'charge', case when v_charge.id is null then null else v_charge.status end,
    'amount_cents', v_charge.amount_cents);
end;
$$;

create function public.door_check_in(
  p_participant_id uuid, p_prediction numeric default null, p_paid boolean default false
)
returns jsonb language sql security invoker set search_path = ''
as $$ select private.door_check_in_impl(p_participant_id, p_prediction, p_paid) $$;

select private.grant_rpc('door_check_in', 'authenticated');
