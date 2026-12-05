-- Hueco por hilo del refresco al abrir: si entre lo guardado y lo reciente quedan mensajes por traer,
-- aquí se guarda el cursor desde el que seguir pidiendo hacia atrás. Una fila por hilo con hueco abierto;
-- se borra al enlazar. Sin probar contra OnlyFans.
create table if not exists of_chat_open_gap (
  creator_id text not null,
  thread_key text not null,
  cursor text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (creator_id, thread_key)
);
