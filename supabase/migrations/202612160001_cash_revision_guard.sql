-- Apply before upgrading both Edge Functions. Keep the guards on rollback.
begin;
-- A delete can arrive before the first insert. Keep its revision even then.
create table if not exists public.cash_delete_fences (
 firebase_uid text not null, transaction_id text not null, revision timestamptz not null,
 primary key(firebase_uid,transaction_id)
);
alter table public.cash_delete_fences enable row level security;
revoke all on public.cash_delete_fences from public,anon,authenticated;
grant select,insert,update on public.cash_delete_fences to service_role;

create or replace function public.apply_cash_movement(item jsonb, removing boolean)
returns text language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
 incoming public.petty_cash_movements;
 prior public.petty_cash_movements;
 fence timestamptz;
begin
 incoming := jsonb_populate_record(null::public.petty_cash_movements,item);
 if incoming.source_updated_at is null or removing is null then return 'conflict'; end if;
 -- Serialize even when there is no row yet. The lock expires at commit/rollback.
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(incoming.firebase_uid,incoming.transaction_id)::text,512));
 select * into prior from public.petty_cash_movements
 where firebase_uid=incoming.firebase_uid and transaction_id=incoming.transaction_id for update;
 select revision into fence from public.cash_delete_fences
 where firebase_uid=incoming.firebase_uid and transaction_id=incoming.transaction_id;
 if incoming.source_updated_at < greatest(prior.source_updated_at,fence) then return 'superseded'; end if;
 if removing then
   if fence=incoming.source_updated_at and (prior.id is null or prior.deleted_at is not null) then
     return 'already-applied';
   end if;
   -- Legacy clients lack an operation ID. Require the original snapshot on a tie.
   if prior.source_updated_at=incoming.source_updated_at and (
      prior.payload->>'cashOperationId' is distinct from incoming.payload->>'cashOperationId'
      or (nullif(prior.payload->>'cashOperationId','') is null and prior.payload is distinct from incoming.payload)
   ) then return 'conflict'; end if;
   insert into public.cash_delete_fences values(incoming.firebase_uid,incoming.transaction_id,incoming.source_updated_at)
     on conflict(firebase_uid,transaction_id) do update set revision=excluded.revision;
   update public.petty_cash_movements set deleted_at=coalesce(deleted_at,now()),updated_at=now()
     where id=prior.id;
   return 'applied';
 end if;
 if incoming.source_updated_at=fence then return 'superseded'; end if;
 if incoming.source_updated_at=prior.source_updated_at then
   if prior.deleted_at is not null then return 'superseded'; end if;
   if prior.payload=incoming.payload and prior.amount=incoming.amount then return 'already-applied'; end if;
   return 'conflict';
 end if;
 insert into public.petty_cash_movements
 (firebase_uid,transaction_id,project_id,period_id,record_number,movement_type,amount,invoice_date,
 provider,ncf,rnc_emisor,source_created_at,source_updated_at,payload)
 select firebase_uid,transaction_id,project_id,period_id,record_number,movement_type,amount,invoice_date,
 provider,ncf,rnc_emisor,source_created_at,source_updated_at,payload from jsonb_populate_record(null::public.petty_cash_movements,item)
 on conflict(firebase_uid,transaction_id) do update set
 project_id=excluded.project_id, period_id=excluded.period_id,record_number=excluded.record_number,
 movement_type=excluded.movement_type,amount=excluded.amount,invoice_date=excluded.invoice_date,
 provider=excluded.provider,ncf=excluded.ncf,rnc_emisor=excluded.rnc_emisor,
 source_created_at=excluded.source_created_at,source_updated_at=excluded.source_updated_at,
 payload=excluded.payload,deleted_at=null,updated_at=now();
 return 'applied';
end $$;
revoke all on function public.apply_cash_movement(jsonb,boolean) from public,anon,authenticated;
grant execute on function public.apply_cash_movement(jsonb,boolean) to service_role;

-- The row lock taken by ON CONFLICT protects the pointer and its archive together.
create or replace function public.guard_cash_photo() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
 if new.storage_path=old.storage_path then
   if new.deleted_at is distinct from old.deleted_at and new.uploaded_at=old.uploaded_at then return new; end if;
   if old.deleted_at is not null then raise exception 'RECEIPT_SUPERSEDED'; end if;
   return old;
 end if;
 if new.confirmed_at is null or old.confirmed_at is null or new.confirmed_at<=old.confirmed_at
    or new.confirmed_at<=old.deleted_at then raise exception 'RECEIPT_SUPERSEDED'; end if;
 -- Clients compare uploaded_at at millisecond precision. Advance even if the
 -- Edge clock repeats or goes backwards. RETURNING supplies the actual version.
 new.uploaded_at := greatest(new.uploaded_at, old.uploaded_at + interval '1 millisecond');
 insert into public.petty_cash_receipt_versions
 (firebase_uid,transaction_id,storage_bucket,storage_path,mime_type,file_size_bytes,uploaded_at,deleted_at)
 values(old.firebase_uid,old.transaction_id,old.storage_bucket,old.storage_path,old.mime_type,old.file_size_bytes,old.uploaded_at,old.deleted_at)
 on conflict(storage_bucket,storage_path) do nothing;
 return new;
end $$;
drop trigger if exists cash_photo_revision on public.petty_cash_receipts;
create trigger cash_photo_revision before update on public.petty_cash_receipts
for each row execute function public.guard_cash_photo();
commit;
