-- Hueco por hilo del refresco al abrir: si entre lo guardado y lo reciente quedan mensajes por traer,
-- aquí se guarda desde dónde seguir y hasta qué mensaje ya enlazado hay que llegar (linked_top).
-- upper_cursor cubre agujeros nuevos por encima de lo ya traído (mensajes que llegaron mientras se rellenaba el hueco).
-- Una fila por hilo con hueco abierto; se borra al enlazar. Sin probar contra OnlyFans.
create table if not exists of_chat_open_gap (
  creator_id text not null,
  thread_key text not null,
  cursor text not null,
  linked_top text,
  upper_cursor text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (creator_id, thread_key)
);
