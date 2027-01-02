-- Mi Grimorio — Notificaciones push diarias
-- Ejecutar en Supabase (SQL Editor) del proyecto Xingu IAs.
-- La usuaria solo ve/gestiona sus propias suscripciones (RLS).
-- El Worker de envío usa la service_role key (secret) y salta RLS.

create table if not exists public.grimorio_push_subs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  horoscopo boolean not null default true,
  carta boolean not null default true,
  hora_horoscopo text not null default '08:00'
    check (hora_horoscopo ~ '^[0-2][0-9]:[0-5][0-9]$'),
  hora_carta text not null default '08:05'
    check (hora_carta ~ '^[0-2][0-9]:[0-5][0-9]$'),
  tz text not null default 'America/Mexico_City',
  signo text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists grimorio_push_subs_user_idx
  on public.grimorio_push_subs (user_id);

alter table public.grimorio_push_subs enable row level security;

drop policy if exists "push: ver las propias" on public.grimorio_push_subs;
create policy "push: ver las propias"
  on public.grimorio_push_subs for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "push: crear las propias" on public.grimorio_push_subs;
create policy "push: crear las propias"
  on public.grimorio_push_subs for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "push: actualizar las propias" on public.grimorio_push_subs;
create policy "push: actualizar las propias"
  on public.grimorio_push_subs for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "push: borrar las propias" on public.grimorio_push_subs;
create policy "push: borrar las propias"
  on public.grimorio_push_subs for delete to authenticated
  using (auth.uid() = user_id);

grant select, insert, update, delete
  on public.grimorio_push_subs to authenticated;

-- Control de duplicados: un envío por dispositivo, tipo y fecha local.
-- Solo lo toca el Worker con service_role; sin acceso para usuarias.
create table if not exists public.grimorio_push_envios (
  endpoint text not null,
  tipo text not null check (tipo in ('horoscopo', 'carta', 'portal', 'portal-reenvio')),
  fecha_local date not null,
  enviado_at timestamptz not null default now(),
  primary key (endpoint, tipo, fecha_local)
);

alter table public.grimorio_push_envios enable row level security;
-- Sin políticas ni grants para authenticated/anon: solo service_role.

notify pgrst, 'reload schema';


-- Si la tabla ya existía antes del Portal 11:11, ejecutar una vez:
-- alter table public.grimorio_push_envios drop constraint if exists grimorio_push_envios_tipo_check;
-- alter table public.grimorio_push_envios add constraint grimorio_push_envios_tipo_check check (tipo in ('horoscopo', 'carta', 'portal', 'portal-reenvio'));

-- Arreglo 2027-01-01: service_role necesita privilegios explícitos en
-- tablas creadas por SQL (sin esto el Worker recibe 403 al leer subs)
-- y el tipo portal-reenvio debe estar permitido.
grant all on public.grimorio_push_subs to service_role;
grant all on public.grimorio_push_envios to service_role;
alter table public.grimorio_push_envios drop constraint if exists grimorio_push_envios_tipo_check;
alter table public.grimorio_push_envios add constraint grimorio_push_envios_tipo_check
  check (tipo in ('horoscopo', 'carta', 'portal', 'portal-reenvio'));
notify pgrst, 'reload schema';
