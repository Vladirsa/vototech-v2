import { Router } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { requiereAuth } from '../middleware/auth.js';
import { query } from '../db/pool.js';
import { leerPrivacidadCredencial } from '../lib/privacidadCredencial.js';

const router = Router();
router.use(requiereAuth);

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
// 🔒 6 MB basta para una foto de celular de credencial o acta (antes 15 MB).
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 6 * 1024 * 1024 } });

/**
 * Redimensiona a 1200px en su lado más largo (suficiente para texto
 * impreso, como una credencial o un acta) y comprime a JPEG calidad
 * 85 — todo en memoria, nunca se guarda en disco.
 *
 * 🆕 Se usa Claude Haiku 4.5 en vez de Sonnet para estas lecturas —
 * es 2 veces más barato ($1/$5 vs $2/$10 por millón de tokens) y de
 * sobra para leer texto impreso claro, que no necesita el
 * razonamiento más potente (y más caro) de Sonnet.
 */
async function comprimirParaClaude(bufferOriginal) {
  // 🔒 limitInputPixels: rechaza imágenes "bomba" (pesan poco pero
  // miden decenas de miles de píxeles) que agotarían la memoria del
  // servidor y lo tumbarían — 40 megapíxeles sobra para cualquier celular.
  const bufferComprimido = await sharp(bufferOriginal, { limitInputPixels: 40_000_000 })
    .rotate()
    .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
  return { buffer: bufferComprimido, mediaType: 'image/jpeg' };
}

router.post('/leer-acta', upload.single('foto'), async (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, error: 'No se recibió ninguna foto' });

  // 🆕 El formulario manda qué casillas tiene el acta de ESTA campaña
  // (partidos locales y combinaciones de coalición como "morena+pt").
  // Si no las manda, se usan los partidos nacionales de siempre.
  let claves = ['morena', 'pan', 'pri', 'prd', 'mc', 'pvem', 'pt'];
  try {
    const recibidas = JSON.parse(req.body?.claves || 'null');
    if (Array.isArray(recibidas)) {
      const validas = [...new Set(recibidas.map((c) => String(c).toLowerCase()))]
        .filter((c) => /^[a-z_]{2,20}(\+[a-z_]{2,20}){0,4}$/.test(c)).slice(0, 40);
      if (validas.length > 0) claves = validas;
    }
  } catch { /* claves mal formadas: se usan las de siempre */ }
  const plantillaVotos = `{${claves.map((c) => `"${c}": 0`).join(', ')}}`;
  const hayCombos = claves.some((c) => c.includes('+'));

  try {
    const { buffer, mediaType } = await comprimirParaClaude(req.file.buffer);
    const base64 = buffer.toString('base64');

    const respuesta = await anthropic.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 1000,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } },
          {
            type: 'text',
            text: `Esta es una foto de un acta de escrutinio de una casilla electoral mexicana. Extrae los votos por partido/coalición que puedas leer con claridad.

Responde ÚNICAMENTE con un objeto JSON (nada de texto antes o después, sin bloques de código) con esta forma exacta:
{"votos": ${plantillaVotos}, "nulos": 0, "casilla": "texto si es legible o null", "confianza": "alta|media|baja", "advertencia": "texto si algo no se pudo leer bien, o null"}

Reglas:
- Usa EXACTAMENTE esas claves en "votos", ni más ni menos.${hayCombos ? '\n- Las claves con "+" (por ejemplo "morena+pt") son los renglones de COALICIÓN del acta: votos donde se marcaron juntos los logos de esos partidos. No las sumes a los partidos solos; cada renglón del acta va en su propia clave.' : ''}
- "independiente" es el renglón de candidatura independiente y "no_registrados" el de candidaturas no registradas, si aparecen en la lista.
- Solo incluye partidos que de verdad aparezcan en el acta con un número junto — si un partido no aparece o no se alcanza a leer, pon 0 y bájale a "confianza".
- Si la imagen está borrosa, mal iluminada, o el acta no es legible en general, pon "confianza":"baja" y explica por qué en "advertencia".
- NUNCA inventes un número que no puedas leer con razonable certeza — es preferible 0 con advertencia que un número incorrecto.`,
          },
        ],
      }],
    });

    const textoRespuesta = respuesta.content[0]?.text?.trim() || '{}';
    const jsonLimpio = textoRespuesta.replace(/^```json\s*|```\s*$/g, '').trim();
    let datosExtraidos;
    try {
      datosExtraidos = JSON.parse(jsonLimpio);
    } catch (e) {
      return res.status(500).json({ ok: false, error: 'La IA no pudo leer el acta con suficiente claridad. Captúralo a mano.' });
    }

    // 🆕 Solo se aceptan las claves pedidas y números razonables: nada
    // que la IA invente llega al formulario.
    const votosLimpios = {};
    for (const c of claves) {
      const n = Number(datosExtraidos?.votos?.[c]);
      votosLimpios[c] = Number.isInteger(n) && n >= 0 && n <= 3000 ? n : 0;
    }
    const nulosLimpios = Number(datosExtraidos?.nulos);
    datosExtraidos = { ...datosExtraidos, votos: votosLimpios, nulos: Number.isInteger(nulosLimpios) && nulosLimpios >= 0 && nulosLimpios <= 3000 ? nulosLimpios : 0 };

    res.json({ ok: true, data: datosExtraidos });
  } catch (e) {
    console.error('Error leyendo acta:', e);
    res.status(500).json({ ok: false, error: 'No se pudo leer el acta. Captúralo a mano.' });
  }
});

