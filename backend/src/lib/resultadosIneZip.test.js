import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { crc32, listarZip, leerEntrada } from './zipLector.js';
import { leerCsvSeccion, leerPaqueteIne, guardarEleccion, partirCsv } from './resultadosIneZip.js';

// Mini escritor de ZIP solo para pruebas
function hacerZip(archivos, metodo = 8) {
  const locales = [], centrales = []; let off = 0;
  for (const [nombre, texto] of Object.entries(archivos)) {
    const datos = Buffer.from(texto, 'utf8'), comp = metodo === 8 ? zlib.deflateRawSync(datos) : datos, nom = Buffer.from(nombre);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(metodo, 8);
    l.writeUInt32LE(crc32(datos), 14); l.writeUInt32LE(comp.length, 18); l.writeUInt32LE(datos.length, 22); l.writeUInt16LE(nom.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(metodo, 10);
    c.writeUInt32LE(crc32(datos), 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(datos.length, 24); c.writeUInt16LE(nom.length, 28); c.writeUInt32LE(off, 42);
    locales.push(l, nom, comp); centrales.push(c, nom); off += 30 + nom.length + comp.length;
  }
  const cen = Buffer.concat(centrales), fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0); fin.writeUInt16LE(Object.keys(archivos).length, 8); fin.writeUInt16LE(Object.keys(archivos).length, 10);
  fin.writeUInt32LE(cen.length, 12); fin.writeUInt32LE(off, 16);
  return Buffer.concat([...locales, cen, fin]);
}

const CSV = [
  'CIRCUNSCRIPCION,ID_ESTADO,NOMBRE_ESTADO,ID_DISTRITO_LOCAL,CABECERA_DISTRITAL_LOCAL,ID_MUNICIPIO,MUNICIPIO,SECCION,CASILLAS,PAN,PRI,MORENA,PAN_PRI,NUM_VOTOS_VALIDOS,NUM_VOTOS_CAN_NREG,NUM_VOTOS_NULOS,TOTAL_VOTOS,LISTA_NOMINAL',
  ',1,AGUASCALIENTES,6,AGS,1,AGUASCALIENTES,1,3,100,20,50,5,175,0,5,180,300',
  ',1,AGUASCALIENTES,6,AGS,1,AGUASCALIENTES,2,2,0,10,30,0,40,0,2,42,90',
  ',1,AGUASCALIENTES,6,AGS,1,AGUASCALIENTES,0,0,1,0,1,0,2,0,0,2,0',
].join('\r\n');

test('ZIP: lee archivos comprimidos y guardados', () => {
  for (const metodo of [0, 8]) {
    const z = hacerZip({ 'A/2024_SEE_AYUN_AGS_SEC.csv': CSV }, metodo);
    const e = listarZip(z)[0];
    assert.equal(leerEntrada(z, e).toString('utf8'), CSV);
  }
});

test('ZIP: rechaza archivos que no son ZIP o están dañados', () => {
  assert.throws(() => listarZip(Buffer.from('esto no es un zip, solo texto')), /ZIP válido/);
  const z = hacerZip({ 'a.csv': CSV }); z[40] ^= 0xff; // daña el contenido
  assert.throws(() => leerEntrada(z, listarZip(z)[0]), /dañado|incorrect|invalid/i);
});

test('ZIP: límite de tamaño protege contra bombas de compresión', () => {
  const z = hacerZip({ 'a.csv': 'x'.repeat(5000) });
  assert.throws(() => leerEntrada(z, listarZip(z)[0], { maxBytes: 1000 }), /demasiado grande/);
});

test('CSV: separa partidos y verifica que sumen los votos válidos', () => {
  const r = leerCsvSeccion(CSV);
  assert.equal(r.filas.length, 2); assert.equal(r.errores, 1); // la sección 0 (casilla especial) no se guarda
  assert.deepEqual(r.partidos, ['pan', 'pri', 'morena', 'pan_pri']);
  assert.equal(r.desbalance, 0);
  assert.equal(r.filas[0].ln, 300); assert.equal(r.filas[0].votos.get('pan'), 100);
  assert.deepEqual(partirCsv('a,"b,c",d'), ['a', 'b,c', 'd']);
});

test('CSV: avisa si faltan columnas', () => {
  assert.ok(leerCsvSeccion('A,B\n1,2').avisos.length);
});

test('Paquete: reconoce la elección, prefiere CSV e ignora el resto', () => {
  const z = hacerZip({
    'AYUNTAMIENTOS_csv/2024_SEE_AYUN_AGS_SEC.csv': CSV,
    'AYUNTAMIENTOS_xlsx/2024_SEE_AYUN_AGS_SEC.xlsx': 'x',
    'AYUNTAMIENTOS_csv/2024_SEE_AYUN_AGS_CAS.csv': 'x',
    'DIPUTACIONES_LOC_RP_xlsx/2024_SEE_DIP_LOC_RP_AGS_SEC.xlsx': 'x',
  });
  const p = leerPaqueteIne(z);
  assert.equal(p.elecciones.length, 1);
  assert.equal(p.elecciones[0].tipo, 'ayuntamiento'); assert.equal(p.elecciones[0].anio, 2024); assert.equal(p.elecciones[0].estadoId, 1);
  assert.ok(p.avisos.some((a) => /solo viene en Excel/.test(a)));
  assert.equal(p.ignorados, 1);
});

test('Paquete: un ZIP de otro tipo da un aviso claro', () => {
  const p = leerPaqueteIne(hacerZip({ 'PRESIDENCIA_2024.csv': 'a,b' }));
  assert.equal(p.elecciones.length, 0); assert.match(p.avisos[0], /No se reconoció/);
});

test('Guardar: solo secciones que existen, sin ceros, y cuenta las que faltan', async () => {
  const p = leerPaqueteIne(hacerZip({ '2024_SEE_AYUN_AGS_SEC.csv': CSV }));
  const llamadas = [];
  const r = await guardarEleccion(p.elecciones[0], new Map([['1|1', 11]]), async (sql, par) => { llamadas.push(par); });
  assert.equal(r.secciones, 1); assert.equal(r.sinSeccion, 1); assert.equal(r.cargadas, 4); // pan, pri, morena, pan_pri
  assert.deepEqual(llamadas[0][3], ['pan', 'pri', 'morena', 'pan_pri']);
  assert.deepEqual(llamadas[0][4], [100, 20, 50, 5]);
});

test('Federal nacional: sin votos válidos, varios estados y reconoce presidencia', () => {
  const csv = [
    'CIRCUNSCRIPCION,ID_ESTADO,NOMBRE_ESTADO,ID_DISTRITO,CABECERA_DISTRITAL,ID_MUNICIPIO,MUNICIPIO,SECCION,CASILLAS,PAN,PRI,MORENA,PT_MORENA_ES,CAND_IND1,NUM_VOTOS_CAN_NREG,NUM_VOTOS_NULOS,TOTAL_VOTOS,LISTA_NOMINAL',
    '2,1,AGUASCALIENTES,0,EXT,0,EXT,0,,5,1,9,2,0,0,1,18,40',
    '2,1,AGUASCALIENTES,1,JM,2,ASIENTOS,338,3,216,107,448,11,,0,33,815,1759',
    '4,29,TLAXCALA,1,X,1,Y,10,2,100,50,80,7,3,0,2,242,500',
  ].join('\n');
  const r = leerPaqueteIne(hacerZip({ 'PRESIDENCIA_2018/2018_SEE_PRE_NAL_SEC.csv': csv }));
  const e = r.elecciones[0];
  assert.equal(e.tipo, 'presidencial'); assert.equal(e.anio, 2018);
  assert.equal(e.estadosEnArchivo, 2); assert.equal(e.filas.length, 2); assert.equal(e.errores, 1);
  assert.deepEqual(e.partidos, ['pan', 'pri', 'morena', 'pt_morena_es', 'cand_ind1']);
  assert.equal(e.filas[0].votos.get('morena'), 448);
  for (const [clave, tipo] of [['DIP_FED_MR', 'dip_federal'], ['SEN_FED_MR', 'senador']]) {
    const p = leerPaqueteIne(hacerZip({ [`x/2024_SEE_${clave}_NAL_SEC.csv`]: csv }));
    assert.equal(p.elecciones[0].tipo, tipo);
  }
});
