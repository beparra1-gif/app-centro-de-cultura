// Revisión antes de enviar un pago: un comprobante por cuenta bancaria (la
// mensualidad y la cuota de socio se transfieren a cuentas distintas), varios
// si la transferencia fue en partes, y nada se registra hasta "Enviar a Tesorería".
import { test, expect } from '@playwright/test';
import { CUENTAS, JUGADORES, PASSWORD_PRUEBA, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion, abrirMiCuenta } from './fixtures/cuentasPrueba.js';

const API = 'http://localhost:3000/api';
const pool = crearPool();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const archivo = (name, mimeType = 'image/png', buffer = PNG) => ({ name, mimeType, buffer });

const grillaSocio = (page) => page.locator('div.mb-20', { has: page.getByText('Cuotas de Socio') }).locator('.grid-12-meses, .lista-12-meses');
const grillaHijo = (page) => page.locator('div.mb-15', { has: page.getByText(/Mensualidad Deportista/) }).locator('.grid-12-meses, .lista-12-meses');
const mes = (grilla, nombre) => grilla.locator('button.mes-box', { hasText: nombre });
const irAValidarPagos = async (page) => {
  await iniciarSesion(page, CUENTAS.admin.rut);
  await page.locator('.nav-item', { hasText: 'Inicio' }).click();
  await page.getByText('Tesorería', { exact: true }).first().click();
};
const pagosFamilia = async () => (await pool.query(
  `SELECT concepto_pago, meses_correspondientes, comprobante_url, comprobantes_adicionales
   FROM pagos_mensualidades WHERE rut_pagos = $1 OR rut_jugador = $2 ORDER BY id`,
  [CUENTAS.socio_apoderado.rut, JUGADORES.hijoSocio.rut]
)).rows;

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => { await crearDatosPrueba(pool); });
test.afterAll(async () => {
  await limpiarDatosPrueba(pool);
  await pool.end();
});

test('socio y apoderado: revisa los meses, adjunta un comprobante por cuenta y no envía si falta uno', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.socio_apoderado.rut);
  await abrirMiCuenta(page);
  await expect(grillaHijo(page)).toBeVisible();
  for (const m of ['Ene', 'Feb', 'Mar', 'Abr']) await mes(grillaSocio(page), m).click();
  await mes(grillaHijo(page), 'Ene').click();
  await page.locator('.barra-pago-fija').getByRole('button', { name: 'Revisar y enviar' }).click();

  const hoja = page.getByRole('dialog', { name: 'Revisa y envía tu pago' });
  const deportistas = hoja.getByRole('region', { name: 'Cuenta Deportistas' });
  const socios = hoja.getByRole('region', { name: 'Cuenta Socios' });
  await expect(deportistas.getByRole('button', { name: /Quitar Ene 2026 de E2E HIJOSOCIO/i })).toBeVisible();
  await expect(socios.getByRole('button', { name: /Quitar Ene 2026 de Cuota de socio/ })).toBeVisible();

  // Un mes marcado por error se quita desde la misma revisión.
  await socios.getByRole('button', { name: /Quitar Feb 2026 de Cuota de socio/ }).click();
  await expect(socios.getByRole('button', { name: /^Quitar [A-Z][a-z]{2} 2026 de Cuota de socio/ })).toHaveCount(3);
  await expect(socios.getByRole('button', { name: /Quitar Feb 2026/ })).toHaveCount(0);

  // Solo el comprobante de la cuenta de deportistas: no se registra nada.
  await deportistas.getByLabel('Adjuntar comprobante').setInputFiles(archivo('deportistas.png'));
  await hoja.getByRole('button', { name: 'Enviar a Tesorería' }).click();
  await expect(socios.getByRole('alert')).toHaveText('Falta el comprobante de la transferencia a la cuenta de Socios.');
  expect(await pagosFamilia()).toHaveLength(0);

  // La cuota de socio transferida en dos partes: dos comprobantes (foto y PDF).
  await socios.getByLabel('Adjuntar comprobante').setInputFiles([
    archivo('socios-1.png'),
    archivo('socios-2.pdf', 'application/pdf', Buffer.from('%PDF-1.4\n%%EOF')),
  ]);
  await expect(socios.getByRole('list', { name: 'Comprobantes de la cuenta Socios' }).getByRole('listitem')).toHaveCount(2);
  await hoja.getByRole('button', { name: 'Enviar a Tesorería' }).click();
  await expect(page.getByText('Tesorería ha recibido tus comprobantes. Serán validados', { exact: false })).toBeVisible({ timeout: 15000 });
  await expect(page.getByLabel('Lo que informaste')).toContainText('Cuenta Socios · 2 comprobantes');

  const pagos = await pagosFamilia();
  expect(pagos.map((p) => `${p.concepto_pago} ${p.meses_correspondientes}`).sort()).toEqual(
    ['Mensualidad Socio abr-2026', 'Mensualidad Socio ene-2026', 'Mensualidad Socio mar-2026', 'Mensualidad ene-2026'].sort(),
  );
  const socio = pagos.filter((p) => p.concepto_pago === 'Mensualidad Socio');
  const hijo = pagos.find((p) => p.concepto_pago === 'Mensualidad');
  // Cada cuenta con sus propios comprobantes: el de deportistas no queda en la cuota de socio.
  expect(new Set(socio.map((p) => p.comprobante_url)).size).toBe(1);
  expect(socio.every((p) => p.comprobantes_adicionales.length === 1)).toBe(true);
  expect(hijo.comprobantes_adicionales).toEqual([]);
  expect(hijo.comprobante_url).not.toBe(socio[0].comprobante_url);
  for (const url of [socio[0].comprobante_url, hijo.comprobante_url, ...socio[0].comprobantes_adicionales]) {
    expect(url).toMatch(/^\/api\/logo-assets\/file\/comprobante-/);
  }
});

