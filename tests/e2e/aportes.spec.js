// Conócenos → Donar: formulario público (donación con comprobante / auspicio),
// aviso a admin, gestión en Panel → Donaciones y auspicios y agradecimientos.
import { test, expect } from '@playwright/test';
import { CUENTAS, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion } from './fixtures/cuentasPrueba.js';

const DONANTE = 'E2E DONANTE VISIBLE';
const ANONIMO = 'E2E DONANTE ANONIMO';
const EMPRESA = 'E2E Panadería Auspicio';
let pool;
const borrarAportes = () => pool.query("DELETE FROM aportes WHERE nombre LIKE 'E2E%'").catch(() => {});
test.beforeAll(async () => { pool = crearPool(); await crearDatosPrueba(pool); await borrarAportes(); });
test.afterAll(async () => {
  await borrarAportes();
  await pool.query("DELETE FROM notificaciones_app WHERE tipo = 'aporte' AND cuerpo LIKE '%E2E%'");
  await limpiarDatosPrueba(pool);
  await pool.end();
});

const abrirFormulario = async (page) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Conócenos' }).click();
  await page.getByRole('button', { name: 'Donaciones y auspicios' }).click();
  await expect(page.getByRole('dialog', { name: 'Donaciones y auspicios' })).toBeVisible();
};

test('donación con comprobante, anónima y auspicio llegan al Panel; solo suma lo confirmado', async ({ page }) => {
  // Donación con nombre visible y comprobante.
  await abrirFormulario(page);
  await page.getByRole('textbox', { name: 'Tu nombre' }).fill(DONANTE);
  await page.getByRole('textbox', { name: 'Correo' }).fill('donante@test.local');
  await page.getByLabel('Monto donado (opcional)').fill('25000');
  await page.getByLabel(/Comprobante de transferencia/).setInputFiles({ name: 'comprobante.png', mimeType: 'image/png', buffer: Buffer.from('89504e470d0a1a0a', 'hex') });
  await page.getByLabel(/Leí y acepto/).check();
  await page.getByRole('button', { name: 'Enviar donación' }).click();
  await expect(page.getByText('¡Muchas gracias!')).toBeVisible();

  // Donación anónima, sin correo pero con teléfono.
  await abrirFormulario(page);
  await page.getByRole('textbox', { name: 'Tu nombre' }).fill(ANONIMO);
  await page.getByRole('textbox', { name: 'Teléfono' }).fill('912345678');
  await page.getByLabel('Monto donado (opcional)').fill('10000');
  await page.getByText('Anónima', { exact: true }).click();
  await page.getByLabel(/Leí y acepto/).check();
  await page.getByRole('button', { name: 'Enviar donación' }).click();
  await expect(page.getByText('¡Muchas gracias!')).toBeVisible();

  // Auspicio: exige descripción.
  await abrirFormulario(page);
  await page.getByRole('radio', { name: 'Auspiciar' }).click();
  await page.getByLabel('Nombre de contacto').fill('E2E Contacto Auspicio');
  await page.getByLabel('Empresa o marca').fill(EMPRESA);
  await page.getByRole('textbox', { name: 'Correo' }).fill('auspicio@test.local');
  await page.getByLabel('¿Qué te gustaría auspiciar?').fill('Camisetas de la Sub-13');
  await page.getByLabel(/Leí y acepto/).check();
  await page.getByRole('button', { name: 'Quiero auspiciar' }).click();
  await expect(page.getByText(/te contactará para conversar el auspicio/)).toBeVisible();

  const filas = (await pool.query("SELECT nombre, anonimo, comprobante IS NOT NULL AS comp, estado FROM aportes WHERE nombre LIKE 'E2E%' ORDER BY id")).rows;
  expect(filas).toEqual([
    { nombre: DONANTE, anonimo: false, comp: true, estado: 'nuevo' },
    { nombre: ANONIMO, anonimo: true, comp: false, estado: 'nuevo' },
    { nombre: 'E2E Contacto Auspicio', anonimo: false, comp: false, estado: 'nuevo' },
  ]);
  const avisos = await pool.query("SELECT 1 FROM notificaciones_app WHERE tipo = 'aporte' AND rut_destinatario = $1", [CUENTAS.admin.rut]);
  expect(avisos.rowCount).toBe(3);

  // Panel: nada sumado hasta confirmar.
  await iniciarSesion(page, CUENTAS.admin.rut);
  await page.locator('.pn-item', { hasText: 'Donaciones y auspicios' }).click();
  await expect(page.getByRole('heading', { name: 'Donaciones y auspicios' })).toBeVisible();
  const donado = page.locator('.ap-total.verde strong');
  const antes = Number((await donado.innerText()).replace(/\D/g, ''));
  const tarjeta = (nombre) => page.locator('.ap-item', { hasText: nombre });
  await expect(tarjeta(DONANTE).getByRole('button', { name: 'Ver comprobante' })).toBeVisible();
  await expect(tarjeta(ANONIMO).getByText(/Pidió que sea anónima/)).toBeVisible();
  await tarjeta(DONANTE).getByRole('button', { name: 'Confirmar' }).click();
  await tarjeta(ANONIMO).getByRole('button', { name: 'Confirmar' }).click();
  await expect(donado).toHaveText(`$${(antes + 35000).toLocaleString('es-CL')}`);
  await tarjeta(EMPRESA).getByRole('button', { name: 'Confirmar' }).click();

  // Agradecimientos públicos: el anónimo nunca aparece.
  const gracias = await (await page.request.get('http://localhost:3000/api/aportes/agradecimientos')).json();
  const nombres = gracias.map((g) => g.nombre);
  expect(nombres).toContain(DONANTE);
  expect(nombres).toContain(EMPRESA);
  expect(nombres).not.toContain(ANONIMO);
});

test('la lista de aportes no es pública', async ({ request }) => {
  expect((await request.get('http://localhost:3000/api/aportes')).status()).toBe(401);
  expect((await request.get('http://localhost:3000/api/aportes/1/comprobante')).status()).toBe(401);
});
