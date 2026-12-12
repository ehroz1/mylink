-- Схема базы we-link (Supabase). Уже применена к проекту; файл — для истории и восстановления.
-- Первого владельца создают вручную: строка в public.staff + пользователь в auth.users (см. README).

create table public.staff (
  email text primary key,
  login text not null unique,
  role text not null default 'editor' check (role in ('owner','editor')),
  created_at timestamptz not null default now()
);
alter table public.staff enable row level security;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff s where s.email = (select auth.jwt() ->> 'email'));
$$;
revoke all on function public.is_staff() from public, anon;
grant execute on function public.is_staff() to authenticated;

-- Закрытая регистрация: создать пользователя можно только для почты из staff
create or replace function public.block_foreign_signups() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.staff s where s.email = lower(new.email)) then
    raise exception 'Регистрация закрыта';
  end if;
  return new;
end $$;
create trigger block_foreign_signups before insert on auth.users
  for each row execute function public.block_foreign_signups();

create table public.links (
  id uuid primary key default gen_random_uuid(),
  url text not null unique,
  title text not null,
  image_path text,
  focus_x real not null default 50 check (focus_x between 0 and 100),
  focus_y real not null default 35 check (focus_y between 0 and 100),
  position double precision not null default 0,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index links_position_idx on public.links (position);
alter table public.links enable row level security;
create policy "links: read all" on public.links for select to anon, authenticated using (true);
create policy "links: staff insert" on public.links for insert to authenticated with check ((select public.is_staff()));
create policy "links: staff update" on public.links for update to authenticated using ((select public.is_staff())) with check ((select public.is_staff()));
create policy "links: staff delete" on public.links for delete to authenticated using ((select public.is_staff()));

create table public.settings (
  id int primary key default 1 check (id = 1),
  title text not null default 'Что нового|почитать на сайте',
  site text not null default 'weproject.media',
  site_url text not null default 'https://weproject.media',
  updated_at timestamptz not null default now()
);
alter table public.settings enable row level security;
insert into public.settings (id) values (1);
create policy "settings: read all" on public.settings for select to anon, authenticated using (true);
create policy "settings: staff update" on public.settings for update to authenticated using ((select public.is_staff())) with check ((select public.is_staff()));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('covers', 'covers', true, 3145728, array['image/webp','image/jpeg','image/png']);
create policy "covers: staff insert" on storage.objects for insert to authenticated with check (bucket_id = 'covers' and (select public.is_staff()));
create policy "covers: staff update" on storage.objects for update to authenticated using (bucket_id = 'covers' and (select public.is_staff()));
create policy "covers: staff delete" on storage.objects for delete to authenticated using (bucket_id = 'covers' and (select public.is_staff()));

grant usage on schema public to anon, authenticated, service_role;
grant all on public.staff, public.links, public.settings to service_role;
grant select on public.links, public.settings to anon, authenticated;
grant insert, update, delete on public.links to authenticated;
grant update on public.settings to authenticated;

-- Усиление защиты
create or replace function public.block_foreign_email_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.email is distinct from old.email
     and not exists (select 1 from public.staff s where s.email = lower(new.email)) then
    raise exception 'Смена почты запрещена';
  end if;
  return new;
end $$;
create trigger block_foreign_email_change before update of email on auth.users
  for each row execute function public.block_foreign_email_change();

alter table public.links add constraint links_url_http check (url ~* '^https?://');
alter table public.settings add constraint settings_site_url_http check (site_url ~* '^https?://');
alter table public.links add constraint links_title_len check (char_length(title) between 1 and 500);

-- ===== Ограничение попыток входа (функция login) =====
alter table public.staff add column if not exists pw_hash text;

create table if not exists public.login_attempts (
  id bigint generated always as identity primary key,
  ip text not null,
  login text not null,
  at timestamptz not null default now()
);
create index if not exists login_attempts_at_idx on public.login_attempts (at);
create index if not exists login_attempts_login_idx on public.login_attempts (login, at);
create index if not exists login_attempts_ip_idx on public.login_attempts (ip, at);
alter table public.login_attempts enable row level security; -- без политик: доступ только у service_role
grant all on public.login_attempts to service_role;

create or replace function public.set_staff_password(p_login text, p_password text) returns void
language sql security definer set search_path = '' as $$
  update public.staff set pw_hash = extensions.crypt(p_password, extensions.gen_salt('bf', 10)) where login = lower(p_login);
$$;
create or replace function public.verify_staff_password(p_login text, p_password text) returns boolean
language sql security definer set search_path = '' as $$
  select coalesce((select s.pw_hash is not null and s.pw_hash = extensions.crypt(p_password, s.pw_hash)
                   from public.staff s where s.login = lower(p_login)), false);
$$;
revoke all on function public.set_staff_password(text,text), public.verify_staff_password(text,text) from public, anon, authenticated;
grant execute on function public.set_staff_password(text,text), public.verify_staff_password(text,text) to service_role;
