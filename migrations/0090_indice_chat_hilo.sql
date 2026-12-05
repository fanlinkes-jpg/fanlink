-- Rendimiento del chat (OK del dueño, 5 dic). Solo índices: no cambian datos ni columnas.
-- 1) El resumen de la bandeja, los hilos abiertos del histórico y el primer mensaje de cada hilo
--    buscan por hilo sin recorrer toda la tabla (listChats, listOpenHistory, noteHistoryCursor).
-- 2) El cursor del tiempo real (/api/chat-live) pide el último synced_at de UNA creadora.
-- Sin CONCURRENTLY: scripts/migrate.mjs aplica cada fichero dentro de BEGIN/COMMIT y no lo admite.
-- La creación bloquea las escrituras en of_chat_message unos segundos (ver DEPLOY.md).
create index if not exists of_chat_message_thread_sent_idx on of_chat_message (creator_id, thread_key, sent_at desc);
create index if not exists of_chat_message_synced_idx on of_chat_message (creator_id, synced_at desc);
