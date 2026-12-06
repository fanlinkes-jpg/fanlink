-- Listas de fans por creadora: base (creadas solas, no se borran, criterios editables) y propias.
-- Solo tablas nuevas; no se toca nada de lo anterior.
-- criteria: filtro en JSON (gasto, antigüedad, días desde la última compra, estado...). Los importes van en céntimos del bruto que enseña el CRM.
-- fan_list_member: quién está en cada lista en el último cálculo (un fan puede estar en varias).
create table if not exists fan_list (
  id text primary key,
  creator_id text not null,
  kind text not null,
  base_key text,
  name text not null,
  criteria jsonb not null default '{}'::jsonb,
  sort integer not null default 1000,
  fan_count integer,
  no_data_count integer,
  refreshed_at timestamptz,
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fan_list_kind_chk check (kind in ('base', 'custom'))
);

create unique index if not exists fan_list_base_idx on fan_list (creator_id, base_key) where base_key is not null;
create index if not exists fan_list_creator_idx on fan_list (creator_id, sort);

create table if not exists fan_list_member (
  list_id text not null references fan_list (id) on delete cascade,
  fan_key text not null,
  primary key (list_id, fan_key)
);
