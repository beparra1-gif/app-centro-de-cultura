import { describe, it, expect } from 'vitest';
const { prepararSolicitudAcceso } = require('./solicitudAcceso');

// RUTs ficticios del rango de prueba 99.72x.xxx.
const dv = (cuerpo) => {
  let suma = 0;
  let mul = 2;
  for (const d of String(cuerpo).split('').reverse()) { suma += Number(d) * mul; mul = mul === 7 ? 2 : mul + 1; }
  const r = 11 - (suma % 11);
  return r === 11 ? '0' : r === 10 ? 'K' : String(r);
};
const rut = (n) => `${n}-${dv(n)}`;
const [APO, HIJO, HIJA] = [99720001, 99720002, 99720003].map(rut);
const base = { tipo: 'apoderado', rut: APO, nombre: 'carolina  rojas soto', telefono: '+56 9 8765 4321', acepta_aviso: true, deportistas: [{ rut: HIJO, nombre: 'Tomás Rojas' }] };

describe('prepararSolicitudAcceso', () => {
  it('normaliza RUT, nombre, teléfono y deportistas', () => {
    const { datos, error } = prepararSolicitudAcceso({ ...base, rut: APO.replace('-', ''), correo: ' Caro@Correo.CL ' });
    expect(error).toBeUndefined();
    expect(datos).toMatchObject({ tipo: 'apoderado', rut: APO, nombre: 'CAROLINA ROJAS SOTO', telefono: '987654321', correo: 'caro@correo.cl' });
    expect(datos.deportistas).toEqual([{ rut: HIJO, nombre: 'TOMÁS ROJAS' }]);
  });

  it('ignora filas vacías y RUT de deportista repetidos', () => {
    const { datos } = prepararSolicitudAcceso({ ...base, deportistas: [{ rut: HIJO }, { rut: '', nombre: '' }, { rut: HIJO.replace('-', '') }, { rut: HIJA }] });
    expect(datos.deportistas.map((d) => d.rut)).toEqual([HIJO, HIJA]);
  });

  it.each([
    [{ tipo: 'admin' }, /apoderado, deportista o socio/],
    [{ rut: '12345678-0' }, /RUT/],
    [{ nombre: 'Carolina' }, /apellido/],
    [{ telefono: '12345' }, /celular/],
    [{ correo: 'no-es-correo' }, /correo/],
    [{ acepta_aviso: false }, /aviso de privacidad/],
    [{ deportistas: [] }, /al menos un deportista/],
    [{ deportistas: [{ rut: '11111111-2', nombre: 'Ana' }] }, /deportista ANA/],
    [{ deportistas: [{ rut: APO }] }, /no puede ser el tuyo/],
  ])('rechaza %o', (cambio, mensaje) => {
    expect(prepararSolicitudAcceso({ ...base, ...cambio }).error).toMatch(mensaje);
  });

  it('deportista adulto y socio no necesitan deportistas', () => {
    expect(prepararSolicitudAcceso({ ...base, tipo: 'jugador', deportistas: undefined }).datos.deportistas).toEqual([]);
    expect(prepararSolicitudAcceso({ ...base, tipo: 'socio', deportistas: [{ rut: 'x' }] }).datos.deportistas).toEqual([]);
  });
});
