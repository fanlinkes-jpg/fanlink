-- Fecha en la que la creadora empezó a seguir al fan (`subscribedByData.subscribeAt` de la lista Seguidos).
-- Solo se rellena en lecturas nuevas de esa lista; no se inventa con la fecha de sincronización.
alter table of_list_member add column if not exists followed_at timestamptz;