/**
 * POST /api/ia/leer-credencial
 *
 * 🆕 ESTA VEZ SÍ TIENE EL DIAGNÓSTICO DETALLADO — separa el error en
 * 2 posibles causas (falla al comprimir la imagen vs. falla al
 * llamar a Claude) y te dice cuál fue exactamente, en vez del mensaje
 * genérico de siempre. Es temporal, para encontrar la causa real —
 * en cuanto la encontremos, se vuelve a poner un mensaje bonito.
 */
router.post('/leer-credencial', upload.single('foto'), async (req, res) => {
  // 🆕 Apagado por defecto: la campaña debe encenderlo en Configuración.
  // Se revisa ANTES de tocar la foto, para no mandarla a ningún lado.
  const privacidad = await leerPrivacidadCredencial(req.usuario?.campana_id);
  if (!privacidad.lectura_credencial_ia) {
    return res.status(403).json({ ok: false, error: 'La lectura de credencial con IA está apagada en esta campaña. El candidato o el jefe de campaña la pueden encender en Administración → Configuración. Mientras tanto, captura los datos a mano.' });
  }
  if (!req.file) return res.status(400).json({ ok: false, error: 'No se recibió ninguna foto' });

  let buffer, mediaType;
  try {
    const resultado = await comprimirParaClaude(req.file.buffer);
    buffer = resultado.buffer;
    mediaType = resultado.mediaType;
  } catch (e) {
    console.error('Error comprimiendo la imagen de credencial:', e);
    return res.status(500).json({ ok: false, error: 'No se pudo procesar la imagen. Intenta con otra foto.' });
  }

  try {
    const base64 = buffer.toString('base64');

    const respuesta = await anthropic.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 500,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } },
          {
            type: 'text',
            text: `Esta es una foto de una credencial para votar del INE (México). Extrae ÚNICAMENTE estos datos, tal como aparecen impresos:

Responde SOLO con un objeto JSON (nada de texto antes o después, sin bloques de código) con esta forma exacta:
{"nombre_completo": "texto o null", "seccion": "número o null", "distrito_federal": "número o null", "distrito_local": "número o null", "municipio": "texto o null", "calle_numero": "solo calle y número, texto o null", "colonia": "SOLO el nombre de la colonia/fraccionamiento/barrio, texto o null", "codigo_postal": "5 dígitos o null", "confianza": "alta|media|baja", "advertencia": "texto si algo no se pudo leer bien, o null"}

Reglas:
- La credencial del INE imprime el domicilio en varias líneas (calle y número, luego colonia, luego a veces C.P. y localidad) — sepáralos en sus propios campos, no los mezcles todos en uno solo.
- "colonia" es SOLO el nombre del barrio/fraccionamiento/colonia — no repitas ahí la calle ni el municipio.
- NUNCA inventes un dato que no puedas leer con razonable certeza — es preferible null con advertencia que un dato incorrecto.
- No incluyas la CURP, clave de elector, ni ningún otro dato distinto a los de arriba.
- Si la imagen no es una credencial de elector legible, o está muy borrosa, pon "confianza":"baja" y explica en "advertencia".`,
          },
        ],
      }],
    });

    const textoRespuesta = respuesta.content[0]?.text?.trim() || '{}';
    const jsonLimpio = textoRespuesta.replace(/^```json\s*|```\s*$/g, '').trim();
    let datosExtraidos;
    try {
      datosExtraidos = JSON.parse(jsonLimpio);
    } catch (e) {
      console.error('Respuesta de Claude no era JSON válido:', textoRespuesta.slice(0, 300));
      return res.status(500).json({ ok: false, error: 'La IA no pudo leer la credencial con suficiente claridad. Captúralo a mano.' });
    }

    res.json({ ok: true, data: datosExtraidos });
  } catch (e) {
    console.error('Error leyendo credencial (llamada a Claude):', e);
    res.status(500).json({ ok: false, error: 'No se pudo leer la credencial. Captúralo a mano.' });
  }
});

router.get('/estado', async (req, res) => {
  if (!process.env.ANTHROPIC_API_KEY) {
    return res.json({
      ok: true,
      data: { funciona: false, causa: 'sin_llave', mensaje: 'ANTHROPIC_API_KEY no está configurada en el servidor. Agrégala en las variables de entorno de Render.' },
    });
  }
  try {
    await anthropic.messages.create({ model: 'claude-haiku-4-5-20251001', max_tokens: 10, messages: [{ role: 'user', content: 'di "ok"' }] });
    res.json({ ok: true, data: { funciona: true, mensaje: 'El Centro IA está funcionando correctamente.' } });
  } catch (e) {
    res.json({
      ok: true,
      data: { funciona: false, causa: 'error_api', mensaje: `La llave está configurada pero Anthropic respondió con un error: ${e.message}` },
    });
  }
});

export default router;
