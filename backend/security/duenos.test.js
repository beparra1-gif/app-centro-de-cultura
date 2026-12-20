import { describe, it, expect } from 'vitest';
const { esDuenoSistema, revisarEdicionCuenta, revisarCreacionCuenta } = require('./duenos');

const dueno = { id: 1, rut: '11.111.111-1', rol: 'super_admin' };
const superDesignado = { id: 2, rut: '12345678-5', rol: 'super_admin' };
const admin = { id: 3, rut: '9876543-3', rol: 'admin' };
const apoderado = { id: 10, rol: 'apoderado', perfil_principal: 'apoderado', permisos_override: { kiosco: true } };

describe('esDuenoSistema', () => {
  it('solo los dos RUT dueños, en cualquier formato', () => {
    expect(esDuenoSistema(dueno)).toBe(true);
    expect(esDuenoSistema('17340309-7')).toBe(true);
    expect(esDuenoSistema(superDesignado)).toBe(false);
  });
});

describe('revisarEdicionCuenta', () => {
  it('un super admin designado no cambia el tipo de cuenta', () => {
    expect(revisarEdicionCuenta({ actor: superDesignado, objetivo: apoderado, body: { rol: 'admin' } }).error).toBeTruthy();
  });
  it('un admin no puede hacerse super admin a sí mismo', () => {
    expect(revisarEdicionCuenta({ actor: admin, objetivo: { id: 3, rol: 'admin' }, body: { rol: 'super_admin' } }).error).toBeTruthy();
  });
  it('reenviar el mismo rol y permisos no es un cambio: se quitan del body', () => {
    const body = { rol: 'APODERADO', perfil_principal: 'apoderado', permisos_override: '{"kiosco":true}', telefono: '1' };
    expect(revisarEdicionCuenta({ actor: admin, objetivo: apoderado, body })).toEqual({});
    expect(body).toEqual({ telefono: '1' });
  });
  it('cambiar permisos está prohibido para no dueños', () => {
    expect(revisarEdicionCuenta({ actor: admin, objetivo: apoderado, body: { permisos_override: { kiosco: true, tesoreria: true } } }).error).toBeTruthy();
  });
  it('marcar a un deportista como autogestionable sigue permitido', () => {
    const body = { permisos_override: { perfil: true } };
    expect(revisarEdicionCuenta({ actor: admin, objetivo: { id: 20, rol: 'jugador', permisos_override: {} }, body })).toEqual({});
    expect(body.permisos_override).toEqual({ perfil: true });
    expect(revisarEdicionCuenta({ actor: admin, objetivo: { id: 20, rol: 'jugador', permisos_override: {} }, body: { permisos_override: { perfil: true, admin_dashboard: true } } }).error).toBeTruthy();
  });
  it('no se cambia la clave de otro administrador', () => {
    expect(revisarEdicionCuenta({ actor: admin, objetivo: { id: 1, rol: 'super_admin' }, body: { password: 'x' } }).error).toBeTruthy();
    expect(revisarEdicionCuenta({ actor: admin, objetivo: { id: 1, rol: 'super_admin' }, body: { telefono: '9' } })).toEqual({});
  });
  it('el dueño puede todo', () => {
    expect(revisarEdicionCuenta({ actor: dueno, objetivo: { id: 2, rol: 'super_admin' }, body: { rol: 'admin', password: 'x' } })).toEqual({});
  });
});

describe('revisarCreacionCuenta', () => {
  it('no dueño no crea administradores ni asigna permisos', () => {
    expect(revisarCreacionCuenta({ actor: admin, body: { rol: 'admin' } }).error).toBeTruthy();
    expect(revisarCreacionCuenta({ actor: admin, body: { rol: 'apoderado', permisos_override: { kiosco: true } } }).error).toBeTruthy();
    expect(revisarCreacionCuenta({ actor: admin, body: { rol: 'apoderado', permisos_override: {} } })).toEqual({});
  });
});
