import { useState } from 'react';
import * as api from '../api/client';
import { showToast } from '../utils/toast';
import { COSTOS_POR_DEFECTO, calcularCostosTorneo } from '../utils/torneoFixture';

const pesos = (n) => `$${Math.round(Number(n) || 0).toLocaleString('es-CL')}`;

const ITEMS = [
  ['mesa', 'Mesa de control', 'por partido'],
  ['arbitros', 'Árbitros', 'por partido'],
  ['copas', 'Copas (1°, 2° y 3°)', 'por categoría'],
  ['medallas', 'Medallas', 'por equipo'],
  ['galvanos', 'Galvanos MVP', 'por categoría'],
  ['poleras', 'Poleras quinteto ideal', 'por categoría'],
];

const estadoPago = (e) => {
  if (e.es_del_club) return { texto: 'Del club (no paga)', clase: 'futuro' };
  const monto = Number(e.monto_inscripcion) || 0;
  const pagado = Number(e.monto_pagado) || 0;
  if (monto > 0 && pagado >= monto) return { texto: 'Pagado', clase: 'pagado' };
  if (pagado > 0) return { texto: 'Abono', clase: 'parcial' };
  return { texto: 'Pendiente', clase: 'pendiente' };
};

// Costos del torneo (mismo cálculo que la planilla) y seguimiento del pago
// de inscripción de cada equipo, para validar quién participa.
export default function TorneoInscripciones({ torneo, equipos = [], partidos = [], onCambio }) {
  const [costos, setCostos] = useState(() => ({ ...COSTOS_POR_DEFECTO, ...(torneo.costos || {}) }));
  const [guardando, setGuardando] = useState(false);
  const [borradores, setBorradores] = useState({});
  const calculo = calcularCostosTorneo({ costos, equipos, partidos });

  const cambiarItem = (clave, campo, valor) => setCostos((c) => ({ ...c, [clave]: { ...c[clave], [campo]: valor } }));

  const guardarCostos = async (aplicarMonto) => {
    setGuardando(true);
    try {
      await api.torneosAPI.update(torneo.id_torneo, { costos });
      if (aplicarMonto) {
        await Promise.all(equipos.filter((e) => !(costos.clubNoPaga && e.es_del_club)).map((e) =>
          api.torneosAPI.equipos.update(torneo.id_torneo, e.id_equipo, { monto_inscripcion: calculo.aportePorEquipo })));
      }
      showToast({ message: aplicarMonto ? `Costos guardados y ${pesos(calculo.aportePorEquipo)} asignado a cada equipo que paga.` : 'Costos guardados.', type: 'success' });
      await onCambio?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudieron guardar los costos.', type: 'error' });
    } finally {
      setGuardando(false);
    }
  };

  const guardarPago = async (e) => {
    const b = borradores[e.id_equipo] || {};
    try {
      await api.torneosAPI.equipos.update(torneo.id_torneo, e.id_equipo, {
        ...(b.monto_inscripcion !== undefined ? { monto_inscripcion: b.monto_inscripcion } : {}),
        ...(b.monto_pagado !== undefined ? { monto_pagado: b.monto_pagado || 0, fecha_pago: b.monto_pagado ? new Date().toISOString().slice(0, 10) : null } : {}),
        ...(b.nota_pago !== undefined ? { nota_pago: b.nota_pago } : {}),
      });
      setBorradores((prev) => { const sig = { ...prev }; delete sig[e.id_equipo]; return sig; });
      showToast({ message: `Pago de ${e.nombre_equipo} actualizado.`, type: 'success' });
      await onCambio?.();
    } catch (error) {
      showToast({ message: error.message || 'No se pudo guardar el pago.', type: 'error' });
    }
  };

  const valor = (e, campo) => borradores[e.id_equipo]?.[campo] ?? e[campo] ?? '';
  const editar = (e, campo, v) => setBorradores((prev) => ({ ...prev, [e.id_equipo]: { ...prev[e.id_equipo], [campo]: v } }));

  const esperado = equipos.reduce((s, e) => s + (e.es_del_club ? 0 : Number(e.monto_inscripcion) || 0), 0);
  const recaudado = equipos.reduce((s, e) => s + (Number(e.monto_pagado) || 0), 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <section>
        <h5 style={{ margin: '0 0 8px', fontSize: '13px' }}>Costos del torneo</h5>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '8px' }}>
          {ITEMS.map(([clave, nombre, unidad]) => (
            <div key={clave} className="form-group" style={{ marginBottom: 0 }}>
              <label style={{ fontSize: '12px' }}>{nombre} <span className="text-muted">({unidad})</span></label>
              <div style={{ display: 'flex', gap: '6px' }}>
                <input type="number" min="0" className="form-input" style={{ width: '70px' }} aria-label={`Cantidad ${nombre}`} value={costos[clave]?.cantidad ?? ''} onChange={(ev) => cambiarItem(clave, 'cantidad', ev.target.value)} />
                <input type="number" min="0" step="500" className="form-input" aria-label={`Valor unitario ${nombre}`} value={costos[clave]?.valor ?? ''} onChange={(ev) => cambiarItem(clave, 'valor', ev.target.value)} />
              </div>
            </div>
          ))}
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '10px', fontSize: '13px', fontWeight: 700 }}>
          <input type="checkbox" checked={costos.clubNoPaga !== false} onChange={(ev) => setCostos((c) => ({ ...c, clubNoPaga: ev.target.checked }))} />
          Los equipos del club no pagan (el costo se reparte entre los demás)
        </label>
        <div className="card" style={{ marginTop: '10px', borderRadius: 'var(--radius-md)', fontSize: '13px', lineHeight: 1.7 }}>
          <div>{calculo.categorias} categorías · {calculo.equipos} equipos · {calculo.partidos} partidos</div>
          <div>Mesa y árbitros: {pesos(calculo.costoPorPartido)} por partido → <strong>{pesos(calculo.totalPartidos)}</strong></div>
          <div>Premiación: <strong>{pesos(calculo.premiacion)}</strong></div>
          <div>Total del torneo: <strong>{pesos(calculo.total)}</strong></div>
          <div style={{ fontSize: '15px' }}>Aporte por equipo que paga ({calculo.pagan}): <strong>{pesos(calculo.aportePorEquipo)}</strong></div>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '10px' }}>
          <button type="button" className="btn-secondary" style={{ width: 'auto' }} disabled={guardando} onClick={() => guardarCostos(false)}>Guardar costos</button>
          <button type="button" className="btn-electric" style={{ width: 'auto' }} disabled={guardando || !calculo.pagan} onClick={() => guardarCostos(true)}>
            Guardar y cobrar {pesos(calculo.aportePorEquipo)} a cada equipo
          </button>
        </div>
      </section>

      <section>
        <h5 style={{ margin: '0 0 4px', fontSize: '13px' }}>Pago de inscripciones</h5>
        <p className="text-caption" style={{ margin: '0 0 8px' }}>
          Recaudado {pesos(recaudado)} de {pesos(esperado)}. Ajusta el monto de un equipo si tiene descuento (ej. club con varias categorías).
        </p>
        {equipos.length === 0 && <p className="text-muted italic">Agrega equipos o importa el fixture primero.</p>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {equipos.map((e) => {
            const estado = estadoPago(e);
            const cambiado = Boolean(borradores[e.id_equipo]);
            return (
              <div key={e.id_equipo} className="card" style={{ borderRadius: 'var(--radius-md)', padding: '10px 12px', marginBottom: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: '13px' }}>{e.nombre_equipo}{e.categoria ? ` · ${e.categoria}` : ''}</strong>
                  <span style={{ fontSize: '12px', fontWeight: 800, padding: '3px 10px', borderRadius: 'var(--radius-pill)', background: `var(--estado-${estado.clase}-fondo)`, color: `var(--estado-${estado.clase}-texto)` }}>{estado.texto}</span>
                </div>
                {!e.es_del_club && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '6px', marginTop: '8px', alignItems: 'end' }}>
                    <label style={{ fontSize: '12px', fontWeight: 700 }}>A pagar
                      <input type="number" min="0" className="form-input" value={valor(e, 'monto_inscripcion')} onChange={(ev) => editar(e, 'monto_inscripcion', ev.target.value)} />
                    </label>
                    <label style={{ fontSize: '12px', fontWeight: 700 }}>Pagado
                      <input type="number" min="0" className="form-input" value={valor(e, 'monto_pagado')} onChange={(ev) => editar(e, 'monto_pagado', ev.target.value)} />
                    </label>
                    <label style={{ fontSize: '12px', fontWeight: 700 }}>Nota
                      <input className="form-input" placeholder="Transferencia, N°..." value={valor(e, 'nota_pago')} onChange={(ev) => editar(e, 'nota_pago', ev.target.value)} />
                    </label>
                    <button type="button" className="btn-secondary" style={{ width: 'auto' }} disabled={!cambiado} onClick={() => guardarPago(e)}>Guardar</button>
                  </div>
                )}
                {e.fecha_pago && <p className="text-caption" style={{ margin: '6px 0 0' }}>Último pago: {new Date(e.fecha_pago).toLocaleDateString('es-CL', { timeZone: 'UTC' })}</p>}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
