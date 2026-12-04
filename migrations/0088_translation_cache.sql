-- Caché del traductor del chat (Google Cloud Translation Basic v2). Una fila por texto + idioma destino,
-- para no pagar dos veces la misma traducción. `text_hash` es sha256 del texto recortado; el texto original
-- no se guarda, solo la traducción y el idioma detectado. target '_detect' guarda solo la detección.
create table if not exists of_translation_cache (
  text_hash text not null,
  target text not null,
  translated text,
  source_lang text not null,
  confidence real,
  created_at timestamptz not null default now(),
  primary key (text_hash, target)
);
