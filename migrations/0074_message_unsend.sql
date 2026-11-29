-- Anular envío: el mensaje se queda en el CRM, tenue, con quién y cuándo lo anuló.
alter table of_chat_message add column if not exists unsended boolean not null default false;
alter table of_chat_message add column if not exists unsended_by_id text;
alter table of_chat_message add column if not exists unsended_by_name text;
alter table of_chat_message add column if not exists unsended_at timestamptz;
