import { describe, it, expect } from 'vitest';
import { seccionesVisibles, seccionActiva, claveSeccion } from './seccionesAdmin';

const claves = (grupos) => grupos.flatMap((g) => g.items.map(claveSeccion));

describe('seccionesAdmin', () => {
  it('admin ve todo menos lo exclusivo de super admin', () => {
    const admin = claves(seccionesVisibles({ esSuperAdmin: false, puedeVer: () => true }));
    expect(admin).toContain('pagos');
    expect(admin).not.toContain('respaldos');
    expect(claves(seccionesVisibles({ esSuperAdmin: true, puedeVer: () => true }))).toContain('respaldos');
  });

  it('solo con permiso de citaciones: ve Citaciones y nada de Tesorería', () => {
    const c = claves(seccionesVisibles({ esSuperAdmin: false, puedeVer: (m) => m === 'citaciones' }));
    expect(c).toEqual(['citaciones']);
  });

  it('becas marca Tesorería como activa; otra pantalla se marca sola', () => {
    expect(seccionActiva('admin_dashboard', 'becas')).toBe('pagos');
    expect(seccionActiva('kiosco', 'pagos')).toBe('kiosco');
  });
});
