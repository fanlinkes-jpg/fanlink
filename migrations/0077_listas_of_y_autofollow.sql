-- Listas reales de OnlyFans por creadora (Following, Renew On/Off...) y desglose de gasto por fan.
-- Solo columnas y tablas nuevas; no se toca nada de lo anterior.
-- of_list_member: quién está en cada lista de OnlyFans en la última lectura completa (list_key: following, rebill_on, rebill_off, fans).
-- of_list_sync: cuántos fans trae cada lista, si la lectura llegó hasta el final y cuándo.
-- fan_autofollow: interruptor por creadora para «seguir» a los fans nuevos. Apagado por defecto. Hoy ningún código lo ejecuta.
alter table of_fan_read add column if not exists tips_cents integer;
alter table of_fan_read add column if not exists messages_cents integer;
alter table of_fan_read add column if not exists subscribes_cents integer;
alter table of_fan_read add column if not exists posts_cents integer;

create table if not exists of_list_member (
  creator_id text not null,
  list_key text not null,
  fan_key text not null,
  synced_at timestamptz not null default now(),
  primary key (creator_id, list_key, fan_key)
);

create table if not exists of_list_sync (
  creator_id text not null,
  list_key text not null,
  fans_count integer not null default 0,
  complete boolean not null default false,
  pages integer not null default 0,
  reason text,
  synced_at timestamptz not null default now(),
  primary key (creator_id, list_key)
);

create table if not exists fan_autofollow (
  creator_id text primary key,
  enabled boolean not null default false,
  updated_by text,
  updated_at timestamptz not null default now()
);
