-- Chat: miniatura guardada al anular un mensaje, para que /api/chat-media la siga sirviendo
-- aunque OnlyFans deje de darla. Base64 (máx. ~2 MB por imagen). Solo crea una tabla nueva.
create table if not exists of_chat_media_kept (
  creator_id text not null,
  message_key text not null,
  idx integer not null,
  content_type text not null,
  body_b64 text not null,
  saved_at timestamptz not null default now(),
  primary key (creator_id, message_key, idx)
);

-- Para recortar por creadora las miniaturas más viejas.
create index if not exists of_chat_media_kept_creator_saved_idx
  on of_chat_media_kept (creator_id, saved_at);
