-- Ajustes de Promoción de perfil (auto-reactivar, caducidad por defecto, añadir reclamos a una lista).
-- Las plantillas guardan los campos con los que se creó una promo, para reactivarla sin inventar el descuento.
-- profile_promo_list_added evita repetir el POST de añadir a lista cuando el candado de envío está abierto.
create table if not exists profile_promo_settings (
  creator_id text primary key,
  auto_reactivate boolean not null default false,
  offer_expire_days integer not null default 0,
  add_to_list boolean not null default false,
  list_id text,
  updated_at timestamptz not null default now()
);

create table if not exists profile_promo_template (
  creator_id text not null,
  of_promo_id text not null,
  audience text not null,
  discount integer not null,
  subscribe_days integer not null,
  subscribe_counts integer not null,
  finish_days integer not null,
  free_trial_days integer,
  message text not null default '',
  created_at timestamptz not null default now(),
  primary key (creator_id, of_promo_id)
);

create table if not exists profile_promo_list_added (
  creator_id text not null,
  of_promo_id text not null,
  fan_key text not null,
  list_id text not null,
  added_at timestamptz not null default now(),
  primary key (creator_id, of_promo_id, fan_key, list_id)
);
