-- ══════════════════════════════════════════════════════════════
-- FASE 48 — NÚMERO PARA GANAR (auditoría AUD-2026-12-01, Fase 1)
-- ══════════════════════════════════════════════════════════════
-- coalicion: partidos que postulan al candidato además del principal
--            (coalición o candidatura común). Sus votos se suman.
-- participacion_esperada: % de la lista nominal que se espera que vote
--            en la próxima elección (una intermedia vota menos que una
--            presidencial). Vacío = igual que la elección de referencia.
-- colchon_pct: ventaja de seguridad sobre el rival (por defecto 5%).
-- El servidor crea estas columnas solo (lib/numeroParaGanar.js); este
-- archivo queda como registro.
ALTER TABLE campanas
  ADD COLUMN IF NOT EXISTS coalicion TEXT[],
  ADD COLUMN IF NOT EXISTS participacion_esperada NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS colchon_pct NUMERIC(5,2);
