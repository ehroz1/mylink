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
-- ===== Проекты, активный проект, статистика =====
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  position double precision not null default 0,
  created_at timestamptz not null default now()
);
alter table public.projects enable row level security;
create policy "projects: staff read" on public.projects for select to authenticated using ((select public.is_staff()));
create policy "projects: staff insert" on public.projects for insert to authenticated with check ((select public.is_staff()));
create policy "projects: staff update" on public.projects for update to authenticated using ((select public.is_staff())) with check ((select public.is_staff()));
create policy "projects: staff delete" on public.projects for delete to authenticated using ((select public.is_staff()));
grant all on public.projects to service_role;

insert into public.projects (name, position) select 'Основной', 1 where not exists (select 1 from public.projects);

alter table public.links add column if not exists project_id uuid references public.projects(id) on delete cascade;
update public.links set project_id = (select id from public.projects order by position limit 1) where project_id is null;
alter table public.links alter column project_id set not null;
alter table public.links drop constraint if exists links_url_key;
alter table public.links add constraint links_project_url_key unique (project_id, url);
create index if not exists links_project_idx on public.links (project_id, position);

alter table public.settings add column if not exists active_project uuid references public.projects(id) on delete set null;
alter table public.settings add column if not exists new_tab boolean not null default true;
update public.settings set active_project = (select id from public.projects order by position limit 1) where id = 1 and active_project is null;

create table if not exists public.events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  type text not null check (type in ('view','click')),
  project_id uuid not null references public.projects(id) on delete cascade,
  link_id uuid references public.links(id) on delete cascade,
  vid text check (char_length(vid) <= 40)
);
create index if not exists events_project_at_idx on public.events (project_id, at);
create index if not exists events_link_idx on public.events (link_id);
alter table public.events enable row level security;
create policy "events: staff read" on public.events for select to authenticated using ((select public.is_staff()));
grant all on public.events to service_role;

-- публичные данные страницы: только активный проект
create or replace function public.page_data() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'settings', (select jsonb_build_object('title', s.title, 'site', s.site, 'site_url', s.site_url, 'new_tab', s.new_tab) from public.settings s where s.id = 1),
    'links', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'url', l.url, 'title', l.title, 'image_path', l.image_path, 'focus_x', l.focus_x, 'focus_y', l.focus_y) order by l.position)
                       from public.links l where l.project_id = (select active_project from public.settings where id = 1)), '[]'::jsonb));
$$;
revoke all on function public.page_data() from public;
grant execute on function public.page_data() to anon, authenticated;

-- учёт просмотров и кликов (анонимно)
create or replace function public.track(p_type text, p_link uuid default null, p_vid text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare pid uuid; act uuid;
begin
  select active_project into act from public.settings where id = 1;
  if act is null then return; end if;
  if p_type = 'view' then
    insert into public.events (type, project_id, vid) values ('view', act, left(p_vid, 40));
  elsif p_type = 'click' and p_link is not null then
    select project_id into pid from public.links where id = p_link;
    if pid = act then insert into public.events (type, project_id, link_id, vid) values ('click', act, p_link, left(p_vid, 40)); end if;
  end if;
end $$;
revoke all on function public.track(text, uuid, text) from public;
grant execute on function public.track(text, uuid, text) to anon, authenticated;

-- статистика для админки (только сотрудники)
create or replace function public.stats(p_project uuid, p_days int default 30) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare since timestamptz := now() - make_interval(days => greatest(1, least(p_days, 365)));
        tz text := 'Asia/Almaty'; res jsonb;
begin
  if not public.is_staff() then raise exception 'forbidden'; end if;
  select jsonb_build_object(
    'totals', (select jsonb_build_object(
        'views', count(*) filter (where type='view'),
        'visitors', count(distinct vid) filter (where type='view'),
        'clicks', count(*) filter (where type='click'))
      from public.events e where e.at >= since and (p_project is null or e.project_id = p_project)),
    'daily', coalesce((select jsonb_agg(x order by x->>'d') from (
        select jsonb_build_object('d', to_char(e.at at time zone tz, 'YYYY-MM-DD'),
          'views', count(*) filter (where type='view'), 'clicks', count(*) filter (where type='click')) x
        from public.events e where e.at >= since and (p_project is null or e.project_id = p_project)
        group by to_char(e.at at time zone tz, 'YYYY-MM-DD')) t), '[]'::jsonb),
    'links', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title, 'project_id', l.project_id,
          'clicks', (select count(*) from public.events e where e.link_id = l.id and e.at >= since)) order by
          (select count(*) from public.events e where e.link_id = l.id and e.at >= since) desc, l.position)
        from public.links l where p_project is null or l.project_id = p_project), '[]'::jsonb),
    'projects', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name,
          'views', (select count(*) from public.events e where e.project_id = p.id and e.type='view' and e.at >= since),
          'clicks', (select count(*) from public.events e where e.project_id = p.id and e.type='click' and e.at >= since)) order by p.position)
        from public.projects p), '[]'::jsonb)
  ) into res;
  return res;
