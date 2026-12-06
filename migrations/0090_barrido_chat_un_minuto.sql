-- Barrido de hilos de las creadoras sin escucha: 1 min por defecto (era 2).
-- Sigue siendo configurable desde Control (1 a 30 min). Sin probar contra OnlyFans.
-- Quien tenía guardado exactamente 2 pasa a 1: no hay forma de distinguir el valor por defecto del elegido.
alter table of_sync_settings alter column chat_interval_min set default 1;
update of_sync_settings set chat_interval_min = 1 where chat_interval_min = 2;
