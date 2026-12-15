import { describe, it, expect } from 'vitest';
const { planificarImportacionJugadores, parsearNacimiento, parsearIngreso } = require('./importarJugadoresPlanilla');

// RUTs ficticios del rango de prueba 99.71x.xxx.
const dv = (cuerpo) => {
  let suma = 0;
  let mul = 2;
  for (const d of String(cuerpo).split('').reverse()) { suma += Number(d) * mul; mul = mul === 7 ? 2 : mul + 1; }
  const r = 11 - (suma % 11);
  return r === 11 ? '0' : r === 10 ? 'K' : String(r);
};
const rut = (n) => `${n}-${dv(n)}`;
const [H1, H2, J3, J4, APO, APO2] = [99710001, 99710002, 99710003, 99710004, 99710101, 99710102].map(rut);
const fila = (...c) => c.join('\t');
const CAB = fila('Nombre completo del jugador', 'Rut', 'Fecha de nacimiento', 'Fecha de ingreso al club', 'Nombre (APODERADO)', 'Rut (APODERADO)');

describe('fechas de la planilla', () => {
  it.each([
    ['11 octubre 2012', '2012-10-11'], ['21/06/2011', '2011-06-21'], ['16.07.2011', '2011-07-16'],
    ['6/7/2012', '2012-07-06'], ['29 - marzo - 2011', '2011-03-29'], ['05 de Noviembre de 2013', '2013-11-05'],
    ['23 nov 2011', '2011-11-23'], ['31/02/2012', null], ['', null],
  ])('nacimiento %s', (t, esperado) => expect(parsearNacimiento(t)).toBe(esperado));

  it.each([
    ['Mayo 2025', '2025-05-01'], ['Marzo, 2026', '2026-03-01'], ['Mayo del 2025', '2025-05-01'],
    ['24 junio 2026', '2026-06-01'], ['2do semestre 2022', '2022-07-01'], ['2024', '2024-01-01'],
    ['20.10.2026', '2026-10-01'], ['44197', '2021-01-01'], ['pronto', null],
    ['03/2021', '2021-03-01'], ['13/2021', null],
  ])('ingreso %s', (t, esperado) => expect(parsearIngreso(t)).toBe(esperado));
});

describe('planificarImportacionJugadores', () => {
  const texto = [
    CAB,
    fila('Benjamín Ignacio Godoy Muñoz', H1, '23 nov 2011', 'Febrero 2026', 'Andre Muñoz Moyano', `${APO} `),
    fila('Matias Mauricio Godoy Muñoz', H2.replace('-', ''), '29 julio 2013', 'Febrero 2026', 'Andrea Muñoz Moyano', APO.replace('-', '')),
    fila('Ya Existe Sin Apoderado', J3, '01/01/2012', 'Mayo 2025', 'Otra Persona', APO2),
    fila('Con Otro Apoderado', J4, '', '', 'Andrea Muñoz', APO),
    fila('Rut Malo', '12345678-0', '', '', '', ''),
    fila('Repetido', H1, '', '', '', ''),
  ].join('\n');
  const jugadores = [
    { rut_jugador: J3, nombres: 'Ya', apellido_paterno: 'Existe', fecha_nacimiento: '2012-01-01', fecha_ingreso: null, rut_apoderado: null },
    { rut_jugador: J4, nombres: 'Con', apellido_paterno: 'Otro', rut_apoderado: rut(99710199) },
  ];
  const cuentas = [{ rut: APO2, nombres: 'Otra', apellido_paterno: 'Persona', correo: 'otra@correo.cl' }];
  const plan = planificarImportacionJugadores({ texto, jugadores, cuentas, rama: 'Masculina', hoy: new Date('2026-11-20') });

  it('crea los que faltan con su apoderado y categoría por edad', () => {
    expect(plan.crear.map((c) => c.ficha.rut_jugador)).toEqual([H1, H2]);
    expect(plan.crear[0].ficha).toMatchObject({ nombres: 'Benjamín Ignacio', apellido_paterno: 'Godoy', apellido_materno: 'Muñoz', fecha_nacimiento: '2011-11-23', fecha_ingreso: '2026-02-01', rama: 'Masculina', categoria: 'SUB-15', rut_apoderado: APO });
  });

  it('junta al apoderado repetido en una sola cuenta nueva', () => {
    const a = plan.apoderados.find((x) => x.rut === APO);
    expect(a.existe).toBe(false);
    expect(a.variantes).toEqual(['Andre Muñoz Moyano', 'Andrea Muñoz Moyano', 'Andrea Muñoz']);
    expect(plan.resumen.crearApoderados).toBe(1);
  });

  it('completa solo campos vacíos y reutiliza la cuenta existente', () => {
    expect(plan.completar).toHaveLength(1);
    expect(plan.completar[0].cambios).toEqual({ fecha_ingreso: '2025-05-01', rut_apoderado: APO2, correo_apoderado: 'otra@correo.cl' });
  });

  it('no pisa un apoderado distinto: lo informa como conflicto', () => {
    expect(plan.conflictos).toEqual([expect.objectContaining({ rut: J4, planilla: APO })]);
    expect(plan.yaEstaban.map((y) => y.rut)).toEqual([J4]);
  });

  it('omite RUT inválido y repetido', () => {
    expect(plan.omitidos.map((o) => o.motivo)).toEqual(['RUT del jugador inválido', 'RUT repetido en la planilla']);
  });
});

