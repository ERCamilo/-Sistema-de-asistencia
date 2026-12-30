-- Only sa-backups accesses these files. No new client policies on storage.objects.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('sa-private-backups','sa-private-backups',false,33554432,array['application/json'])
on conflict (id) do nothing;
do $$
begin
  if not exists (select 1 from storage.buckets where id='sa-private-backups' and not public
      and file_size_limit=33554432 and allowed_mime_types=array['application/json']) then
    raise exception 'Unexpected configuration for sa-private-backups';
  end if;
end $$;
