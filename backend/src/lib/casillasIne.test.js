import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizarTipoCasilla, detectarColumnas, filasDeTabla, validarContraEstado,
  limpiarUbicacion, nombreDelLugar, consultasParaDomicilio,
} from './casillasIne.js';

test('normalizarTipoCasilla: textos del INE y códigos cortos', () => {
  assert.equal(normalizarTipoCasilla('Básica 1'), 'B');
  assert.equal(normalizarTipoCasilla('BASICA'), 'B');
  assert.equal(normalizarTipoCasilla('Contigua 1'), 'C1');
  assert.equal(normalizarTipoCasilla('Contigua 3'), 'C3');
  assert.equal(normalizarTipoCasilla('Extraordinaria 1'), 'E1');
  assert.equal(normalizarTipoCasilla('Extraordinaria 2 Contigua 1'), 'E2C1');
  assert.equal(normalizarTipoCasilla('Especial 1'), 'S1');
  assert.equal(normalizarTipoCasilla('c2'), 'C2');
  assert.equal(normalizarTipoCasilla('E1C1'), 'E1C1');
  assert.equal(normalizarTipoCasilla('S'), 'S1');
  assert.equal(normalizarTipoCasilla('algo raro'), null);
  assert.equal(normalizarTipoCasilla(''), null);
});

test('detectarColumnas: encuentra las columnas aunque cambie el orden', () => {
  const c = detectarColumnas(['Entidad', 'Distrito Federal', 'Municipio', 'Localidad', 'Sección', 'Casilla', 'Ubicación', 'Presidenta/e']);
  assert.equal(c.entidad, 0);
  assert.equal(c.municipio, 2);
  assert.equal(c.localidad, 3);
  assert.equal(c.seccion, 4);
  assert.equal(c.casilla, 5);
  assert.equal(c.ubicacion, 6);
});

const ENCABEZADO = ['Entidad', 'Municipio', 'Localidad', 'Sección', 'Casilla', 'Ubicación', 'Presidenta/e', '1er. Secretaria/o'];

test('filasDeTabla: lee sección, tipo y domicilio, y DESCARTA los nombres de las personas', () => {
  const filas = [
    ['LISTADO DE UBICACIÓN E INTEGRACIÓN', '', '', '', '', '', '', ''],
    ENCABEZADO,
    ['CHIAPAS', '14) EL BOSQUE', '1) EL BOSQUE', '157', 'Básica 1', 'ESCUELA PRIMARIA BENITO JUAREZ, CALLE CENTRAL SIN NUMERO', 'JUAN PEREZ LOPEZ', 'MARIA GOMEZ RUIZ'],
    ['CHIAPAS', '14) EL BOSQUE', '1) EL BOSQUE', '157', 'Contigua 1', 'ESCUELA PRIMARIA BENITO JUAREZ, CALLE CENTRAL SIN NUMERO', 'ANA DIAZ', 'LUIS CRUZ'],
    ['CHIAPAS', '14) EL BOSQUE', '2) LA LIBERTAD', '158', 'Extraordinaria 1', 'CASA EJIDAL, DOMICILIO CONOCIDO', 'X', 'Y'],
    ['CHIAPAS', '14) EL BOSQUE', '', '159', 'Misteriosa', 'ALGUN LUGAR', '', ''],
    ['CHIAPAS', '14) EL BOSQUE', '', 'abc', 'Básica 1', 'ALGUN LUGAR', '', ''],
    ['CHIAPAS', '14) EL BOSQUE', '', '160', 'Básica 1', '', '', ''],
    ['CHIAPAS', '14) EL BOSQUE', '1) EL BOSQUE', '157', 'Básica 1', 'REPETIDA', '', ''],
  ];
  const r = filasDeTabla(filas);
  assert.equal(r.error, null);
  assert.equal(r.registros.length, 3);
  assert.deepEqual(r.registros.map((x) => `${x.seccion}${x.numero}`), ['157B', '157C1', '158E1']);
  assert.equal(r.registros[0].municipio_nombre, 'EL BOSQUE'); // sin el "14)"
  assert.equal(r.registros[0].localidad, 'EL BOSQUE');
  assert.equal(r.rechazadas.length, 3);
  assert.equal(r.duplicadas, 1);
  assert.deepEqual(r.entidades, ['CHIAPAS']);
  // Privacidad: ningún nombre de persona sobrevive en lo que se guardaría
  const todo = JSON.stringify(r.registros);
  for (const nombre of ['JUAN PEREZ', 'MARIA GOMEZ', 'ANA DIAZ', 'LUIS CRUZ']) assert.ok(!todo.includes(nombre), nombre);
});

