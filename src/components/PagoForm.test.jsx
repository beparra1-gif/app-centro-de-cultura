import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import * as api from '../api/client';
import PagoForm from './PagoForm';

// El primer render carga todo el formulario: en la suite completa pasa de 5 s.
vi.setConfig({ testTimeout: 20000 });

vi.mock('../utils/confirmDialog', () => ({ confirmAction: vi.fn().mockResolvedValue(true) }));

const jugadores = [
  { rut_jugador: '11111111-1', nombres: 'Tomás', apellido_paterno: 'Rojas', rut_apoderado: '9999999-9' },
  { rut_jugador: '22222222-2', nombres: 'Sofía', apellido_paterno: 'Rojas', rut_apoderado: '9999999-9' },
];
const cuentas = [{ rut: '9999999-9', nombres: 'Paula', apellido_paterno: 'Rojas', es_socio: true, monto_mensual_base: 10000, correo: 'p@x.cl' }];

describe('PagoForm — pagar hermanos y cuota de socio en un solo registro', () => {
  it('crea un pago por deportista y uno de socio para el mismo mes', async () => {
    const create = vi.spyOn(api.pagosMensualidadesAPI, 'create').mockImplementation(async () => ({ id: Math.random() }));
    vi.spyOn(api.pagosMensualidadesAPI, 'validar').mockResolvedValue({});
    render(<PagoForm jugadores={jugadores} cuentas={cuentas} autoAprobar objetivoInicial={{ modoPago: 'deportista', rut: '11111111-1' }} onClose={vi.fn()} onSave={vi.fn()} />);

    fireEvent.click(screen.getByLabelText(/Mensualidad de Sofía Rojas/));
    fireEvent.click(screen.getByLabelText(/Cuota de socio de Paula Rojas/));
    fireEvent.click(screen.getByRole('button', { name: 'Mar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar y Confirmar' }));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
    const pagos = create.mock.calls.map(([p]) => p);
    const anio = new Date().getFullYear();
    expect(pagos.every((p) => p.meses_correspondientes === `Marzo ${anio}` && p.rut_pagos === '9999999-9' && !('etiqueta' in p))).toBe(true);
    expect(pagos.map((p) => p.rut_jugador)).toEqual(['11111111-1', '22222222-2', null]);
    expect(pagos[2]).toMatchObject({ concepto_pago: 'Mensualidad Socio', monto_total_pagado: 10000 });
    expect(pagos[1].monto_total_pagado).toBeGreaterThan(0);
  });
});

describe('PagoForm — monto pagado con saldo a los meses siguientes', () => {
  it('completa el mes marcado y deja el saldo en los siguientes', async () => {
    vi.restoreAllMocks();
    const create = vi.spyOn(api.pagosMensualidadesAPI, 'create').mockImplementation(async () => ({ id: Math.random() }));
    vi.spyOn(api.pagosMensualidadesAPI, 'validar').mockResolvedValue({});
    render(<PagoForm jugadores={jugadores} cuentas={cuentas} autoAprobar objetivoInicial={{ modoPago: 'socio', rut: '9999999-9' }} onClose={vi.fn()} onSave={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Mar' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Registrar monto pagado' }));
    fireEvent.change(screen.getByLabelText('Monto pagado'), { target: { value: '25000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar y Confirmar' }));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
    const pagos = create.mock.calls.map(([p]) => [p.meses_correspondientes.split(' ')[0], p.monto_total_pagado]);
    expect(pagos).toEqual([['Marzo', 10000], ['Abril', 10000], ['Mayo', 5000]]);
  });

  it('si sobra después de diciembre, pasa al año siguiente', async () => {
    vi.restoreAllMocks();
    const create = vi.spyOn(api.pagosMensualidadesAPI, 'create').mockImplementation(async () => ({ id: Math.random() }));
    vi.spyOn(api.pagosMensualidadesAPI, 'validar').mockResolvedValue({});
    render(<PagoForm jugadores={jugadores} cuentas={cuentas} autoAprobar objetivoInicial={{ modoPago: 'socio', rut: '9999999-9' }} onClose={vi.fn()} onSave={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Dic' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Registrar monto pagado' }));
    fireEvent.change(screen.getByLabelText('Monto pagado'), { target: { value: '25000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar y Confirmar' }));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
    const anio = new Date().getFullYear();
    expect(create.mock.calls.map(([p]) => [p.meses_correspondientes, p.monto_total_pagado]))
      .toEqual([[`Diciembre ${anio}`, 10000], [`Enero ${anio + 1}`, 10000], [`Febrero ${anio + 1}`, 5000]]);
  });
});


