-- Aviso de whale en línea. Solo tablas nuevas, nada de lo anterior se toca.
-- of_online_read: cuándo se leyó por última vez «En línea» de cada creadora (la primera lectura es solo línea base).
-- of_online_seen: último momento en que se vio a cada fan en línea y último aviso que se le dio.
-- of_whale_alert: avisos pendientes de mostrar en la campana.
create table if not exists of_online_read (
  creator_id text primary key,
  read_at timestamptz not null
);

create table if not exists of_online_seen (
  creator_id text not null,
  fan_key text not null,
  last_seen_at timestamptz not null,
  last_alert_at timestamptz,
  primary key (creator_id, fan_key)
);

create table if not exists of_whale_alert (
  id bigserial primary key,
  creator_id text not null,
  fan_key text not null,
  fan_name text,
  spent_cents integer not null,
  created_at timestamptz not null default now()
);

create index if not exists of_whale_alert_created_idx on of_whale_alert (created_at);
