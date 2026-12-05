-- Lista de chats: orden y filtros. OnlyFans manda en cada chat `isMutedNotifications` y, dentro de `withUser`, `isPerformer`.
-- Null = la lista no trajo el campo (no es un "no").
alter table of_chat_thread add column if not exists notifications_muted boolean;
alter table of_chat_thread add column if not exists with_creator boolean;
