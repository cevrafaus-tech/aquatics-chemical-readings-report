-- Aquatics Chemical Readings Report — run once in Supabase > SQL Editor (paste everything, Run).

-- ============ Staff profiles & approval ============
create table public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  email      text,
  full_name  text,
  initials   text,
  role       text not null default 'staff'   check (role in ('staff','admin')),
  status     text not null default 'pending' check (status in ('pending','approved','disabled')),
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, initials)
  values (new.id, new.email, new.raw_user_meta_data->>'full_name', upper(new.raw_user_meta_data->>'initials'));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_approved() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and status = 'approved') $$;
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and status = 'approved' and role = 'admin') $$;

-- ============ Facilities, bodies of water, ranges ============
create table public.facilities (
  id   bigint generated always as identity primary key,
  name text not null unique
);
create table public.bodies (
  id          bigint generated always as identity primary key,
  facility_id bigint not null references public.facilities(id),
  name        text not null,
  sort        int  not null default 0,
  unique (facility_id, name)
);
create table public.parameters (
  key     text primary key,
  label   text not null,
  unit    text not null default '',
  kind    text not null check (kind in ('number','level')),
  min_val numeric,
  max_val numeric,
  sort    smallint not null
);

insert into public.facilities (name) values
  ('Shenandoah'),('Dawkins Pool'),('Gibson'),('Jose Marti'),('Curtis'),
  ('Manolo Reyes'),('Elizabeth Virrick'),('Grapeland Water Park'),('Range'),('Williams');

-- Bodies of water known so far (from the paper log). Add the rest in the app: Admin > Facilities.
insert into public.bodies (facility_id, name, sort)
select f.id, b.name, b.sort from public.facilities f
join (values ('Pirates Plunge',1),('Shipwreck',2),('Captains Lagoon',3),('Buccaneer River Ride',4)) as b(name, sort) on true
where f.name = 'Shenandoah';

insert into public.parameters (key,label,unit,kind,min_val,max_val,sort) values
  ('cl' ,'Chlorine test kit'  ,'ppm','number',1.0,10.0,1),
  ('phk','pH test kit'        ,''   ,'number',7.4,7.6 ,2),
  ('phc','pH controller'      ,''   ,'number',7.4,7.6 ,3),
  ('alk','Total alkalinity'   ,'ppm','number',80 ,120 ,4),
  ('ca' ,'Calcium hardness'   ,'ppm','number',200,400 ,5),
  ('orp','ORP'                ,'mV' ,'number',700,850 ,6),
  ('inf','Influent'           ,''   ,'number',null,null,7),
  ('eff','Effluent'           ,''   ,'number',null,null,8),
  ('flow','Flow meter'        ,'GPM','number',null,null,9),
  ('temp','Water temperature' ,'°F' ,'number',null,null,10),
  ('tank','Chlorine tank'     ,''   ,'level' ,null,null,11),
  ('co2','CO₂ tank'           ,''   ,'level' ,null,null,12);

-- ============ Readings ============
create table public.readings (
  id           uuid primary key,
  reading_date date   not null,
  facility_id  bigint not null references public.facilities(id),
  body_id      bigint not null references public.bodies(id),
  shift        text   not null check (shift in ('Morning','Noon','Night')),
  sample_time  text   not null check (sample_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  vals         jsonb  not null default '{}',
  initials     text,
  notes        text,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (reading_date, body_id, shift, sample_time)
);
create index readings_fac_date_idx on public.readings (facility_id, reading_date desc);

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
create trigger readings_touch before update on public.readings
  for each row execute function public.touch_updated_at();

-- Who receives out-of-range alert emails
create table public.alert_recipients (email text primary key);

-- ============ Row Level Security ============
alter table public.profiles         enable row level security;
alter table public.facilities       enable row level security;
alter table public.bodies           enable row level security;
alter table public.parameters       enable row level security;
alter table public.readings         enable row level security;
alter table public.alert_recipients enable row level security;

create policy "own or admin"  on public.profiles for select to authenticated using (id = auth.uid() or public.is_admin());
create policy "admin update"  on public.profiles for update to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "read"  on public.facilities for select to authenticated using (public.is_approved());
create policy "admin" on public.facilities for insert to authenticated with check (public.is_admin());
create policy "admin upd" on public.facilities for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "read"  on public.bodies for select to authenticated using (public.is_approved());
create policy "admin" on public.bodies for insert to authenticated with check (public.is_admin());
create policy "admin upd" on public.bodies for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "read"  on public.parameters for select to authenticated using (public.is_approved());
create policy "admin upd" on public.parameters for update to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "staff read"   on public.readings for select to authenticated using (public.is_approved());
create policy "staff insert" on public.readings for insert to authenticated with check (public.is_approved());
create policy "staff update" on public.readings for update to authenticated using (public.is_approved()) with check (public.is_approved());

create policy "admin all" on public.alert_recipients for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- ============ FIRST ADMIN ============
-- 1) Register in the app with your email. 2) Run this line (change the email if needed):
-- update public.profiles set role = 'admin', status = 'approved' where email = 'cevrafa.us@gmail.com';
