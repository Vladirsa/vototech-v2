// Contrato de Licencia de Uso de Software — versión v4.
// Este archivo es la ÚNICA fuente del texto que se firma y que sale en el PDF.
// La página pública /contrato muestra este mismo texto.
// Si cambias una cláusula: sube VERSION_CONTRATO y actualiza también la página.
export const VERSION_CONTRATO = 'v4';
// Huella del texto de esta versión: entra en la firma electrónica de cada cliente.
export const HUELLA_TEXTO_CONTRATO = '680b2a29127bf4068867012b8124a7085a767186a28507f61b1ba1c44a6275b5';

// [tipo, texto] — t: título, p: párrafo, b: viñeta
const TEXTO = [
 [
  "p",
  "Contrato que celebran, por una parte, Roberto Vladimir Rivera Sánchez, persona física con actividad empresarial, RFC RISR830214R64, con domicilio en Apizaco, Tlaxcala, titular de la plataforma VotoTech (en adelante \"EL PRESTADOR\"); y por la otra {{CLIENTE}}, {{CALIDAD}} al cargo de {{CARGO}} (en adelante \"EL CLIENTE\"), conforme a las siguientes declaraciones y cláusulas."
 ],
 [
  "t",
  "DECLARACIONES"
 ],
 [
  "p",
  "I. Declara EL PRESTADOR que:"
 ],
 [
  "b",
  "Es una persona física con capacidad legal, inscrita en el Registro Federal de Contribuyentes, dedicada al desarrollo y licenciamiento de software."
 ],
 [
  "b",
  "Su actividad en este contrato se limita a poner a disposición de EL CLIENTE una herramienta tecnológica y a cobrar por su uso. No es partido político, no es consultor de estrategia electoral, no hace campaña, no promueve el voto a favor ni en contra de persona alguna y no tiene afiliación ni interés partidista en el resultado de la elección."
 ],
 [
  "p",
  "II. Declara EL CLIENTE que:"
 ],
 [
  "b",
  "Participa en el proceso electoral señalado{{JORNADA}}, y tiene capacidad y facultades suficientes para obligarse por sí y por la campaña."
 ],
 [
  "b",
  "Conoce la legislación electoral, de fiscalización y de protección de datos personales que le aplica, y cuenta con asesoría jurídica y contable propia."
 ],
 [
  "b",
  "Leyó y revisó el texto completo de este contrato, por sí o con el asesor jurídico de su elección, antes de firmarlo; lo entiende y lo firma con pleno conocimiento de su alcance."
 ],
 [
  "p",
  "III. Declaran ambas partes que conocen el marco legal que rige este contrato y se sujetan a él."
 ],
 [
  "t",
  "MARCO LEGAL APLICABLE"
 ],
 [
  "p",
  "Este contrato se celebra y se interpreta conforme a las siguientes disposiciones, de lo general a lo particular:"
 ],
 [
  "b",
  "Constitución Política de los Estados Unidos Mexicanos: artículo 5 (libertad de dedicarse al comercio o trabajo lícito), artículos 6 y 16, segundo párrafo (protección de datos personales) y artículo 41, Base V, Apartado B (fiscalización de los recursos de partidos y candidaturas a cargo de la autoridad electoral)."
 ],
 [
  "b",
  "Código de Comercio: artículo 75 (actos de comercio), artículo 78 (cada parte se obliga en la manera y términos en que quiso obligarse), artículo 80 (contratos celebrados por medios electrónicos), artículos 89 a 114 (mensajes de datos y firma electrónica), artículos 1092 y 1093 (sometimiento expreso a tribunales) y artículo 2 (aplicación supletoria del derecho común federal)."
 ],
 [
  "b",
  "Código Civil Federal, de aplicación supletoria: artículos 1792 a 1797 (convenios y contratos, elementos de existencia y de validez, fuerza obligatoria), artículo 1803 (consentimiento expreso por medios electrónicos), artículos 1832 y 1839 (libertad para pactar cláusulas), artículo 1949 (rescisión por incumplimiento), artículos 1987 a 1989 (obligaciones solidarias), artículos 2104 a 2111 (responsabilidad por incumplimiento y caso fortuito) y artículo 2117 (la responsabilidad civil puede regularse por convenio de las partes)."
 ],
 [
  "b",
  "Ley Federal del Derecho de Autor: artículo 13, fracción XI, y artículos 101 a 114 (protección de los programas de cómputo y licencias de uso)."
 ],
 [
  "b",
  "Ley Federal de Protección de Datos Personales en Posesión de los Particulares, publicada el 20 de marzo de 2025 (la \"Ley de Datos\"), incluida su definición de persona encargada (artículo 2, fracción XII), y las disposiciones que de ella deriven."
 ],
 [
  "b",
  "Ley General de Instituciones y Procedimientos Electorales (artículos 190 a 192 y 199, fiscalización) y Ley General de Partidos Políticos (artículo 54, aportaciones prohibidas)."
 ],
 [
  "b",
  "Ley General en Materia de Delitos Electorales: artículo 7, fracciones VII y XXI, y artículo 13, entre otros."
 ],
 [
  "b",
  "Código Fiscal de la Federación: artículos 29 y 29-A (comprobantes fiscales), y Ley del Impuesto al Valor Agregado."
 ],
 [
  "b",
  "Ley Federal del Trabajo: artículos 8, 10 y 20, conforme a los cuales no existe relación de trabajo sin subordinación; este contrato no la crea."
 ],
 [
  "b",
  "Reglamento de Fiscalización del Instituto Nacional Electoral: artículo 82, numeral 2, artículo 121 y artículos 356 a 361 Ter (Registro Nacional de Proveedores), y los acuerdos del Consejo General que los desarrollan."
 ],
 [
  "b",
  "Legislación electoral y de fiscalización de la entidad federativa donde se desarrolle la campaña de EL CLIENTE, cuyo cumplimiento corresponde a EL CLIENTE; en Tlaxcala, la Ley de Instituciones y Procedimientos Electorales para el Estado de Tlaxcala y la Ley de Partidos Políticos para el Estado de Tlaxcala."
 ],
 [
  "b",
  "En lo no previsto por las leyes federales, el Código Civil para el Estado Libre y Soberano de Tlaxcala, domicilio de EL PRESTADOR: artículos 1272 y 1273 (convenio y contrato), 1284 a 1286 (elementos de existencia, causas de invalidez y licitud), 1293 y 1298 (consentimiento y momento en que se forma el contrato), 1302 a 1316 (vicios del consentimiento y lesión), 1317 a 1320 (objeto y libertad de pactar cláusulas), 1321 a 1327 (cláusula penal), 1331 a 1337 (interpretación), 1339 a 1342 y 1442 a 1443 (rescisión por incumplimiento), 1412 a 1418 (responsabilidad e intereses), 1479 a 1500 (obligaciones solidarias) y 1514 (caso fortuito y fuerza mayor)."
 ],
 [
  "b",
  "Código de Procedimientos Civiles para el Estado Libre y Soberano de Tlaxcala: artículos 146 a 149 (sometimiento expreso a un juez) y 151 (juez del lugar pactado para el cumplimiento)."
 ],
 [
  "p",
  "Si alguna de estas disposiciones se reforma o se sustituye, se aplicará la que esté vigente. Las referencias a artículos son indicativas y no limitan los derechos de EL PRESTADOR conforme a cualquier otra norma aplicable."
 ],
 [
  "t",
  "CLÁUSULAS"
 ],
 [
  "t",
  "PRIMERA. OBJETO Y NATURALEZA DEL SERVICIO."
 ],
 [
  "p",
  "EL PRESTADOR otorga a EL CLIENTE una licencia de uso temporal, no exclusiva e intransferible de la plataforma VotoTech, conforme al plan contratado, para la organización interna de su campaña: estructura del equipo, registro de actividades, control administrativo y estadística agregada por sección electoral. El servicio consiste únicamente en el uso del software. EL PRESTADOR cobra por el uso del sistema y por nada más."
 ],
 [
  "t",
  "SEGUNDA. LO QUE EL PRESTADOR NO HACE."
 ],
 [
  "b",
  "No recaba, captura ni solicita datos de ciudadanos. Toda la información que exista en la cuenta de EL CLIENTE fue capturada por EL CLIENTE o por su equipo, bajo su decisión y responsabilidad."
 ],
 [
  "b",
  "No vende, renta, cede, comparte ni explota comercialmente la información de EL CLIENTE, no lucra con ella, no la usa para fines propios y no la entrega a otras campañas. Para sí, EL PRESTADOR solo genera estadísticas agregadas y anónimas sobre el uso de la plataforma (por ejemplo, número de usuarios o de registros), que no identifican a persona alguna."
 ],
 [
  "b",
  "No decide qué datos se capturan, a quién se contacta ni con qué mensaje."
 ],
 [
  "b",
  "No incorpora ni permite incorporar el Padrón Electoral ni la Lista Nominal del INE. La plataforma solo ofrece información pública y agregada por sección (resultados electorales, cartografía y censo)."
 ],
 [
  "b",
  "No registra ni permite registrar por quién votó o votará una persona."
 ],
 [
  "b",
  "No garantiza resultado electoral alguno. Los reportes y proyecciones son estimaciones."
 ],
 [
  "t",
  "TERCERA. VIGENCIA Y RENOVACIÓN."
 ],
 [
  "p",
  "La vigencia es la del plan contratado. Se renueva por periodos iguales salvo aviso por escrito de no renovación con 15 días naturales de anticipación. EL PRESTADOR podrá ajustar el precio de los periodos de renovación avisando con la misma anticipación."
 ],
 [
  "t",
  "CUARTA. PRECIO, FORMAS DE PAGO Y FACTURACIÓN."
 ],
 [
  "b",
  "Precio. EL CLIENTE pagará el precio del plan contratado, conforme a la lista de precios de EL PRESTADOR. EL PRESTADOR no otorga el servicio de forma gratuita a campañas ni con descuentos distintos de los que ofrece a todos sus clientes."
 ],
 [
  "b",
  "Medios de pago. El pago se hace por medios electrónicos: Mercado Pago, Stripe o transferencia bancaria, desde una cuenta a nombre de EL CLIENTE, de su partido o de la asociación civil de su candidatura. No se aceptan pagos en efectivo ni de terceros no identificados."
 ],
 [
  "b",
  "Pago a crédito o a meses. Si EL CLIENTE elige pagar con tarjeta de crédito, a meses o con cualquier esquema de financiamiento que ofrezca la plataforma de cobro, los intereses, comisiones por financiamiento y cargos que esa plataforma o el banco emisor apliquen corren por cuenta de EL CLIENTE, se le muestran antes de confirmar el pago y no forman parte del precio del servicio."
 ],
 [
  "b",
  "Facturación. EL PRESTADOR emite comprobante fiscal (CFDI) por todo pago que recibe, sin excepción, con el complemento INE cuando corresponda. EL CLIENTE entregará antes de su primer pago los datos fiscales y de contabilidad necesarios para emitirlo. No entregarlos permite a EL PRESTADOR suspender el servicio y no libera a EL CLIENTE de sus obligaciones de reporte."
 ],
 [
  "b",
  "Mora. La falta de pago permite suspender el acceso sin responsabilidad para EL PRESTADOR y genera un interés moratorio del 2% mensual sobre el saldo."
 ],
 [
  "t",
  "QUINTA. FISCALIZACIÓN: RESPONSABILIDAD DE EL CLIENTE."
 ],
 [
  "b",
  "EL CLIENTE es el único responsable de reportar este servicio como gasto ante la autoridad electoral (INE u organismo local) en el sistema y los plazos que le correspondan, de presentar los avisos de contratación y de respetar su tope de gastos."
 ],
 [
  "b",
  "Si EL CLIENTE no reporta el gasto, lo reporta mal o lo reporta tarde, las sanciones son suyas. EL PRESTADOR no responde por ellas."
 ],
 [
  "b",
  "Cada parte cumplirá por su cuenta las obligaciones que le correspondan ante el Registro Nacional de Proveedores del INE. EL PRESTADOR podrá registrar este contrato y entregar a la autoridad la documentación de la operación (contrato, facturas y pagos); EL CLIENTE lo autoriza desde ahora."
 ],
 [
  "b",
  "El módulo administrativo de la plataforma es una ayuda de orden interno. No sustituye al contador de EL CLIENTE ni a los sistemas oficiales de fiscalización."
 ],
 [
  "t",
  "SEXTA. OBLIGACIONES DE EL CLIENTE."
 ],
 [
  "b",
  "Usar la plataforma solo para fines lícitos de organización de su campaña."
 ],
 [
  "b",
  "No cargar, copiar ni distribuir el Padrón Electoral, la Lista Nominal ni documento alguno del Registro Federal de Electores."
 ],
 [
  "b",
  "No usar la plataforma para comprar, condicionar o coaccionar el voto, entregar u ofrecer dádivas, pagar por registros de ciudadanos, ni para verificar o inferir el sentido del voto de persona alguna."
 ],
 [
  "b",
  "No usar recursos públicos, programas sociales ni personal de gobierno en horario laboral a través de la plataforma."
 ],
 [
  "b",
  "Capturar únicamente datos de personas que dieron su consentimiento, y poder demostrarlo."
 ],
 [
  "b",
  "Cuidar sus contraseñas y las de su equipo, y dar de baja el mismo día a quien deje la campaña."
 ],
 [
  "b",
  "No hacer ingeniería inversa, copiar la plataforma ni usar su metodología para crear un producto competidor."
 ],
 [
  "b",
  "Avisar a EL PRESTADOR de inmediato de cualquier requerimiento de autoridad, queja o incidente de seguridad relacionado con la plataforma."
 ],
 [
  "t",
  "SÉPTIMA. DATOS PERSONALES."
 ],
 [
  "b",
  "Para efectos de la Ley de Datos, EL CLIENTE es el Responsable de los datos personales que él y su equipo capturen. EL PRESTADOR es Encargado: los trata únicamente por cuenta de EL CLIENTE, conforme a sus instrucciones y para prestar este servicio."
 ],
 [
  "b",
  "EL CLIENTE tendrá su propio aviso de privacidad, lo pondrá a disposición de cada persona antes de capturar sus datos y obtendrá el consentimiento que la ley exige. Cuando un dato revele la opinión política de una persona, EL CLIENTE obtendrá su consentimiento expreso y por escrito."
 ],
 [
  "b",
  "EL CLIENTE atenderá las solicitudes de acceso, rectificación, cancelación y oposición de las personas que registró. EL PRESTADOR le dará el apoyo técnico razonable."
 ],
 [
  "b",
  "EL PRESTADOR aplicará medidas de seguridad administrativas, técnicas y físicas razonables, mantendrá aislada la información de cada campaña y avisará a EL CLIENTE sin demora si conoce una vulneración que afecte sus datos."
 ],
 [
  "b",
  "EL CLIENTE autoriza a EL PRESTADOR a apoyarse en proveedores de infraestructura en la nube (alojamiento, base de datos, mensajería) para operar el servicio, sujetos a obligaciones de confidencialidad y seguridad."
 ],
 [
  "t",
  "OCTAVA. ALOJAMIENTO, RESPALDOS Y ELIMINACIÓN."
 ],
 [
  "b",
  "La información de EL CLIENTE se aloja en infraestructura de terceros en la nube contratada por EL PRESTADOR, únicamente durante la vigencia del servicio y solo para operarlo. EL PRESTADOR no forma con ella un archivo propio ni la usa para sí. La plataforma puede generar respaldos técnicos automáticos con el único fin de dar continuidad al servicio; no garantizan la recuperación total y se eliminan conforme a esta cláusula."
 ],
 [
  "b",
  "EL CLIENTE es responsable de respaldar su información. Deberá descargar un respaldo completo al menos una vez al mes con las funciones de la plataforma y resguardarlo por su cuenta. La pérdida de información que no haya respaldado no es imputable a EL PRESTADOR."
 ],
 [
  "b",
  "Al terminar el contrato, EL CLIENTE tendrá 30 días naturales para descargar su información. Vencido ese plazo, EL PRESTADOR la eliminará de forma definitiva."
 ],
 [
  "b",
  "Se exceptúan de la eliminación los registros de actividad y la evidencia de firma de este contrato, que EL PRESTADOR conservará como prueba durante los plazos de prescripción aplicables, y la información que una autoridad competente ordene conservar."
 ],
 [
  "t",
  "NOVENA. SIN RELACIÓN LABORAL. EQUIPO DE CAMPAÑA."
 ],
 [
  "p",
  "Este contrato es de naturaleza mercantil. El uso de la plataforma no genera relación laboral, de subordinación, sociedad, mandato ni representación entre EL PRESTADOR y EL CLIENTE, ni entre EL PRESTADOR y los coordinadores, promotores, representantes, capturistas o cualquier persona a la que EL CLIENTE dé acceso. Esas personas actúan por cuenta de EL CLIENTE, quien responde por todo lo que hagan dentro de la plataforma y por cualquier pago, prestación o reclamación laboral o de seguridad social que formulen."
 ],
 [
  "t",
  "DÉCIMA. INDEMNIZACIÓN."
 ],
 [
  "p",
  "EL CLIENTE sacará en paz y a salvo a EL PRESTADOR de cualquier reclamación, procedimiento, multa o sanción de autoridades o de terceros que derive del uso que EL CLIENTE o su equipo den a la plataforma, de los datos que capturen o del incumplimiento de sus obligaciones electorales, fiscales, laborales o de protección de datos. Esto incluye el reembolso de honorarios de abogados y gastos de defensa razonables y comprobados."
 ],
 [
  "t",
  "DÉCIMA PRIMERA. OBLIGADO SOLIDARIO."
 ],
 [
  "p",
  "La persona física que firma este contrato se obliga en lo personal y de manera solidaria con la campaña, el partido o la asociación civil a nombre de quien contrata, por el pago y por todas las obligaciones de este contrato, aun después de concluida la elección."
 ],
 [
  "t",
  "DÉCIMA SEGUNDA. SUSPENSIÓN INMEDIATA."
 ],
 [
  "p",
  "EL PRESTADOR podrá suspender el acceso de inmediato y sin previo aviso cuando existan indicios razonables de que la plataforma se usa para un acto ilícito o contrario a la cláusula Sexta, cuando lo ordene una autoridad o cuando exista un riesgo de seguridad. La suspensión por causa de EL CLIENTE no da derecho a devolución ni a indemnización."
 ],
 [
  "t",
  "DÉCIMA TERCERA. COOPERACIÓN CON AUTORIDADES Y VALOR DE LA BITÁCORA."
 ],
 [
  "p",
  "EL PRESTADOR atenderá los requerimientos fundados de autoridades electorales, fiscales, ministeriales o judiciales, y avisará a EL CLIENTE cuando la ley lo permita. Las partes aceptan que los registros de actividad de la plataforma (quién hizo qué, cuándo y desde dónde) hacen prueba de las acciones realizadas por cada usuario."
 ],
 [
  "t",
  "DÉCIMA CUARTA. LIMITACIÓN DE RESPONSABILIDAD."
 ],
 [
  "p",
  "EL PRESTADOR no responde por el uso que EL CLIENTE o su equipo den a la plataforma; por fallas de proveedores de internet, nube o mensajería; por decisiones tomadas con base en reportes o estimaciones; por pérdida de información debida a descuido de contraseñas o a falta de respaldos; por sanciones impuestas a EL CLIENTE; ni por daños indirectos o lucro cesante. La responsabilidad total de EL PRESTADOR no excederá lo pagado por EL CLIENTE en los tres meses anteriores al hecho. Esta limitación no aplica en caso de dolo de EL PRESTADOR."
 ],
 [
  "t",
  "DÉCIMA QUINTA. DISPONIBILIDAD."
 ],
 [
  "p",
  "EL PRESTADOR hará su mejor esfuerzo por mantener el servicio disponible, sin garantizar operación ininterrumpida. EL CLIENTE avisará con anticipación si requiere capacidad especial para la jornada electoral."
 ],
 [
  "t",
  "DÉCIMA SEXTA. PROPIEDAD."
 ],
 [
  "p",
  "Los datos capturados son de EL CLIENTE. El software, código, diseño, metodología y marca VotoTech son de EL PRESTADOR. Las sugerencias de EL CLIENTE podrán incorporarse a la plataforma sin compensación."
 ],
 [
  "t",
  "DÉCIMA SÉPTIMA. NEUTRALIDAD Y CONFIDENCIALIDAD."
 ],
 [
  "p",
  "EL PRESTADOR puede licenciar la plataforma a otras campañas, incluso de la misma elección, manteniendo aislada la información de cada una. Ambas partes guardarán confidencialidad sobre la información de la otra. EL CLIENTE no usará el nombre o la marca de EL PRESTADOR para sugerir que este apoya su candidatura."
 ],
 [
  "t",
  "DÉCIMA OCTAVA. CASO FORTUITO O FUERZA MAYOR."
 ],
 [
  "p",
  "Ninguna parte responde por incumplimientos causados por hechos fuera de su control."
 ],
 [
  "t",
  "DÉCIMA NOVENA. TERMINACIÓN."
 ],
 [
  "p",
  "EL PRESTADOR podrá terminar el contrato de inmediato por incumplimiento de EL CLIENTE o por falta de pago. En la terminación por causa de EL CLIENTE, o en su cancelación voluntaria antes del fin del periodo, no hay devolución. Las cláusulas Quinta, Séptima, Octava, Novena, Décima, Décima Primera, Décima Tercera y Décima Cuarta siguen vigentes después de la terminación."
 ],
 [
  "t",
  "VIGÉSIMA. FIRMA ELECTRÓNICA."
 ],
 [
  "p",
  "Este contrato se firma por medios electrónicos conforme a los artículos 89 a 114 del Código de Comercio. Como evidencia se registran nombre del firmante, fecha, hora, dirección IP, folio y huella digital. Esta firma no es la e.firma del SAT."
 ],
 [
  "t",
  "VIGÉSIMA PRIMERA. NOTIFICACIONES."
 ],
 [
  "p",
  "Son válidas las notificaciones enviadas al correo electrónico y al número de WhatsApp que cada parte registró en la plataforma."
 ],
 [
  "t",
  "VIGÉSIMA SEGUNDA. ACUERDO COMPLETO Y DIVISIBILIDAD."
 ],
 [
  "p",
  "Este contrato, los Términos y Condiciones y el Aviso de Privacidad publicados forman el acuerdo completo. Si una cláusula se declara inválida, las demás siguen vigentes."
 ],
 [
  "t",
  "VIGÉSIMA TERCERA. JURISDICCIÓN."
 ],
 [
  "p",
  "Las partes señalan como lugar de cumplimiento y de pago de este contrato el domicilio de EL PRESTADOR en Apizaco, Tlaxcala. Para su interpretación y cumplimiento se someten expresamente a los jueces y tribunales competentes del Estado de Tlaxcala con jurisdicción en ese domicilio, y renuncian de manera clara y terminante a cualquier otro fuero que pudiera corresponderles por razón de su domicilio presente o futuro o por cualquier otra causa."
 ]
];

