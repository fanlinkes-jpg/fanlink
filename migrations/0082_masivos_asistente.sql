-- Masivos (general y prioritario) y mensajes automáticos: reglas del asistente, prioritario, pausa, quién lo creó,
-- una fila por destinatario para el seguimiento y las plantillas de automáticos. Solo añade columnas y tablas. No envía nada.
alter table of_campaign_draft add column if not exists wizard_json text;
alter table of_campaign_draft add column if not exists priority boolean not null default false;
alter table of_campaign_draft add column if not exists run_state text not null default 'listo';
alter table of_campaign_draft add column if not exists created_by_id text;
alter table of_campaign_draft add column if not exists created_by_name text;
alter table of_campaign_draft drop constraint if exists of_campaign_draft_run_state_chk;
alter table of_campaign_draft add constraint of_campaign_draft_run_state_chk check (run_state in ('listo', 'pausado'));

create table if not exists of_mass_recipient (
  draft_id text not null references of_campaign_draft(id) on delete cascade,
  creator_id text not null,
  fan_key text not null,
  price_cents integer,
  state text not null default 'pendiente',
  attempt integer not null default 0,
  sent_at timestamptz,
  last_error text,
  primary key (draft_id, fan_key),
  constraint of_mass_recipient_state_chk check (state in ('pendiente', 'enviado', 'fallido', 'omitido'))
);

create index if not exists of_mass_recipient_sent_idx on of_mass_recipient (creator_id, fan_key, sent_at) where state = 'enviado';

-- Mensajes automáticos (plantillas guardables). Fase 1: solo se guardan. No hay motor que los dispare.
create table if not exists of_auto_message (
  id text primary key,
  creator_id text not null,
  trigger text not null,
  name text not null,
  frequency text not null default 'una',
  starts_at timestamptz,
  ends_at timestamptz,
  config_json text not null,
  created_by_id text,
  created_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint of_auto_message_trigger_chk check (trigger in ('online', 'bienvenida', 'compra_ppv', 'caduca_pronto', 'caducado', 'resuscripcion', 'cumpleanos')),
  constraint of_auto_message_frequency_chk check (frequency in ('una', 'siempre'))
);

create index if not exists of_auto_message_creator_idx on of_auto_message (creator_id, trigger);

-- Un automático que recibió un fan. La escribirá el motor de automáticos (todavía no existe).
-- La lee el masivo para no pisar a quien acaba de recibir un automático.
create table if not exists of_auto_send (
  auto_id text not null,
  creator_id text not null,
  fan_key text not null,
  sent_at timestamptz not null default now(),
  primary key (auto_id, fan_key, sent_at)
);

create index if not exists of_auto_send_recent_idx on of_auto_send (creator_id, fan_key, sent_at);
