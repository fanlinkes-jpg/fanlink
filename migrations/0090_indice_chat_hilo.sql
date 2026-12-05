-- Rendimiento del chat (OK del dueño, 5 dic). Solo índices: no cambian datos ni columnas.
-- 1) El resumen de la bandeja, los hilos abiertos del histórico y el primer mensaje de cada hilo
--    buscan por hilo sin recorrer toda la tabla (listChats, listOpenHistory, noteHistoryCursor).
--    message_key va al final para que, con el mismo sent_at, el orden sea siempre el mismo (desempate).
-- 2) El cursor del tiempo real (/api/chat-live) pide el último synced_at de UNA creadora.
-- Sin CONCURRENTLY a propósito: scripts/migrate.mjs (y src/lib/db.ts) aplican cada fichero dentro de BEGIN/COMMIT
-- y CREATE INDEX CONCURRENTLY no puede ir dentro de una transacción. Para no bloquear las escrituras en la base
-- real, Servidor crea antes los dos índices a mano con CONCURRENTLY (DEPLOY.md, «Aplicar la 0090»); esta migración,
-- con if not exists, queda entonces sin efecto. Sin hacerlo, la migración los crea sola y bloquea las escrituras
-- en of_chat_message mientras dura.
create index if not exists of_chat_message_thread_sent_idx on of_chat_message (creator_id, thread_key, sent_at desc, message_key desc);
create index if not exists of_chat_message_synced_idx on of_chat_message (creator_id, synced_at desc);
