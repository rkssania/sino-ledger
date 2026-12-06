-- Журнал изменений: кто, когда и что изменил. Выполнить один раз в Supabase → SQL Editor.
create table if not exists public.audit_log (
  hid   bigserial primary key,
  at    timestamptz not null default now(),
  op    text not null,          -- INSERT / UPDATE / DELETE
  coll  text not null,          -- раздел: reqs, conts, ledger, codes, rates, meta
  id    text not null,
  label text,                   -- понятное имя записи (№ заявки, контейнер...)
  uid   uuid,
  email text,
  old   jsonb,                  -- что было (для UPDATE только изменённые поля)
  new   jsonb                   -- что стало
);
create index if not exists audit_log_at on public.audit_log (at desc);
alter table public.audit_log enable row level security;
drop policy if exists "audit read" on public.audit_log;
create policy "audit read" on public.audit_log for select to authenticated using (true);
revoke insert, update, delete, truncate on public.audit_log from anon, authenticated;
revoke all on public.audit_log from anon;

create or replace function public.audit_docs() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  c text := coalesce(new.coll, old.coll);
  d jsonb := coalesce(new.data, old.data);
  lbl text; k text; po jsonb := '{}'; pn jsonb := '{}';
  em text := coalesce(auth.jwt() ->> 'email', '');
begin
  if c in ('profiles', 'assets') then return coalesce(new, old); end if;
  lbl := case c when 'reqs' then d ->> 'id' when 'ledger' then d ->> 'req'
                when 'conts' then d ->> 'c' when 'codes' then d ->> 'c'
                when 'rates' then d ->> 'from' else null end;
  if tg_op = 'UPDATE' then
    for k in select jsonb_object_keys(old.data) union select jsonb_object_keys(new.data) loop
      if old.data -> k is distinct from new.data -> k then
        po := po || jsonb_build_object(k, old.data -> k);
        pn := pn || jsonb_build_object(k, new.data -> k);
      end if;
    end loop;
    if po = '{}'::jsonb and pn = '{}'::jsonb then return new; end if;
    insert into public.audit_log(op, coll, id, label, uid, email, old, new) values ('UPDATE', c, new.id, lbl, auth.uid(), em, po, pn);
    return new;
  elsif tg_op = 'INSERT' then
    insert into public.audit_log(op, coll, id, label, uid, email, new) values ('INSERT', c, new.id, lbl, auth.uid(), em, new.data);
    return new;
  else
    insert into public.audit_log(op, coll, id, label, uid, email, old) values ('DELETE', c, old.id, lbl, auth.uid(), em, old.data);
    return old;
  end if;
end $$;

drop trigger if exists audit_docs_trg on public.docs;
create trigger audit_docs_trg after insert or update or delete on public.docs
for each row execute function public.audit_docs();