test('filasDeTabla: avisa claro si faltan las columnas', () => {
  const r = filasDeTabla([['Nombre', 'Edad'], ['Ana', '30']]);
  assert.match(r.error, /Sección/);
  assert.equal(r.registros.length, 0);
});

test('validarContraEstado: rechaza el archivo de otro estado', () => {
  const secciones = new Set([157, 158, 159, 160]);
  const buenos = [{ seccion: 157 }, { seccion: 158 }, { seccion: 159 }];
  assert.equal(validarContraEstado({ registros: buenos, entidades: ['CHIAPAS'], seccionesDelEstado: secciones, nombreEstado: 'Chiapas' }).ok, true);
  // La entidad del archivo no es la elegida
  const malaEntidad = validarContraEstado({ registros: buenos, entidades: ['VERACRUZ'], seccionesDelEstado: secciones, nombreEstado: 'Chiapas' });
  assert.equal(malaEntidad.ok, false);
  assert.match(malaEntidad.error, /VERACRUZ/);
  // Sin columna de entidad, pero las secciones no existen en el estado
  const otras = [{ seccion: 1 }, { seccion: 2 }, { seccion: 3 }, { seccion: 157 }];
  assert.equal(validarContraEstado({ registros: otras, entidades: [], seccionesDelEstado: secciones, nombreEstado: 'Chiapas' }).ok, false);
  // El nombre largo oficial también coincide
  assert.equal(validarContraEstado({ registros: buenos, entidades: ['VERACRUZ'], seccionesDelEstado: secciones, nombreEstado: 'Veracruz de Ignacio de la Llave' }).ok, true);
});

test('limpiarUbicacion: quita referencias y ruido', () => {
  const t = limpiarUbicacion('ESCUELA PRIMARIA 20 DE NOVIEMBRE, DOMICILIO CONOCIDO, SIN NÚMERO, LOCALIDAD BARTOLINA, CÓDIGO POSTAL 92082, A 80 METROS DE LA GALERA PÚBLICA');
  assert.ok(!t.includes('METROS'));
  assert.ok(!t.includes('DOMICILIO CONOCIDO'));
  assert.ok(!t.includes('SIN NUMERO'));
  assert.ok(t.includes('ESCUELA PRIMARIA 20 DE NOVIEMBRE'));
  assert.ok(t.includes('92082'));
  assert.equal(limpiarUbicacion(''), '');
  assert.equal(limpiarUbicacion(null), '');
});

test('nombreDelLugar: solo si empieza por un inmueble conocido', () => {
  assert.equal(nombreDelLugar('ESCUELA PRIMARIA BENITO JUAREZ, CALLE CENTRAL'), 'ESCUELA PRIMARIA BENITO JUAREZ');
  assert.equal(nombreDelLugar('Plaza Hidalgo, calle 20 de Noviembre'), 'PLAZA HIDALGO');
  assert.equal(nombreDelLugar('CALLE LORENZO AZUA 12, COLONIA CENTRO'), null);
});

test('consultasParaDomicilio: de más precisa a menos', () => {
  const c = consultasParaDomicilio({
    ubicacion: 'ESCUELA PRIMARIA BENITO JUAREZ, CALLE CENTRAL 12, COLONIA CENTRO, FRENTE AL PARQUE',
    localidad: 'El Bosque', municipio: 'EL BOSQUE', estado: 'Chiapas',
  });
  assert.deepEqual(c.map((x) => x.nivel), ['calle', 'lugar', 'localidad']);
  assert.ok(!c[0].texto.includes('FRENTE'));
  assert.ok(c[0].texto.endsWith('EL BOSQUE, Chiapas, México'));
  assert.ok(c[2].texto.startsWith('EL BOSQUE,'));
  // Sin localidad ni lugar: solo la calle
  const solo = consultasParaDomicilio({ ubicacion: 'CALLE LORENZO AZUA 12', municipio: 'X', estado: 'Y' });
  assert.deepEqual(solo.map((x) => x.nivel), ['calle']);
});
