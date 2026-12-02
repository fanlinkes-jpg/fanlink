-- Informe de masivos: quién canceló y cuándo. Cancelar para la cola del CRM
-- (destinatarios pendientes pasan a omitido). No deshace un envío ya hecho en OnlyFans.
alter table of_campaign_draft add column if not exists canceled_at timestamptz;
alter table of_campaign_draft add column if not exists canceled_by_id text;
alter table of_campaign_draft add column if not exists canceled_by_name text;
alter table of_campaign_draft drop constraint if exists of_campaign_draft_run_state_chk;
alter table of_campaign_draft add constraint of_campaign_draft_run_state_chk
  check (run_state in ('listo', 'pausado', 'cancelado'));