test('Tesorería valida el comprobante de socio de una vez: rechaza un mes y aprueba el resto', async ({ page }) => {
  const sinFormato = (rut) => rut.replace(/[.-]/g, '').toUpperCase();
  await pool.query("DELETE FROM notificaciones_app WHERE tipo = 'pago' AND rut_destinatario = $1", [sinFormato(CUENTAS.socio_apoderado.rut)]);
  await irAValidarPagos(page);
  await page.getByRole('tab', { name: /Validar pagos/ }).click();
  // Una tarjeta por transferencia: los tres meses de socio juntos, con sus dos comprobantes.
  const socio = page.locator('.validar-envio', { hasText: '3 pagos con el mismo comprobante' });
  await expect(socio).toHaveCount(1, { timeout: 10000 });
  await expect(socio.getByRole('button', { name: /Comprobante 1 de 2/ })).toBeVisible();
  await expect(socio.getByRole('button', { name: /Comprobante 2 de 2 \(PDF\)/ })).toBeVisible();
  await expect(socio.getByRole('listitem')).toHaveCount(3);

  // Un mes no venía en la transferencia: se rechaza solo ese y el resto se aprueba de una vez.
  await socio.getByRole('button', { name: /^Rechazar solo Cuota de socio .* abr-2026$/ }).click();
  const resto = page.locator('.validar-envio', { hasText: '2 pagos con el mismo comprobante' });
  await expect(resto.getByRole('listitem')).toHaveCount(2, { timeout: 10000 });
  await resto.getByRole('button', { name: 'Aprobar los 2' }).click();
  await expect(resto).toHaveCount(0, { timeout: 10000 });

  const { rows } = await pool.query(
    "SELECT meses_correspondientes, estado_pago FROM pagos_mensualidades WHERE rut_pagos = $1 AND concepto_pago = 'Mensualidad Socio' ORDER BY meses_correspondientes",
    [CUENTAS.socio_apoderado.rut],
  );
  expect(Object.fromEntries(rows.map((r) => [r.meses_correspondientes, r.estado_pago]))).toEqual({ 'abr-2026': 'rechazado', 'ene-2026': 'aprobado', 'mar-2026': 'aprobado' });
  // Un aviso por validación, no uno por mes.
  await expect.poll(async () => (await pool.query(
    "SELECT titulo FROM notificaciones_app WHERE tipo = 'pago' AND rut_destinatario = $1 AND titulo IN ('Pago rechazado', 'Pagos aprobados') ORDER BY titulo",
    [sinFormato(CUENTAS.socio_apoderado.rut)],
  )).rows.map((r) => r.titulo)).toEqual(['Pago rechazado', 'Pagos aprobados']);
});

