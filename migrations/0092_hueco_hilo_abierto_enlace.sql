-- Amplía of_chat_open_gap (0089) con el mensaje ya enlazado hasta el que hay que llegar (linked_top)
-- y el cursor de agujeros nuevos por encima de lo ya traído (upper_cursor).
-- Va aparte de la 0089 a propósito: una base que ya aplicó la 0089 no la vuelve a ejecutar, así que un cambio
-- dentro de ella no le llegaría. «if not exists» lo hace seguro en bases que ya tenían estas columnas.
-- Son filas transitorias (una por hilo con hueco abierto, se borran al enlazar); las que hubiera quedan con NULL
-- y el refresco las trata como un hueco sin linked_top. Sin probar contra OnlyFans.
alter table of_chat_open_gap add column if not exists linked_top text;
alter table of_chat_open_gap add column if not exists upper_cursor text;