describe('planilla simple de carga masiva (con correo del apoderado)', () => {
  const [S1, S2, APO3, APO4] = [99710011, 99710012, 99710103, 99710104].map(rut);
  const texto = [
    fila('Nombre jugador', 'RUT jugador', 'Fecha nacimiento', 'Nombre apoderado', 'RUT apoderado', 'Correo apoderado'),
    fila('Sofía Pérez Soto', S1, '10/03/2014', 'Laura Soto Díaz', APO3, 'Laura.Soto@Mail.com '),
    fila('Tomás Pérez Soto', S2, '2016-08-01', 'Laura Soto Díaz', APO3, ''),
    fila('Otro Niño', rut(99710013), '01/01/2015', 'Pedro Rojas', APO4, 'tomado@mail.com'),
    fila('Correo Malo', rut(99710014), '01/01/2015', 'Ana Paz', APO2, 'sin-arroba'),
  ].join('\n');
  const cuentas = [
    { rut: APO2, nombres: 'Ana', apellido_paterno: 'Paz', correo: `${APO2}@actualizar.local` },
    { rut: APO, nombres: 'Dueño', apellido_paterno: 'Correo', correo: 'tomado@mail.com' },
  ];
  const plan = planificarImportacionJugadores({ texto, cuentas, hoy: new Date(2027, 2, 1) });
  const apo = (r) => plan.apoderados.find((a) => a.rut === r);

  it('lee nombre, RUT y nacimiento del jugador sin fecha de ingreso', () => {
    expect(plan.crear.map((c) => [c.ficha.rut_jugador, c.ficha.fecha_nacimiento, c.ficha.fecha_ingreso]))
      .toEqual([[S1, '2014-03-10', null], [S2, '2016-08-01', null], [rut(99710013), '2015-01-01', null], [rut(99710014), '2015-01-01', null]]);
  });
  it('crea la cuenta del apoderado con su correo (una por RUT) y lo pone en la ficha', () => {
    expect(apo(APO3)).toMatchObject({ existe: false, correo: 'laura.soto@mail.com', hijos: ['Sofía Pérez Soto', 'Tomás Pérez Soto'] });
    expect(apo(APO3).cuenta.correo).toBe('laura.soto@mail.com');
    expect(plan.crear[0].ficha.correo_apoderado).toBe('laura.soto@mail.com');
  });
  it('no usa un correo de otra cuenta ni uno inválido', () => {
    expect(apo(APO4).correo).toBeNull();
    expect(plan.crear[2].avisos).toEqual(['el correo tomado@mail.com ya es de otra cuenta']);
    expect(plan.crear[3].avisos).toEqual(['correo del apoderado inválido ("sin-arroba")']);
    expect(plan.resumen.completarCorreos).toBe(0);
  });
});

it('completa el correo de un apoderado existente que solo tenía correo provisorio', () => {
  const [J, A] = [99710021, 99710105].map(rut);
  const plan = planificarImportacionJugadores({
    texto: fila('Hijo Nuevo', J, '01/01/2015', 'Mamá Existente', A, 'mama@mail.com'),
    cuentas: [{ rut: A, nombres: 'Mamá', apellido_paterno: 'Existente', correo: `${A}@actualizar.local` }],
  });
  expect(plan.apoderados[0]).toMatchObject({ existe: true, completarCorreo: true, correo: 'mama@mail.com' });
  expect(plan.resumen.completarCorreos).toBe(1);
  expect(plan.crear[0].ficha.correo_apoderado).toBe('mama@mail.com');
});