end $$;
revoke all on function public.stats(uuid, int) from public, anon;
grant execute on function public.stats(uuid, int) to authenticated;

grant select, insert, update, delete on public.projects to authenticated;
grant select on public.events to authenticated;

-- ===== CTA-блоки =====
alter table public.links add column if not exists kind text not null default 'link' check (kind in ('link','cta'));
alter table public.links add column if not exists cta_style text not null default 'blue' check (cta_style in ('blue','dark','minimal'));
alter table public.links add column if not exists cta_text text check (char_length(cta_text) <= 300);
alter table public.links add column if not exists cta_button text check (char_length(cta_button) <= 40);
alter table public.links drop constraint if exists links_project_url_key;
create unique index if not exists links_project_url_uq on public.links (project_id, url) where kind = 'link';
-- page_data() и stats() дополнены полями kind/cta_* (актуальные версии — в базе)

-- стили CTA ограничены: blue, dark, minimal
alter table public.links drop constraint if exists links_cta_style_check;
alter table public.links add constraint links_cta_style_check check (cta_style in ('blue','dark','minimal'));

-- ===== CTA: два оформления (text, image) и любые цвета =====
alter table public.links drop constraint if exists links_cta_style_check;
update public.links set cta_style = 'text';
alter table public.links alter column cta_style set default 'text';
alter table public.links add constraint links_cta_style_check check (cta_style in ('text','image'));
alter table public.links add column if not exists cta_bg text check (cta_bg ~ '^#[0-9a-fA-F]{6}$');
alter table public.links add column if not exists cta_fg text check (cta_fg ~ '^#[0-9a-fA-F]{6}$');
alter table public.links add column if not exists cta_btn text check (cta_btn ~ '^#[0-9a-fA-F]{6}$');
alter table public.links add column if not exists cta_btn_fg text check (cta_btn_fg ~ '^#[0-9a-fA-F]{6}$');
-- page_data() отдаёт и cta_bg/cta_fg/cta_btn/cta_btn_fg (актуальная версия — в базе)

-- ===== Сброс статистики (только владелец) =====
create or replace function public.reset_stats(p_project uuid default null) returns bigint
language plpgsql security definer set search_path = '' as $$
declare n bigint;
begin
  if not exists (select 1 from public.staff s where s.email = lower(auth.jwt() ->> 'email') and s.role = 'owner') then
    raise exception 'forbidden';
  end if;
  delete from public.events where p_project is null or project_id = p_project;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.reset_stats(uuid) from public, anon;
grant execute on function public.reset_stats(uuid) to authenticated;

-- ===== Оформление страницы: цвета и фон-картинка =====
alter table public.settings
  add column if not exists page_bg text check (page_bg ~ '^#[0-9a-fA-F]{6}$'),
  add column if not exists text_color text check (text_color ~ '^#[0-9a-fA-F]{6}$'),
  add column if not exists pill_bg text check (pill_bg ~ '^#[0-9a-fA-F]{6}$'),
  add column if not exists pill_fg text check (pill_fg ~ '^#[0-9a-fA-F]{6}$'),
  add column if not exists card_bg text check (card_bg ~ '^#[0-9a-fA-F]{6}$'),
  add column if not exists bg_image text;
update storage.buckets set allowed_mime_types = array['image/webp','image/jpeg','image/png','image/svg+xml'] where id = 'covers';
-- page_data() отдаёт эти поля в settings (актуальная версия — в базе)
