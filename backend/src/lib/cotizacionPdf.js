import PDFDocument from 'pdfkit';
import { aMXN, CARACTERISTICAS, NOMBRE_TIPO, VIGENCIA_DIAS, fechaVigencia } from './cotizacion.js';

/**
 * 📄 PDF de la cotización. Solo usa la letra Helvetica (trae acentos y ñ, pero no emojis).
 * @param c  fila de cotizaciones_publicas
 * @param contacto  { whatsapp, web }
 * @returns Promise<Buffer>
 */
export function generarPdfCotizacion(c, contacto = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'LETTER', margins: { top: 50, left: 50, right: 50, bottom: 0 }, info: { Title: `Cotización VotoTech #${c.id}`, Author: 'VotoTech' } });
    const trozos = [];
    doc.on('data', (t) => trozos.push(t));
    doc.on('end', () => resolve(Buffer.concat(trozos)));
    doc.on('error', reject);

    const AZUL = '#1e1b4b', GRIS = '#475569', CLARO = '#e2e8f0', VERDE = '#047857';
    const ancho = doc.page.width - 100;

    // Encabezado
    doc.rect(0, 0, doc.page.width, 90).fill(AZUL);
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(24).text('VotoTech', 50, 28);
    doc.font('Helvetica').fontSize(10).fillColor('#c7d2fe').text('Sistema de gestión electoral para México', 50, 58);
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#ffffff').text(`Cotización No. ${String(c.id).padStart(5, '0')}`, 50, 34, { width: ancho, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#c7d2fe').text(`Fecha: ${new Date(c.creado_en).toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'America/Mexico_City' })}`, 50, 52, { width: ancho, align: 'right' });

    doc.fillColor(AZUL).font('Helvetica-Bold').fontSize(16).text(`Propuesta para ${c.nombre}`, 50, 115);
    doc.font('Helvetica').fontSize(10).fillColor(GRIS)
      .text(`${NOMBRE_TIPO[c.tipo_eleccion] || c.tipo_eleccion} · ${c.territorio_nombre || c.estado_nombre || 'Territorio por confirmar'}`, 50, 138);

    // Datos del territorio
    let y = 165;
    doc.roundedRect(50, y, ancho, 52, 6).fill('#f1f5f9');
    doc.fillColor(GRIS).font('Helvetica').fontSize(9).text('Electores (lista nominal)', 62, y + 10);
    doc.fillColor(AZUL).font('Helvetica-Bold').fontSize(14).text(c.electores ? Number(c.electores).toLocaleString('es-MX') : 'Por confirmar', 62, y + 24);
    doc.fillColor(GRIS).font('Helvetica').fontSize(9).text('Origen del dato', 300, y + 10);
    doc.fillColor(AZUL).font('Helvetica-Bold').fontSize(11).text(c.fuente === 'base_de_datos' ? 'Registro oficial cargado en VotoTech' : c.fuente === 'manual' ? 'Dato proporcionado por ti' : 'No aplica para este cargo', 300, y + 26, { width: 240 });

    // Planes
    y += 72;
    const colAncho = (ancho - 16) / 2;
    const plan = (x, titulo, precio, items, destacado) => {
      doc.roundedRect(x, y, colAncho, 250, 8).lineWidth(destacado ? 2 : 1).strokeColor(destacado ? '#6d28d9' : CLARO).stroke();
      doc.fillColor(destacado ? '#6d28d9' : GRIS).font('Helvetica-Bold').fontSize(10).text(titulo.toUpperCase(), x + 14, y + 14);
      doc.fillColor(AZUL).font('Helvetica-Bold').fontSize(24).text(aMXN(precio), x + 14, y + 32);
      doc.fillColor(GRIS).font('Helvetica').fontSize(9).text('pesos mexicanos al mes', x + 14, y + 62);
      let yy = y + 84;
      doc.fontSize(9);
      for (const it of items) {
        doc.fillColor(VERDE).text('+', x + 14, yy, { continued: false });
        doc.fillColor('#1e293b').text(it, x + 28, yy, { width: colAncho - 42 });
        yy = doc.y + 4;
      }
    };
    plan(50, 'Plan Básico', c.basico, CARACTERISTICAS.basico, c.plan === 'basico');
    plan(50 + colAncho + 16, 'Plan Premium', c.premium, CARACTERISTICAS.premium, c.plan === 'premium');
    y += 266;

    // Comparativo estado vs municipios
    const cmp = c.comparativo;
    if (cmp && cmp.municipios_con_dato > 0) {
      doc.roundedRect(50, y, ancho, 78, 6).fill('#eef2ff');
      doc.fillColor(AZUL).font('Helvetica-Bold').fontSize(10).text('Todo el estado frente a cada municipio por separado', 62, y + 10);
      doc.font('Helvetica').fontSize(9).fillColor('#1e293b');
      doc.text(`Plan estatal: ${aMXN(cmp.estatal_basico)} (Básico) / ${aMXN(cmp.estatal_premium)} (Premium) al mes.`, 62, y + 28);
      doc.text(`Suma de ${cmp.municipios_con_dato} municipios con dato: ${aMXN(cmp.suma_basico)} (Básico) / ${aMXN(cmp.suma_premium)} (Premium) al mes.`, 62, y + 42);
      const texto = cmp.completo
        ? `Más conveniente en Básico: ${cmp.mas_conveniente_basico === 'estatal' ? 'plan estatal' : 'municipios por separado'}. Diferencia: ${aMXN(Math.abs(cmp.diferencia_basico))} al mes.`
        : `Comparativo parcial: faltan ${cmp.municipios_sin_dato} de ${cmp.municipios_total} municipios por confirmar.`;
      doc.fillColor(VERDE).font('Helvetica-Bold').text(texto, 62, y + 58, { width: ancho - 24 });
      y += 92;
    }

    // Notas
    doc.fillColor(GRIS).font('Helvetica').fontSize(8.5);
    const vence = fechaVigencia(c.creado_en).toLocaleDateString('es-MX', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'America/Mexico_City' });
    doc.text(
      `Esta cotización es un estimado y tiene vigencia de ${VIGENCIA_DIAS} días (hasta el ${vence}). El precio final se confirma con la lista nominal oficial del territorio. ` +
      'Suscripción mensual: puedes cancelar cuando termine tu campaña. VotoTech no pide ni guarda por quién vota una persona.',
      50, y, { width: ancho });

    // Pie
    doc.moveTo(50, 720).lineTo(50 + ancho, 720).strokeColor(CLARO).lineWidth(1).stroke();
    doc.fillColor(AZUL).font('Helvetica-Bold').fontSize(9).text('¿Dudas o quieres darte de alta?', 50, 728);
    doc.font('Helvetica').fillColor(GRIS).text(`WhatsApp ${contacto.whatsapp || ''}   ·   ${contacto.web || 'vototech.com.mx'}`, 50, 742);
    if (c.url_pagina) doc.fillColor('#4338ca').text(`Ver esta cotización en línea: ${c.url_pagina}`, 50, 756, { width: ancho, link: c.url_pagina });

    doc.end();
  });
}
