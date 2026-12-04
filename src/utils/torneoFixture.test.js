import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { calcularCostosTorneo, leerFixtureDesdeFilas, leerParticipantesDesdeHojas } from './torneoFixture';
import { leerHojasXlsx } from './leerXlsx';

describe('leerFixtureDesdeFilas', () => {
  it('lee el formato de la planilla del torneo (DÍA n, horas como fracción de día)', () => {
    const filas = [
      ['Fixture Torneo de Básquetbol'],
      ['N°', 'Inicio', 'Término', 'Duración', 'Categoría', 'Fase', 'Equipo A', 'Pts A', 'Pts B', 'Equipo B'],
      ['DÍA 1  ·  Fecha 1'],
      ['1', '0.375', '0.4444', '0.069', 'U-13', 'Fecha 1', 'Equipo 1', '', '', 'Equipo 4'],
      ['', '0.7291', '0.75', '', 'Inauguración', 'Ceremonia oficial'],
      ['DÍA 2  ·  Fecha 2'],
      ['7', '0.375', '', '', 'U-15', 'Fecha 2', 'Equipo 1', '50', '41', 'Equipo 3'],
    ];
    const p = leerFixtureDesdeFilas(filas, '2027-02-04');
    expect(p).toHaveLength(2);
    expect(p[0]).toMatchObject({ fecha_hora: '2027-02-04T09:00:00', categoria: 'U-13', jornada: 'Fecha 1', equipo_local: 'Equipo 1', pts_local: null });
    expect(p[1]).toMatchObject({ fecha_hora: '2027-02-05T09:00:00', categoria: 'U-15', pts_local: 50, pts_visitante: 41 });
  });

  it('avisa si no es la planilla esperada', () => {
    expect(() => leerFixtureDesdeFilas([['a', 'b']])).toThrow(/Equipo A/);
  });
});

describe('calcularCostosTorneo', () => {
  const equipos = ['U-13', 'U-15', 'U-18'].flatMap((cat) => [1, 2, 3, 4].map((n) => ({ categoria: cat, es_del_club: n === 1 })));
  const partidos = Array.from({ length: 24 });

  it('cuadra con la hoja Costos de la planilla (pagan los 12)', () => {
    const r = calcularCostosTorneo({ costos: { clubNoPaga: false }, equipos, partidos });
    expect(r).toMatchObject({ totalPartidos: 1560000, premiacion: 591000, total: 2151000, aportePorEquipo: 179250 });
  });

  it('cuadra con "Costos 2 - sin cultura" (pagan 9)', () => {
    expect(calcularCostosTorneo({ equipos, partidos })).toMatchObject({ pagan: 9, aportePorEquipo: 239000 });
  });
});

describe('leerParticipantesDesdeHojas', () => {
  const encabezado = ['Equipo', 'Tipo', 'RUT', 'Nombre completo', 'N° camiseta', 'Posición', 'Cargo'];
  it('toma la categoría del nombre de la hoja, separa staff y rechaza RUT inválidos', () => {
    const { filas, errores } = leerParticipantesDesdeHojas([
      { nombre: 'Instrucciones', filas: [encabezado, ['X', 'Jugador', '11.111.111-1', 'No va']] },
      { nombre: 'U-13', filas: [encabezado,
        ['Club A', 'Staff', '11.111.111-1', 'Ana', '', '', 'Entrenadora'],
        ['Club A', 'Jugador', '12.345.678-5', 'Bea', '7', 'Base', ''],
        ['Club A', 'Jugador', '12.345.678-9', 'Mal RUT', '', '', ''],
        ['', '', '', '', '', '', ''],
      ] },
    ]);
    expect(filas).toHaveLength(2);
    expect(filas[0]).toMatchObject({ categoria: 'U-13', equipo: 'Club A', tipo: 'staff', cargo: 'Entrenadora' });
    expect(filas[1]).toMatchObject({ tipo: 'jugador', numero: '7', posicion: 'Base' });
    expect(errores).toHaveLength(1);
    expect(errores[0]).toMatch(/U-13 fila 4: RUT inválido/);
  });

  it('la plantilla publicada tiene una hoja por categoría y se lee sin errores', async () => {
    const hojas = await leerHojasXlsx(readFileSync('public/plantillas/plantilla-participantes-torneo.xlsx'));
    expect(hojas.map((h) => h.nombre)).toEqual(['Instrucciones', 'U-13', 'U-15', 'U-18']);
    expect(leerParticipantesDesdeHojas(hojas)).toEqual({ filas: [], errores: [] });
  });
});
