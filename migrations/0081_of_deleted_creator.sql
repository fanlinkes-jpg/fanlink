-- Tras borrar una creadora se conservan ingresos y ventas (of_earning, of_transaction,
-- of_sale_attribution, of_stat_value y of_dashboard_snapshot). Esta tabla guarda el
-- nombre y la fecha de borrado para que el dashboard y los informes sigan
-- mostrando esa facturación histórica.
create table if not exists of_deleted_creator (
  creator_id text primary key,
  name text not null,
  deleted_at timestamptz not null,
  deleted_by text
);
