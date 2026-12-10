-- =============================================================================
-- Café Central · Sesiones de mesa habilitadas por personal
-- =============================================================================
-- Archivo único para pegar en Supabase SQL Editor.
--
-- Flujo:
--   1. Cliente escanea QR permanente de la mesa.
--   2. solicitar_mesa() registra una solicitud "esperando".
--   3. Personal autorizado ve la solicitud.
--   4. Personal verifica presencia y ejecuta aceptar_mesa().
--   5. Sesión pasa a "activa".
--   6. Cliente puede crear pedidos solamente mediante crear_pedido_mesa().
--   7. Personal ejecuta cerrar_mesa() o rechazar_mesa() según corresponda.
--
-- Requiere schema existente:
--   public.comercios(id uuid, slug text)
--   public.mesas(id uuid, comercio_id uuid, numero_mesa integer)
--   public.pedidos(comercio_id uuid, mesa_id uuid, items jsonb,
--                  total numeric, estado text, id, ...)
--
-- Si algún tipo no coincide, ajustar los tipos antes de ejecutar.
-- No borra tablas ni policies existentes. Usa nombres nuevos.
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- Personal autorizado en comandera
-- -----------------------------------------------------------------------------

create table if not exists public.personal_comandera (
  user_id uuid not null references auth.users(id) on delete cascade,
  comercio_id uuid not null references public.comercios(id) on delete cascade,
  rol text not null default 'comandera',
  activo boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (user_id, comercio_id)
);

-- -----------------------------------------------------------------------------
-- Solicitudes "Mesa 1 esperando"
-- -----------------------------------------------------------------------------

create table if not exists public.solicitudes_mesa (
  id uuid primary key default gen_random_uuid(),
  comercio_id uuid not null references public.comercios(id) on delete cascade,
  mesa_id uuid not null references public.mesas(id) on delete cascade,
  numero_mesa integer not null,
  estado text not null default 'esperando'
    check (estado in ('esperando', 'aceptada', 'rechazada', 'expirada')),
  requested_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id),
  rejected_reason text,
  created_at timestamptz not null default now()
);

create unique index if not exists solicitudes_mesa_una_esperando
  on public.solicitudes_mesa (mesa_id)
  where estado = 'esperando';

create index if not exists solicitudes_mesa_comercio_estado_idx
  on public.solicitudes_mesa (comercio_id, estado, requested_at);

-- -----------------------------------------------------------------------------
-- Sesiones de mesa
-- -----------------------------------------------------------------------------