describe('PagoForm — editar un pago (Tesorería, pagos migrados)', () => {
  const migrado = { id: 7, rut_jugador: '11111111-1', rut_pagos: '9999999-9', concepto_pago: 'Mensualidad', cantidad_meses_pagados: 1, meses_correspondientes: 'oct-2024', monto_total_pagado: '30000.00', notas_tesoreria: 'Migrado desde HOJA | Legacy ID: 1' };
  const editar = (pago) => {
    vi.restoreAllMocks();
    const update = vi.spyOn(api.pagosMensualidadesAPI, 'update').mockResolvedValue({});
    render(<PagoForm pago={pago} jugadores={jugadores} cuentas={cuentas} onClose={vi.fn()} onSave={vi.fn()} />);
    return update;
  };

  it('guarda sin marcar un mes y no cambia el mes, el año ni el monto', async () => {
    const update = editar(migrado);
    expect(screen.getByText(/Este pago es de oct-2024/)).toBeInTheDocument();
    expect(screen.getByDisplayValue('2024')).toBeInTheDocument();
    expect(screen.getByText('Cuota de Octubre 2024')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Notas adicionales...'), { target: { value: 'Revisado con la planilla' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar Pago' }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][1]).toMatchObject({ rut_jugador: '11111111-1', meses_correspondientes: 'oct-2024', monto_total_pagado: '30000.00', notas_tesoreria: 'Revisado con la planilla' });
  });

  it('tocar meses lo deja en el último tocado (un solo mes) sin cambiar el monto', async () => {
    const update = editar(migrado);
    fireEvent.click(screen.getByRole('button', { name: 'Nov' }));
    fireEvent.click(screen.getByRole('button', { name: 'Dic' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar Pago' }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][1]).toMatchObject({ meses_correspondientes: 'Diciembre 2024', monto_total_pagado: '30000.00' });
  });

  it('si el deportista no tiene apoderado vinculado, no borra quién pagó', async () => {
    vi.restoreAllMocks();
    const update = vi.spyOn(api.pagosMensualidadesAPI, 'update').mockResolvedValue({});
    const sinApoderado = { rut_jugador: '33333333-3', nombres: 'Diego', apellido_paterno: 'Soto' };
    render(<PagoForm pago={{ ...migrado, rut_jugador: '33333333-3', rut_pagos: '8888888-8' }} jugadores={[...jugadores, sinApoderado]} cuentas={cuentas} onClose={vi.fn()} onSave={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar Pago' }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][1]).toMatchObject({ rut_jugador: '33333333-3', rut_pagos: '8888888-8' });
  });

  it('una cuota de socio se abre con su socio y se guarda tal cual', async () => {
    const update = editar({ id: 8, rut_jugador: null, rut_pagos: '9999999-9', concepto_pago: 'Mensualidad Socio', cantidad_meses_pagados: 1, meses_correspondientes: 'Marzo 2026', monto_total_pagado: '10000.00', notas_tesoreria: '' });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar Pago' }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][1]).toMatchObject({ rut_pagos: '9999999-9', concepto_pago: 'Mensualidad Socio', meses_correspondientes: 'Marzo 2026', monto_total_pagado: '10000.00' });
  });
});
