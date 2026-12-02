-- 短线连板 · 登录与受保护数据层
-- 在 Supabase Dashboard → SQL Editor 中完整执行。

create extension if not exists pgcrypto;

create table if not exists public.dashboard_admins (
  email text primary key,
  created_at timestamptz not null default now(),
  constraint dashboard_admin_email_normalized check (email = lower(trim(email)))
);

create table if not exists public.dashboard_allowed_users (
  email text primary key,
  note text,
  created_at timestamptz not null default now(),
  constraint dashboard_allowed_email_normalized check (email = lower(trim(email)))
);

create table if not exists public.dashboard_snapshots (
  id text primary key,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.dashboard_admins enable row level security;
alter table public.dashboard_allowed_users enable row level security;
alter table public.dashboard_snapshots enable row level security;

revoke all on table public.dashboard_admins from anon, authenticated;
revoke all on table public.dashboard_allowed_users from anon, authenticated;
revoke all on table public.dashboard_snapshots from anon, authenticated;

create or replace function public.dashboard_is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1
    from public.dashboard_admins
    where email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

create or replace function public.dashboard_has_access()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select
    public.dashboard_is_admin()
    or exists (
      select 1
      from public.dashboard_allowed_users
      where email = lower(coalesce(auth.jwt() ->> 'email', ''))
    );
$$;

create or replace function public.dashboard_access()
returns jsonb
language sql
stable
security definer
set search_path = public, auth
as $$
  select jsonb_build_object(
    'authenticated', auth.uid() is not null,
    'email', lower(coalesce(auth.jwt() ->> 'email', '')),
    'is_admin', public.dashboard_is_admin(),
    'is_allowed', public.dashboard_has_access()
  );
$$;

create or replace function public.dashboard_list_members()
returns table (email text, note text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = public, auth
as $$
begin
  if not public.dashboard_is_admin() then
    raise exception '管理员权限不足';
  end if;

  return query
  select a.email, a.note, a.created_at
  from public.dashboard_allowed_users a
  order by a.created_at desc;
end;
$$;

create or replace function public.dashboard_add_member(
  p_email text,
  p_note text default null
)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  normalized_email text := lower(trim(p_email));
begin
  if not public.dashboard_is_admin() then
    raise exception '管理员权限不足';
  end if;
  if normalized_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception '邮箱格式不正确';
  end if;

  insert into public.dashboard_allowed_users(email, note)
  values (normalized_email, nullif(trim(p_note), ''))
  on conflict (email) do update set note = excluded.note;
end;
$$;

create or replace function public.dashboard_remove_member(p_email text)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  normalized_email text := lower(trim(p_email));
begin
  if not public.dashboard_is_admin() then
    raise exception '管理员权限不足';
  end if;
  if exists (
    select 1 from public.dashboard_admins where email = normalized_email
  ) then
    raise exception '不能移除管理员账号';
  end if;

  delete from public.dashboard_allowed_users where email = normalized_email;
end;
$$;

create or replace function public.dashboard_current_snapshot()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, auth
as $$
declare
  result jsonb;
begin
  if not public.dashboard_has_access() then
    raise exception '没有看板访问权限';
  end if;

  select payload into result
  from public.dashboard_snapshots
  where id = 'current';

  return result;
end;
$$;

create or replace function public.dashboard_publish_snapshot(p_payload jsonb)
returns timestamptz
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  saved_at timestamptz := now();
begin
  if not public.dashboard_is_admin() then
    raise exception '管理员权限不足';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception '看板数据格式不正确';
  end if;

  insert into public.dashboard_snapshots(id, payload, updated_at)
  values ('current', p_payload, saved_at)
  on conflict (id) do update
    set payload = excluded.payload,
        updated_at = excluded.updated_at;

  return saved_at;
end;
$$;

revoke all on function public.dashboard_is_admin() from public;
revoke all on function public.dashboard_has_access() from public;
revoke all on function public.dashboard_access() from public;
revoke all on function public.dashboard_list_members() from public;
revoke all on function public.dashboard_add_member(text, text) from public;
revoke all on function public.dashboard_remove_member(text) from public;
revoke all on function public.dashboard_current_snapshot() from public;
revoke all on function public.dashboard_publish_snapshot(jsonb) from public;

grant execute on function public.dashboard_is_admin() to authenticated;
grant execute on function public.dashboard_has_access() to authenticated;
grant execute on function public.dashboard_access() to authenticated;
grant execute on function public.dashboard_list_members() to authenticated;
grant execute on function public.dashboard_add_member(text, text) to authenticated;
grant execute on function public.dashboard_remove_member(text) to authenticated;
grant execute on function public.dashboard_current_snapshot() to authenticated;
grant execute on function public.dashboard_publish_snapshot(jsonb) to authenticated;

notify pgrst, 'reload schema';