create table if not exists public.mesa_sesiones (
  id uuid primary key default gen_random_uuid(),
  comercio_id uuid not null references public.comercios(id) on delete cascade,
  mesa_id uuid not null references public.mesas(id) on delete cascade,
  numero_mesa integer not null,
  solicitud_id uuid references public.solicitudes_mesa(id) on delete set null,
  estado text not null default 'activa'
    check (estado in ('activa', 'cerrada')),
  opened_at timestamptz not null default now(),
  opened_by uuid references auth.users(id),
  presence_confirmed_by uuid references auth.users(id),
  presence_confirmed_at timestamptz,
  expires_at timestamptz,
  closed_at timestamptz,
  closed_by uuid references auth.users(id),
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index if not exists mesa_sesiones_una_activa
  on public.mesa_sesiones (mesa_id)
  where estado = 'activa';

create index if not exists mesa_sesiones_comercio_estado_idx
  on public.mesa_sesiones (comercio_id, estado, opened_at);

-- -----------------------------------------------------------------------------
-- Vinculación + idempotencia en pedidos
-- -----------------------------------------------------------------------------

alter table public.pedidos
  add column if not exists mesa_sesion_id uuid references public.mesa_sesiones(id);

alter table public.pedidos
  add column if not exists client_request_id uuid;

alter table public.pedidos
  add column if not exists es_adicional boolean not null default false;

alter table public.pedidos
  add column if not exists ronda integer not null default 1;

create unique index if not exists pedidos_client_request_id_unique
  on public.pedidos (client_request_id);

create index if not exists pedidos_mesa_sesion_idx
  on public.pedidos (mesa_sesion_id);

-- -----------------------------------------------------------------------------
-- Autorización
-- -----------------------------------------------------------------------------

create or replace function public.is_personal_comandera(p_comercio_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.personal_comandera pc
    where pc.user_id = auth.uid()
      and pc.comercio_id = p_comercio_id
      and pc.activo = true
  );
$$;

revoke all on function public.is_personal_comandera(uuid) from public;
grant execute on function public.is_personal_comandera(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- Solicitar habilitación de mesa
-- -----------------------------------------------------------------------------

create or replace function public.solicitar_mesa(
  p_comercio_slug text,
  p_numero_mesa integer
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_comercio_id uuid;
  v_mesa_id uuid;
  v_request_id uuid;
  v_session_id uuid;
begin
  if p_comercio_slug is null or trim(p_comercio_slug) = '' then
    raise exception 'comercio_slug_required';
  end if;

  if p_numero_mesa is null or p_numero_mesa < 1 then
    raise exception 'numero_mesa_invalido';
  end if;

  select c.id
    into v_comercio_id
  from public.comercios c
  where c.slug = p_comercio_slug;

  if not found then
    return jsonb_build_object(
      'status', 'rejected',
      'reason', 'comercio_no_encontrado'
    );
  end if;

  -- Serializa scans/requests concurrentes de la misma mesa.
  select m.id
    into v_mesa_id
  from public.mesas m
  where m.comercio_id = v_comercio_id
    and m.numero_mesa = p_numero_mesa
  for update;

  if not found then
    return jsonb_build_object(
      'status', 'rejected',
      'reason', 'mesa_no_encontrada'
    );
  end if;

  -- Si una sesión venció, cerrarla para liberar el índice único.
  update public.mesa_sesiones s
  set
    estado = 'cerrada',
    closed_at = coalesce(s.closed_at, now()),
    revoked_at = coalesce(s.revoked_at, now())
  where s.mesa_id = v_mesa_id
    and s.estado = 'activa'
    and s.expires_at is not null
    and s.expires_at <= now();

  select s.id
    into v_session_id
  from public.mesa_sesiones s
  where s.mesa_id = v_mesa_id
    and s.estado = 'activa'
    and s.closed_at is null
    and s.revoked_at is null
    and (s.expires_at is null or s.expires_at > now())
  limit 1;

  if v_session_id is not null then
    return jsonb_build_object(
      'status', 'active',
      'session_id', v_session_id,
      'comercio_id', v_comercio_id,
      'mesa_id', v_mesa_id,
      'numero_mesa', p_numero_mesa
    );
  end if;

  select r.id
    into v_request_id
  from public.solicitudes_mesa r
  where r.mesa_id = v_mesa_id
    and r.estado = 'esperando'
  order by r.requested_at
  limit 1;

  if v_request_id is null then
    insert into public.solicitudes_mesa (
      comercio_id,
      mesa_id,
      numero_mesa
    )
    values (
      v_comercio_id,
      v_mesa_id,
      p_numero_mesa
    )
    returning id into v_request_id;
  end if;

  return jsonb_build_object(
    'status', 'waiting',
    'request_id', v_request_id,
    'comercio_id', v_comercio_id,
    'mesa_id', v_mesa_id,
    'numero_mesa', p_numero_mesa
  );
end;
$$;

revoke all on function public.solicitar_mesa(text, integer) from public;
grant execute on function public.solicitar_mesa(text, integer) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- Consultar estado de mesa
-- -----------------------------------------------------------------------------

create or replace function public.obtener_estado_mesa(
  p_comercio_slug text,
  p_numero_mesa integer
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_comercio_id uuid;
  v_mesa_id uuid;
  v_request_id uuid;
  v_session_id uuid;
begin
  if p_comercio_slug is null
     or p_numero_mesa is null
     or p_numero_mesa < 1 then
    return jsonb_build_object('status', 'inactive');
  end if;

  select c.id
    into v_comercio_id
  from public.comercios c
  where c.slug = p_comercio_slug;

  if not found then
    return jsonb_build_object(
      'status', 'rejected',
      'reason', 'comercio_no_encontrado'
    );
  end if;

  select m.id
    into v_mesa_id
  from public.mesas m
  where m.comercio_id = v_comercio_id
    and m.numero_mesa = p_numero_mesa;

  if not found then
    return jsonb_build_object(
      'status', 'rejected',
      'reason', 'mesa_no_encontrada'
    );
  end if;

  select s.id
    into v_session_id
  from public.mesa_sesiones s
  where s.mesa_id = v_mesa_id
    and s.comercio_id = v_comercio_id
    and s.estado = 'activa'
    and s.closed_at is null
    and s.revoked_at is null
    and (s.expires_at is null or s.expires_at > now())
  limit 1;

  if v_session_id is not null then
    return jsonb_build_object(
      'status', 'active',
      'session_id', v_session_id,
      'mesa_id', v_mesa_id,
      'comercio_id', v_comercio_id,
      'numero_mesa', p_numero_mesa
    );
  end if;

  select r.id
    into v_request_id
  from public.solicitudes_mesa r
  where r.mesa_id = v_mesa_id
    and r.estado = 'esperando'
  order by r.requested_at
  limit 1;

  if v_request_id is not null then
    return jsonb_build_object(
      'status', 'waiting',
      'request_id', v_request_id,
      'mesa_id', v_mesa_id,
      'comercio_id', v_comercio_id,
      'numero_mesa', p_numero_mesa
    );
  end if;

  select r.id
    into v_request_id
  from public.solicitudes_mesa r
  where r.mesa_id = v_mesa_id
    and r.estado = 'rechazada'
  order by r.requested_at desc
  limit 1;

  if v_request_id is not null then
    return jsonb_build_object(
      'status', 'rejected',
      'request_id', v_request_id
    );
  end if;

  return jsonb_build_object('status', 'inactive');
end;
$$;

revoke all on function public.obtener_estado_mesa(text, integer) from public;
grant execute on function public.obtener_estado_mesa(text, integer) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- Personal acepta / desbloquea mesa
-- -----------------------------------------------------------------------------

create or replace function public.aceptar_mesa(p_solicitud_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_req record;
  v_session_id uuid;
  v_staff_user uuid;
begin
  v_staff_user := auth.uid();

  if v_staff_user is null then
    raise exception 'staff_auth_required';
  end if;

  select *
    into v_req
  from public.solicitudes_mesa r
  where r.id = p_solicitud_id
  for update;

  if not found then
    raise exception 'solicitud_no_encontrada';
  end if;

  if not public.is_personal_comandera(v_req.comercio_id) then
    raise exception 'not_authorized';
  end if;

  if v_req.estado <> 'esperando' then
    raise exception 'solicitud_no_esta_esperando';
  end if;

  update public.mesa_sesiones s
  set
    estado = 'cerrada',
    closed_at = coalesce(s.closed_at, now()),
    revoked_at = coalesce(s.revoked_at, now()),
    closed_by = v_staff_user
  where s.mesa_id = v_req.mesa_id
    and s.estado = 'activa'
    and s.expires_at is not null
    and s.expires_at <= now();

  if exists (
    select 1
    from public.mesa_sesiones s
    where s.mesa_id = v_req.mesa_id
      and s.estado = 'activa'
      and s.closed_at is null
      and s.revoked_at is null
      and (s.expires_at is null or s.expires_at > now())
  ) then
    raise exception 'mesa_ya_activa';
  end if;

  insert into public.mesa_sesiones (
    comercio_id,
    mesa_id,
    numero_mesa,
    solicitud_id,
    opened_by,
    presence_confirmed_by,
    presence_confirmed_at,
    expires_at
  )
  values (
    v_req.comercio_id,
    v_req.mesa_id,
    v_req.numero_mesa,
    v_req.id,
    v_staff_user,
    v_staff_user,
    now(),
    now() + interval '12 hours'
  )
  returning id into v_session_id;

  update public.solicitudes_mesa r
  set
    estado = 'aceptada',
    resolved_at = now(),
    resolved_by = v_staff_user
  where r.id = v_req.id;

  return v_session_id;
end;
$$;

revoke all on function public.aceptar_mesa(uuid) from public;
grant execute on function public.aceptar_mesa(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- Personal rechaza mesa
-- -----------------------------------------------------------------------------

create or replace function public.rechazar_mesa(
  p_solicitud_id uuid,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_req record;
  v_staff_user uuid;
begin
  v_staff_user := auth.uid();

  if v_staff_user is null then
    raise exception 'staff_auth_required';
  end if;

  select *
    into v_req
  from public.solicitudes_mesa r
  where r.id = p_solicitud_id
  for update;

  if not found then
    raise exception 'solicitud_no_encontrada';
  end if;

  if not public.is_personal_comandera(v_req.comercio_id) then
    raise exception 'not_authorized';
  end if;

  if v_req.estado <> 'esperando' then
    raise exception 'solicitud_no_esta_esperando';
  end if;

  update public.solicitudes_mesa r
  set
    estado = 'rechazada',
    resolved_at = now(),
    resolved_by = v_staff_user,
    rejected_reason = left(p_reason, 500)
  where r.id = v_req.id;
end;
$$;

revoke all on function public.rechazar_mesa(uuid, text) from public;
grant execute on function public.rechazar_mesa(uuid, text) to authenticated;

-- -----------------------------------------------------------------------------
-- Cerrar mesa
-- -----------------------------------------------------------------------------

create or replace function public.cerrar_mesa(p_mesa_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_comercio_id uuid;
  v_staff_user uuid;
begin
  v_staff_user := auth.uid();

  if v_staff_user is null then
    raise exception 'staff_auth_required';
  end if;

  select m.comercio_id
    into v_comercio_id
  from public.mesas m
  where m.id = p_mesa_id
  for update;

  if not found then
    raise exception 'mesa_no_encontrada';
  end if;

  if not public.is_personal_comandera(v_comercio_id) then
    raise exception 'not_authorized';
  end if;

  update public.mesa_sesiones s
  set
    estado = 'cerrada',
    closed_at = coalesce(s.closed_at, now()),
    closed_by = v_staff_user,
    revoked_at = coalesce(s.revoked_at, now())
  where s.mesa_id = p_mesa_id
    and s.estado = 'activa';

  update public.solicitudes_mesa r
  set
    estado = 'expirada',
    resolved_at = now(),
    resolved_by = v_staff_user
  where r.mesa_id = p_mesa_id
    and r.estado = 'esperando';
end;
$$;

revoke all on function public.cerrar_mesa(uuid) from public;
grant execute on function public.cerrar_mesa(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- Crear pedido: servidor revalida presencia de mesa + sesión
-- -----------------------------------------------------------------------------
-- NOTA:
-- Esta función protege la condición de PRESENCIA/SESIÓN.
-- Todavía no recalcula precios ni valida modificadores si el schema lo permite.
-- El frontend debe llamar esta función, no insertar en pedidos.

drop function if exists public.crear_pedido_mesa(uuid, jsonb, numeric, uuid);
drop function if exists public.crear_pedido_mesa(uuid, jsonb, numeric, uuid, text);

create or replace function public.crear_pedido_mesa(
  p_session_id uuid,
  p_items jsonb,
  p_total numeric,
  p_client_request_id uuid,
  p_notas text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sesion record;
  v_result jsonb;
  v_inserted boolean := false;
  v_pedidos_previos integer := 0;
  v_ronda integer := 1;
  v_es_adicional boolean := false;
begin
  if p_session_id is null then
    raise exception 'session_required';
  end if;

  if p_client_request_id is null then
    raise exception 'client_request_id_required';
  end if;

  if p_items is null
     or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 then
    raise exception 'items_required';
  end if;

  if jsonb_array_length(p_items) > 50 then
    raise exception 'too_many_items';
  end if;

  if p_total is null or p_total < 0 then
    raise exception 'invalid_total';
  end if;

  -- Retry idempotente.
  select jsonb_build_object(
      'id', p.id,
      'es_adicional', p.es_adicional,
      'ronda', p.ronda
    )
    into v_result
  from public.pedidos p
  where p.client_request_id = p_client_request_id;

  if found then
    return v_result || jsonb_build_object('already_existed', true);
  end if;

  -- Condición de presencia revalidada DENTRO de la transacción.
  select s.*
    into v_sesion
  from public.mesa_sesiones s
  where s.id = p_session_id
  for update;

  if not found then
    raise exception 'session_not_found';
  end if;

  if v_sesion.estado <> 'activa'
     or v_sesion.closed_at is not null
     or v_sesion.revoked_at is not null then
    raise exception 'session_not_active';
  end if;

  if v_sesion.expires_at is not null and v_sesion.expires_at <= now() then
    raise exception 'session_expired';
  end if;

  if v_sesion.presence_confirmed_at is null
     or v_sesion.presence_confirmed_by is null then
    raise exception 'presence_not_confirmed';
  end if;

  select count(*)
    into v_pedidos_previos
  from public.pedidos p
  where p.mesa_sesion_id = v_sesion.id;

  v_es_adicional := v_pedidos_previos > 0;
  v_ronda := v_pedidos_previos + 1;

  insert into public.pedidos (
    comercio_id,
    mesa_id,
    items,
    total,
    estado,
    mesa_sesion_id,
    client_request_id,
    notas,
    es_adicional,
    ronda
  )
  values (
    v_sesion.comercio_id,
    v_sesion.mesa_id,
    p_items,
    p_total,
    'pendiente',
    v_sesion.id,
    p_client_request_id,
    p_notas,
    v_es_adicional,
    v_ronda
  )
  on conflict (client_request_id) do nothing
  returning jsonb_build_object(
      'id', pedidos.id,
      'es_adicional', pedidos.es_adicional,
      'ronda', pedidos.ronda
    ) into v_result;

  if v_result is not null then
    v_inserted := true;
  else
    select jsonb_build_object(
        'id', p.id,
        'es_adicional', p.es_adicional,
        'ronda', p.ronda
      )
      into v_result
    from public.pedidos p
    where p.client_request_id = p_client_request_id;
  end if;

  return coalesce(
      v_result,
      jsonb_build_object('id', null, 'es_adicional', false, 'ronda', 1)
    )
    || jsonb_build_object('already_existed', not v_inserted);
end;
$$;

revoke all on function public.crear_pedido_mesa(uuid, jsonb, numeric, uuid, text) from public;
grant execute on function public.crear_pedido_mesa(uuid, jsonb, numeric, uuid, text) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- RLS + bloqueo de inserts directos en pedidos
-- -----------------------------------------------------------------------------

alter table public.solicitudes_mesa enable row level security;
alter table public.mesa_sesiones enable row level security;
alter table public.personal_comandera enable row level security;
alter table public.pedidos enable row level security;

revoke insert on table public.pedidos from public;
revoke insert on table public.pedidos from anon;
revoke insert on table public.pedidos from authenticated;

revoke all on table public.solicitudes_mesa from anon, authenticated;
revoke all on table public.mesa_sesiones from anon, authenticated;
revoke all on table public.personal_comandera from anon, authenticated;
grant select on table public.solicitudes_mesa to authenticated;
grant select on table public.mesa_sesiones to authenticated;
grant select on table public.personal_comandera to authenticated;

drop policy if exists "block_direct_client_insert_pedidos" on public.pedidos;
create policy "block_direct_client_insert_pedidos"
on public.pedidos
as restrictive
for insert
to anon, authenticated
with check (false);

-- Personal lee solicitudes de su comercio.
drop policy if exists "personal_lee_solicitudes_mesa" on public.solicitudes_mesa;
create policy "personal_lee_solicitudes_mesa"
on public.solicitudes_mesa
for select
to authenticated
using (public.is_personal_comandera(comercio_id));

-- Personal lee sesiones de su comercio.
drop policy if exists "personal_lee_mesa_sesiones" on public.mesa_sesiones;
create policy "personal_lee_mesa_sesiones"
on public.mesa_sesiones
for select
to authenticated
using (public.is_personal_comandera(comercio_id));

-- Personal ve su propia autorización.
drop policy if exists "personal_ve_su_autorizacion" on public.personal_comandera;
create policy "personal_ve_su_autorizacion"
on public.personal_comandera
for select
to authenticated
using (user_id = auth.uid());

-- Nada de modificaciones directas:
--   solicitudes_mesa: usar solicitar_mesa / aceptar_mesa / rechazar_mesa
--   mesa_sesiones:    usar aceptar_mesa / cerrar_mesa
--   pedidos inserts:  usar crear_pedido_mesa

-- -----------------------------------------------------------------------------
-- Realtime opcional (si Supabase Realtime ya tiene publication supabase_realtime)
-- -----------------------------------------------------------------------------
-- Agregar manualmente en Supabase si se quiere realtime:
--   Database > Replication > supabase_realtime
--   tablas: solicitudes_mesa, mesa_sesiones, pedidos
--
-- Verificar policies, schema, tipos de ID, columnas NOT NULL sin default,
-- policies permisivas que habilitan inserts públicos y funciones que insertan
-- en pedidos antes de reemplazar el frontend.

-- -----------------------------------------------------------------------------
-- Sincronización automática: usuarios nuevos → personal_comandera
-- -----------------------------------------------------------------------------
-- `aceptar_mesa`, `rechazar_mesa`, `cerrar_mesa` validan `personal_comandera`,
-- no `usuarios.rol`. Sin este trigger, una cuenta puede existir en `usuarios`
-- pero no puede operar mesas.

create or replace function public.sync_personal_comandera_from_usuarios()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    delete from public.personal_comandera pc
    where pc.user_id = old.auth_uid
      and pc.comercio_id = old.comercio_id;
    return old;
  end if;

  if new.auth_uid is not null and new.comercio_id is not null then
    insert into public.personal_comandera (
      user_id,
      comercio_id,
      rol,
      activo
    )
    values (
      new.auth_uid,
      new.comercio_id,
      coalesce(new.rol, 'comandera'),
      coalesce(new.activo, true)
    )
    on conflict (user_id, comercio_id)
    do update set
      rol = excluded.rol,
      activo = excluded.activo;
  end if;

  return new;
end;
$$;

drop trigger if exists usuarios_sync_personal_comandera on public.usuarios;
drop trigger if exists usuarios_delete_personal_comandera on public.usuarios;

create trigger usuarios_sync_personal_comandera
after insert or update of auth_uid, comercio_id, rol, activo
on public.usuarios
for each row
execute function public.sync_personal_comandera_from_usuarios();

create trigger usuarios_delete_personal_comandera
after delete on public.usuarios
for each row
execute function public.sync_personal_comandera_from_usuarios();

-- Backfill cuentas que ya existían antes de crear el trigger.
insert into public.personal_comandera (
  user_id,
  comercio_id,
  rol,
  activo
)
select
  u.auth_uid,
  u.comercio_id,
  coalesce(u.rol, 'comandera'),
  coalesce(u.activo, true)
from public.usuarios u
where u.auth_uid is not null
  and u.comercio_id is not null
on conflict (user_id, comercio_id)
do update set
  rol = excluded.rol,
  activo = excluded.activo;

-- Insertar personal autorizado, con service_role/SQL admin, NO desde el cliente.
-- Reemplazar email y slug; NO usar strings "UUID_..." como UUID.
--
-- insert into public.personal_comandera (user_id, comercio_id, rol, activo)
-- select
--   u.id,
--   c.id,
--   'comandera',
--   true
-- from auth.users u
-- join public.comercios c on c.slug = 'cafe'
-- where u.email = 'admin@ejemplo.com'
-- on conflict (user_id, comercio_id) do update
-- set activo = true;
