import { query } from '../db/pool.js';

/**
 * Agrega a la base de datos lo que el código necesita y en producción
 * faltaba. Solo AGREGA (nunca borra ni cambia datos) y se puede correr
 * en cada arranque sin efecto si ya existe.
 *  - choferes: columnas que usa la pantalla de Logística.
 *  - solicitudes_restauracion: restaurar un respaldo con doble permiso.
 */
const PASOS = [
  `CREATE TABLE IF NOT EXISTS choferes (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     campana_id UUID NOT NULL REFERENCES campanas(id) ON DELETE CASCADE,
     nombre VARCHAR(150) NOT NULL, telefono VARCHAR(20),
     disponible BOOLEAN DEFAULT true, notas TEXT, creado_en TIMESTAMPTZ DEFAULT now())`,
  `ALTER TABLE choferes ADD COLUMN IF NOT EXISTS licencia_vigencia DATE`,
  `ALTER TABLE choferes ADD COLUMN IF NOT EXISTS vehiculo_id UUID REFERENCES activos(id) ON DELETE SET NULL`,
  `ALTER TABLE choferes ADD COLUMN IF NOT EXISTS creado_por UUID REFERENCES usuarios(id) ON DELETE SET NULL`,
  `ALTER TABLE choferes ENABLE ROW LEVEL SECURITY`,
  `CREATE TABLE IF NOT EXISTS solicitudes_restauracion (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     campana_id UUID NOT NULL REFERENCES campanas(id) ON DELETE CASCADE,
     fecha_respaldo DATE NOT NULL,
     solicitado_por UUID REFERENCES usuarios(id) ON DELETE SET NULL,
     solicitado_por_admin BOOLEAN DEFAULT false,
     aprobado_candidato BOOLEAN DEFAULT false,
     aprobado_admin BOOLEAN DEFAULT false,
     estado VARCHAR(15) DEFAULT 'pendiente',
     respaldo_previo TEXT,
     creado_en TIMESTAMPTZ DEFAULT now(),
     ejecutado_en TIMESTAMPTZ)`,
  `CREATE INDEX IF NOT EXISTS idx_solicitudes_restauracion_campana ON solicitudes_restauracion(campana_id)`,
  `ALTER TABLE solicitudes_restauracion ENABLE ROW LEVEL SECURITY`,
];

export async function asegurarEsquema() {
  for (const paso of PASOS) {
    try { await query(paso); } catch (e) { console.error('⚠️ Ajuste de base de datos no aplicado:', e.message); }
  }
}
