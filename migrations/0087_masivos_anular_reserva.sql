-- Masivos: «Anular envío», columnas que se añadieron a la 0085 después de aplicarla en algunas bases.
-- migrate.mjs aplica por nombre: una base que ya tenía la 0085 no la vuelve a correr, por eso van aquí.
-- Último intento de anular (los fans que fallan pasan al final de la cola) y reserva por fan mientras alguien
-- lo anula (dos pulsaciones a la vez no repiten el DELETE). Solo añade columnas; se puede volver a aplicar.
alter table of_mass_recipient add column if not exists unsend_tried_at timestamptz;
alter table of_mass_recipient add column if not exists unsend_claimed_at timestamptz;
