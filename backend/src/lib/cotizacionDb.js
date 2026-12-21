import { query } from '../db/pool.js';

let lista = false;
/** Crea la tabla de cotizaciones la primera vez que se necesita (no hay que correr SQL a mano). */
export async function asegurarTablaCotizaciones() {
  if (lista) return;
  await query(`CREATE TABLE IF NOT EXISTS cotizaciones_publicas (
    id               SERIAL PRIMARY KEY,
    token            VARCHAR(48) UNIQUE NOT NULL,
    lead_id          INTEGER,
    nombre           VARCHAR(200) NOT NULL,
    telefono         VARCHAR(20),
    email            VARCHAR(200),
    tipo_eleccion    VARCHAR(40) NOT NULL,
    estado_id        SMALLINT,
    estado_nombre    VARCHAR(100),
    municipio_id     INTEGER,
    territorio_nombre VARCHAR(250),
    electores        INTEGER,
    fuente           VARCHAR(20),
    cargo_judicial   VARCHAR(20),
    plan             VARCHAR(10) DEFAULT 'basico',
    basico           INTEGER NOT NULL,
    premium          INTEGER NOT NULL,
    comparativo      JSONB,
    correo_enviado   BOOLEAN DEFAULT false,
    descargas_pdf    INTEGER DEFAULT 0,
    vista_en         TIMESTAMPTZ,
    creado_en        TIMESTAMPTZ DEFAULT now()
  )`);
  // En producción la tabla de prospectos usa identificadores tipo UUID (texto largo),
  // no números. Si "lead_id" quedó como número, se cambia a texto para que acepte ambos.
  await query(`DO $$
    BEGIN
      IF (SELECT data_type FROM information_schema.columns
          WHERE table_name='cotizaciones_publicas' AND column_name='lead_id') = 'integer' THEN
        DROP INDEX IF EXISTS idx_cotizaciones_lead;
        ALTER TABLE cotizaciones_publicas ALTER COLUMN lead_id TYPE TEXT USING lead_id::text;
      END IF;
    END $$`);
  await query('CREATE INDEX IF NOT EXISTS idx_cotizaciones_lead ON cotizaciones_publicas(lead_id)');
  lista = true;
}