test('la familia solo puede adjuntar comprobantes subidos a la app', async ({ request }) => {
  const { token } = await (await request.post(`${API}/auth/login`, {
    data: { rut: CUENTAS.apoderado.rut, password: PASSWORD_PRUEBA },
  })).json();
  const pago = {
    rut_jugador: JUGADORES.pupilo.rut, concepto_pago: 'Mensualidad', cantidad_meses_pagados: 1,
    meses_correspondientes: 'dic-2026', monto_total_pagado: 30000,
  };
  for (const comprobantes of [
    { comprobante_url: 'https://otro-sitio.example/comprobante.png' },
    { comprobante_url: '/api/logo-assets/file/comprobante-propio.png', comprobantes_adicionales: ['https://otro-sitio.example/2.png'] },
  ]) {
    const r = await request.post(`${API}/pagos-mensualidades`, { headers: { Authorization: `Bearer ${token}` }, data: { ...pago, ...comprobantes } });
    expect(r.status()).toBe(400);
  }
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM pagos_mensualidades WHERE rut_jugador = $1', [JUGADORES.pupilo.rut]);
  expect(rows[0].n).toBe(0);
});

test('el admin envía el comprobante desde la cuenta de la familia y el mes queda en revisión', async ({ page }) => {
  await irAValidarPagos(page);
  await page.getByLabel('Buscar en Tesorería').fill('e2e socioapoderado');
  await page.locator('article.tc-fila', { hasText: 'E2E SocioApoderado' }).getByRole('button', { name: /Ver cuenta/ }).click();
  await expect(page.getByText(/Revisando cuenta de:/)).toContainText('E2E SocioApoderado Prueba', { ignoreCase: true });
  const feb = mes(grillaHijo(page), 'Feb');
  await feb.click();
  await page.locator('.barra-pago-fija').getByRole('button', { name: 'Revisar y enviar' }).click();
  const hoja = page.getByRole('dialog', { name: 'Revisa y envía tu pago' });
  await hoja.getByRole('region', { name: 'Cuenta Deportistas' }).getByLabel('Adjuntar comprobante').setInputFiles(archivo('admin.png'));
  await hoja.getByRole('button', { name: 'Enviar a Tesorería' }).click();
  await expect(page.getByText('Tesorería ha recibido tu comprobante. Será validado', { exact: false })).toBeVisible({ timeout: 15000 });

  const { rows } = await pool.query(
    "SELECT rut_pagos, estado_pago, comprobante_url FROM pagos_mensualidades WHERE rut_jugador = $1 AND meses_correspondientes = 'feb-2026'",
    [JUGADORES.hijoSocio.rut],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ rut_pagos: CUENTAS.socio_apoderado.rut, estado_pago: 'pendiente' });
  expect(rows[0].comprobante_url).toMatch(/^\/api\/logo-assets\/file\/comprobante-/);
  // Queda en revisión al tiro (sin recargar), así no se puede enviar dos veces.
  await page.getByRole('button', { name: 'Entendido, volver' }).click();
  await expect(feb).toHaveAttribute('aria-label', /^Febrero: comprobante en revisión/);
  await page.getByRole('tab', { name: /Validar pagos/ }).click();
  await expect(page.locator('.validar-envio', { hasText: 'feb-2026' })).toHaveCount(1);
});

