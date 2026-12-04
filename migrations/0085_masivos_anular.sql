-- Masivos: «Anular envío» del informe. Guarda qué fans ya tienen el mensaje retirado en OnlyFans.
-- Solo se rellena cuando OnlyFans confirma el DELETE /api2/v2/messages/{id}. La fila sigue en «enviado»
-- (salió de verdad y sigue contando en el tope de prueba). Solo añade columnas.
alter table of_mass_recipient add column if not exists unsent_at timestamptz;
alter table of_mass_recipient add column if not exists unsent_by_id text;
alter table of_mass_recipient add column if not exists unsent_by_name text;
alter table of_mass_recipient add column if not exists unsend_error text;
-- Último intento de anular (para que los fans que fallan siempre pasen al final de la cola) y reserva por fan
-- mientras alguien lo anula (para que dos pulsaciones a la vez no repitan el DELETE). Solo añade columnas.
alter table of_mass_recipient add column if not exists unsend_tried_at timestamptz;
alter table of_mass_recipient add column if not exists unsend_claimed_at timestamptz;
