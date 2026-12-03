-- Menú ⋮: Pin y Marcador se guardan en el CRM tras la llamada a OnlyFans.
alter table of_chat_message add column if not exists pinned boolean not null default false;
alter table of_chat_message add column if not exists bookmarked boolean not null default false;
