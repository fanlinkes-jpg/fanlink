-- Dashboard: cifras de las pantallas de Estadísticas de OnlyFans (Resumen > Ganancias, Estado de cuenta,
-- Reach > Visitantes de perfil, enlaces de seguimiento, saldos, ranking) tal cual las da OnlyFans para un
-- periodo, y preferencias por usuario (informe por creadora). Solo añade tablas: no toca datos existentes.
create table if not exists of_stat_value (
  creator_id text not null,
  stat_key text not null,
  -- Periodo que pidió la pantalla (días en la zona de la cuenta). Para cifras sin periodo (saldos, ranking) ambos son el día de lectura.
  start_day date not null,
  end_day date not null,
  value_num numeric,
  payload jsonb,
  captured_at timestamptz not null default now(),
  origin text not null default 'onlyfans',
  primary key (creator_id, stat_key, start_day, end_day),
  constraint of_stat_value_origin_chk check (origin = 'onlyfans')
);
create index if not exists of_stat_value_creator_idx on of_stat_value (creator_id, captured_at);

create table if not exists user_preference (
  user_id text not null,
  pref_key text not null,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, pref_key)
);