// Devuelve el contrato con los datos de la campaña ya puestos.
export function textoContrato({ cliente, calidad, cargo, jornada }) {
  const poner = (s) => s
    .replaceAll('{{CLIENTE}}', cliente)
    .replaceAll('{{CALIDAD}}', calidad)
    .replaceAll('{{CARGO}}', cargo)
    .replaceAll('{{JORNADA}}', jornada ? `, con jornada electoral el ${jornada}` : '');
  return TEXTO.map(([tipo, s]) => [tipo, poner(s)]);
}

// Escribe el contrato completo y la evidencia de firma en un documento PDFKit.
export function escribirContrato(doc, { campana, firma, etiquetaCargo }) {
  const jornada = campana.fecha_eleccion ? new Date(campana.fecha_eleccion).toLocaleDateString('es-MX') : '';
  const firmante = firma?.nombre_firmante || campana.nombre_candidato;
  const partes = textoContrato({
    cliente: firmante,
    calidad: `en representación de la campaña "${campana.nombre_candidato}",`,
    cargo: etiquetaCargo,
    jornada,
  });

  doc.fontSize(15).fillColor('#1e1b4b').font('Helvetica-Bold').text('CONTRATO DE LICENCIA DE USO DE SOFTWARE', { align: 'center' });
  doc.fontSize(15).text('Y PRESTACIÓN DE SERVICIOS TECNOLÓGICOS', { align: 'center' });
  doc.fontSize(10).fillColor('#64748b').font('Helvetica').text(`PLATAFORMA VOTOTECH · Versión ${VERSION_CONTRATO}`, { align: 'center' });
  doc.moveDown(1);
  doc.fontSize(9.5).fillColor('#334155').font('Helvetica');

  for (const [tipo, s] of partes) {
    if (tipo === 't') {
      if (doc.y > 660) doc.addPage();
      doc.moveDown(0.7);
      doc.fontSize(10.5).fillColor('#1e1b4b').font('Helvetica-Bold').text(s);
      doc.moveDown(0.2);
      doc.fontSize(9.5).fillColor('#334155').font('Helvetica');
    } else if (tipo === 'b') {
      doc.text(`•  ${s}`, { align: 'justify', indent: 10 });
      doc.moveDown(0.25);
    } else {
      doc.text(s, { align: 'justify' });
      doc.moveDown(0.4);
    }
  }

  // Evidencia de la firma electrónica
  if (doc.y > 580) doc.addPage();
  doc.moveDown(1);
  doc.fontSize(10.5).fillColor('#14532d').font('Helvetica-Bold').text('EVIDENCIA DE FIRMA ELECTRÓNICA');
  doc.moveDown(0.3);
  doc.fontSize(9).fillColor('#166534').font('Helvetica');
  if (firma) {
    doc.text(`EL CLIENTE y OBLIGADO SOLIDARIO: ${firma.nombre_firmante}`);
    doc.text(`Fecha y hora: ${new Date(firma.creado_en).toLocaleString('es-MX')}`);
    doc.text(`Folio: ${firma.folio}`);
    doc.text(`Huella digital de la firma (SHA-256): ${firma.hash_firma}`);
    doc.text(`Huella del texto firmado (versión ${VERSION_CONTRATO}): ${HUELLA_TEXTO_CONTRATO}`);
    doc.text(`Dirección IP registrada: ${firma.ip}`);
  } else {
    doc.text('No se encontró un registro de firma electrónica para esta campaña.');
  }
  doc.moveDown(0.6);
  doc.fillColor('#334155').text('EL PRESTADOR: Roberto Vladimir Rivera Sánchez, RFC RISR830214R64.');
}
