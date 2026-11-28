import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import * as api from '../api/client';
import PagoForm from './PagoForm';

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
