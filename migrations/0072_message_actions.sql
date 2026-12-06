-- Menú ⋮ del mensaje: Ocultar se guarda en el CRM. El like ya estaba en liked.
alter table of_chat_message add column if not exists hidden boolean not null default false;
