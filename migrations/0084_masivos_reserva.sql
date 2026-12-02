-- Masivos: reserva por fan antes de enviar, candado por borrador y confirmación en dos pasos.
-- Un fan pasa de «pendiente» a «enviando» con un UPDATE ... WHERE state = 'pendiente' RETURNING antes del POST.
-- Solo el lanzamiento que lo reservó lo cierra (WHERE state = 'enviando'). Si el proceso se cae a medias,
-- el siguiente lanzamiento lo pasa a «comprobar» y no se reenvía solo. Solo añade columnas y estados.
alter table of_mass_recipient drop constraint if exists of_mass_recipient_state_chk;
alter table of_mass_recipient add constraint of_mass_recipient_state_chk
  check (state in ('pendiente', 'enviando', 'enviado', 'comprobar', 'fallido', 'omitido'));
alter table of_mass_recipient add column if not exists claimed_at timestamptz;
alter table of_mass_recipient add column if not exists message_id text;

create index if not exists of_mass_recipient_test_cap_idx on of_mass_recipient (creator_id)
  where state in ('enviando', 'enviado', 'comprobar');

-- Candado del lanzamiento: un solo envío a la vez por borrador, aunque haya dos pestañas o dos procesos.
alter table of_campaign_draft add column if not exists launch_lock text;
alter table of_campaign_draft add column if not exists launch_lock_at timestamptz;

-- Confirmación en el servidor: el primer paso guarda el hash de un código de un solo uso (2 minutos).
alter table of_campaign_draft add column if not exists launch_confirm_hash text;
alter table of_campaign_draft add column if not exists launch_confirm_user text;
alter table of_campaign_draft add column if not exists launch_confirm_until timestamptz;