test('Tesorería valida los pagos migrados de la página de una vez y sin avisar a la familia', async ({ page, request }) => {
  const ids = [];
  for (const m of ['sep-2026', 'oct-2026', 'nov-2026']) {
    const { rows: [pago] } = await pool.query(
      `INSERT INTO pagos_mensualidades (rut_jugador, rut_pagos, concepto_pago, cantidad_meses_pagados, meses_correspondientes, monto_total_pagado, estado_pago, notas_tesoreria)
       VALUES ($1, $2, 'Mensualidad', 1, $3, 30000, 'pendiente', 'Migrado desde HOJA | Legacy ID: 9901') RETURNING id`,
      [JUGADORES.pupilo.rut, CUENTAS.apoderado.rut, m],
    );
    ids.push(pago.id);
  }
  // Si al editar uno se borra la nota de la migración, la marca vuelve y sigue siendo registro antiguo.
  const { token } = await (await request.post(`${API}/auth/login`, { data: { rut: CUENTAS.admin.rut, password: PASSWORD_PRUEBA } })).json();
  const editado = await request.put(`${API}/pagos-mensualidades/${ids[1]}`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { rut_jugador: JUGADORES.pupilo.rut, rut_pagos: CUENTAS.apoderado.rut, concepto_pago: 'Mensualidad', cantidad_meses_pagados: 1, meses_correspondientes: 'oct-2026', monto_total_pagado: 30000, notas_tesoreria: 'Revisado con la planilla' },
  });
  expect((await editado.json()).notas_tesoreria).toBe('Migrado desde HOJA | Legacy ID: 9901 | Revisado con la planilla');
  await irAValidarPagos(page);
  await page.getByRole('tab', { name: /Validar pagos/ }).click();
  await expect(page.getByText('Pagos migrados pendientes de revisión (3)')).toBeVisible({ timeout: 10000 });
  // Uno no corresponde: se rechaza en su fila; el resto se aprueba de una vez.
  await page.locator('div.card', { hasText: 'sep-2026' }).last().getByTitle('Rechazar').click();
  await expect(page.getByText('Pagos migrados pendientes de revisión (2)')).toBeVisible({ timeout: 10000 });
  // El número del botón protege de aprobar pagos que no se ven en la página.
  await page.getByRole('button', { name: 'Aprobar los 2 de esta página' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Aprobar los 2' }).click();
  await expect(page.getByText('No hay pagos migrados pendientes.')).toBeVisible({ timeout: 10000 });
  const { rows } = await pool.query('SELECT meses_correspondientes, estado_pago FROM pagos_mensualidades WHERE id = ANY($1)', [ids]);
  expect(Object.fromEntries(rows.map((r) => [r.meses_correspondientes, r.estado_pago]))).toEqual({ 'sep-2026': 'rechazado', 'oct-2026': 'aprobado', 'nov-2026': 'aprobado' });
  // Registros antiguos: ni el rechazo de a uno ni la aprobación en lote avisan a la familia.
  const avisos = await pool.query("SELECT count(*)::int AS n FROM notificaciones_app WHERE referencia_tipo = 'pago' AND referencia_id::text = ANY($1::text[])", [ids.map(String)]);
  expect(avisos.rows[0].n).toBe(0);
});

test('Tesorería edita un pago migrado sin marcar mes: queda en su mes, con su monto y como registro antiguo', async ({ page }) => {
  const { rows: [pago] } = await pool.query(
    `INSERT INTO pagos_mensualidades (rut_jugador, rut_pagos, concepto_pago, cantidad_meses_pagados, meses_correspondientes, monto_total_pagado, estado_pago, notas_tesoreria)
     VALUES ($1, $2, 'Mensualidad', 1, 'ago-2025', 27000, 'pendiente', 'Migrado desde HOJA | Legacy ID: 9902') RETURNING id`,
    [JUGADORES.pupilo.rut, CUENTAS.apoderado.rut],
  );
  await irAValidarPagos(page);
  await page.getByRole('tab', { name: /Validar pagos/ }).click();
  await expect(page.getByText('Pagos migrados pendientes de revisión (1)')).toBeVisible({ timeout: 10000 });
  await page.locator('div.card', { hasText: 'ago-2025' }).last().getByTitle('Editar').click();
  await expect(page.getByText('Este pago es de ago-2025.')).toBeVisible();
  // Reemplaza la nota entera (se lleva la marca de la migración) y guarda sin tocar los meses.
  await page.getByPlaceholder('Notas adicionales...').fill('Revisado con la planilla');
  await page.getByRole('button', { name: 'Guardar Pago' }).click();
  await expect(page.getByText('Pago actualizado exitosamente').first()).toBeVisible();
  await expect(page.locator('div.card', { hasText: 'Revisado con la planilla' })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('Pagos migrados pendientes de revisión (1)')).toBeVisible();
  const { rows: [guardado] } = await pool.query('SELECT meses_correspondientes, monto_total_pagado, rut_pagos, estado_pago, notas_tesoreria FROM pagos_mensualidades WHERE id = $1', [pago.id]);
  expect(guardado).toMatchObject({ meses_correspondientes: 'ago-2025', rut_pagos: CUENTAS.apoderado.rut, estado_pago: 'pendiente', notas_tesoreria: 'Migrado desde HOJA | Legacy ID: 9902 | Revisado con la planilla' });
  expect(Number(guardado.monto_total_pagado)).toBe(27000);
});
