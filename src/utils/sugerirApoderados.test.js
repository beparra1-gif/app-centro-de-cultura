import { describe, it, expect } from 'vitest';
import { estaVinculado } from './sugerirApoderados';

const cuentas = [
  { id: 1, rut: '99.700.201-2', correo: 'ana@test.local' },
  { id: 3, rut: '99.700.203-8' },
];

describe('estaVinculado', () => {
  it('por RUT o correo, sin importar puntos ni mayúsculas', () => {
    expect(estaVinculado({ rut_apoderado: '99700203-8' }, cuentas)).toBe(true);
    expect(estaVinculado({ correo_apoderado: 'ANA@test.local' }, cuentas)).toBe(true);
    expect(estaVinculado({}, cuentas)).toBe(false);
  });
});
