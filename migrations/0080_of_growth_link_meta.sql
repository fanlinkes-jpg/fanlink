-- Metadatos de agencia sobre enlaces de prueba y de seguimiento de OnlyFans.
-- OnlyFans no guarda fuente, etiqueta ni coste de promo; aquí sí, para filtros y ROI.
-- No se inventan ganancias: esas salen de OnlyFans o del gasto sincronizado de los reclamos.
create table if not exists of_growth_link_meta (
  creator_id text not null,
  kind text not null,
  of_id text not null,
  source text,
  tags jsonb not null default '[]'::jsonb,
  promo_cost_cents integer,
  updated_at timestamptz not null default now(),
  primary key (creator_id, kind, of_id),
  constraint of_growth_link_meta_kind_chk check (kind in ('trial', 'campaign')),
  constraint of_growth_link_meta_cost_chk check (promo_cost_cents is null or promo_cost_cents >= 0)
);
