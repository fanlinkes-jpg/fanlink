-- Funciones inteligentes: masivo por grupos de fans con PPV por segmento, modo general u online,
-- y plantillas de copy por servicio editables por la agencia. Solo añade columnas y una tabla.
alter table of_campaign_draft drop constraint if exists of_campaign_draft_segment_chk;
alter table of_campaign_draft add constraint of_campaign_draft_segment_chk check (
  segment in ('active', 'expired', 'spent', 'quiet', 'whale', 'risk', 'asleep', 'new', 'grupos')
);
alter table of_campaign_draft add column if not exists audience_mode text not null default 'general';
alter table of_campaign_draft add column if not exists groups text not null default '';
alter table of_campaign_draft add column if not exists recover_days integer;
alter table of_campaign_draft add column if not exists only_active boolean not null default false;
alter table of_campaign_draft add column if not exists prices_json text;
alter table of_campaign_draft add column if not exists template_id text;
alter table of_campaign_draft add column if not exists service text;
alter table of_campaign_draft add constraint of_campaign_draft_mode_chk check (audience_mode in ('general', 'online'));

create table if not exists mass_copy_template (
  id text primary key,
  service text not null,
  title text not null,
  body text not null,
  sort integer not null default 0,
  updated_by text,
  updated_at timestamptz not null default now(),
  constraint mass_copy_template_service_chk check (service in ('sexting', 'videollamada', 'personalizado', 'bundle'))
);

insert into mass_copy_template (id, service, title, body, sort) values
  ('base-sexting-1', 'sexting', 'Sexting · te escribo yo', 'Hola {nombre} 😈 hoy tengo ganas de jugar contigo un rato. ¿Te apetece que hablemos de lo que no se dice en público?', 10),
  ('base-sexting-2', 'sexting', 'Sexting · solo esta noche', '{nombre}, estoy solita y pensando en ti 🔥 Escríbeme y te cuento qué llevo puesto.', 11),
  ('base-videollamada-1', 'videollamada', 'Videollamada · huecos de hoy', 'Hola {nombre} 💕 tengo huecos para videollamada privada hoy. Dime a qué hora te viene bien y la reservamos.', 20),
  ('base-videollamada-2', 'videollamada', 'Videollamada · cara a cara', '{nombre}, ¿te apetece que nos veamos las caras? Abro agenda de videollamadas esta semana, escríbeme y te reservo uno.', 21),
  ('base-personalizado-1', 'personalizado', 'Personalizado · a tu gusto', 'Hola {nombre} ✨ hago vídeos y fotos personalizados solo para ti. Cuéntame qué te gustaría ver y te paso el precio.', 30),
  ('base-personalizado-2', 'personalizado', 'Personalizado · con tu nombre', '{nombre}, ¿qué tal un vídeo en el que digo tu nombre y hago lo que tú me pidas? Dime la idea y lo preparo.', 31),
  ('base-bundle-1', 'bundle', 'Bundle · pack completo', 'Hola {nombre} 🎁 he juntado mis mejores sets en un pack con descuento. Solo por hoy, ¿lo quieres?', 40),
  ('base-bundle-2', 'bundle', 'Bundle · llévate más por menos', '{nombre}, pack nuevo: varios vídeos y fotos juntos a mejor precio que sueltos. Te lo dejo aquí abajo 💋', 41)
on conflict (id) do nothing;
