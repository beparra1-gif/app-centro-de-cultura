// src/api/client.js
// Cliente HTTP para conectar con el backend

const resolveApiBaseUrl = () => {
  const envUrl = String(import.meta.env.VITE_API_URL || '').trim();
  if (envUrl) return envUrl.replace(/\/$/, '');

  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return 'http://localhost:3000/api';
    }
  }

  return '/api';
};

const API_BASE_URL = resolveApiBaseUrl();
export const API_BASE_URL_CONFIG = API_BASE_URL;

// Token de sesión (JWT) — App.jsx lo setea tras login y lo restaura al
// rehidratar la sesión guardada; se envía como Authorization en cada llamada.
let authToken = null;
export const setAuthToken = (token) => {
  authToken = token || null;
};
export const getAuthToken = () => authToken;

// App.jsx registra un handler para reaccionar a una sesión vencida/ inválida
// (401) en cualquier llamada, sin que cada componente tenga que chequearlo.
let onUnauthorized = null;
export const setUnauthorizedHandler = (handler) => {
  onUnauthorized = typeof handler === 'function' ? handler : null;
};

let onCambioClaveRequerido = null;
export const setCambioClaveRequeridoHandler = (handler) => {
  onCambioClaveRequerido = typeof handler === 'function' ? handler : null;
};

// Login y change-password devuelven 401 como respuesta de negocio normal
// (credenciales/clave actual incorrecta), no como sesión vencida — no deben
// disparar el logout automático.
const AUTH_ENDPOINTS_SIN_AUTOLOGOUT = ['/auth/login', '/auth/change-password', '/auth/solicitar-codigo', '/auth/canjear-codigo'];
// Rutas de sistema que validan ADMIN_SYNC_TOKEN (no la sesión): su 401 es "token de sistema incorrecto".
const RUTAS_TOKEN_SISTEMA = ['/admin/sync-sheets', '/admin/ops-status', '/admin/backup-', '/admin/data-quality', '/admin/jugadores-rut-conflicts', '/admin/backfill-rut-apoderado'];

const apiFetch = async (url, options = {}) => {
  const teniaToken = Boolean(authToken);
  const headers = { ...(options.headers || {}) };
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }
  const response = await fetch(url, { ...options, headers });

  // Solo forzar logout si había un token real que el servidor rechazó
  // (sesión vencida/inválida). Roles sin token propio (visita/demo local)
  // reciben 401 esperado en endpoints protegidos y no deben ser expulsados.
  const esEndpointAuth = [...AUTH_ENDPOINTS_SIN_AUTOLOGOUT, ...RUTAS_TOKEN_SISTEMA].some((path) => url.includes(path));
  if (response.status === 401 && teniaToken && !esEndpointAuth && onUnauthorized) {
    onUnauthorized();
  }

  // El backend responde 403 + este header cuando la cuenta tiene forzar_clave
  // activo (ej. un admin reseteó la clave con la sesión ya abierta).
  if (response.status === 403 && teniaToken && onCambioClaveRequerido
    && response.headers.get('X-Requiere-Cambio-Clave') === '1') {
    onCambioClaveRequerido();
  }

  return response;
};

const normalizarRut = (rut = '') => String(rut).replace(/\./g, '').replace(/-/g, '').trim().toUpperCase();

const construirHeadersActor = (actor = null) => {
  const headers = {};
  const id = actor?.id;
  const rol = String(actor?.rol || actor?.perfil_principal || '').trim().toLowerCase();
  const rut = normalizarRut(actor?.rut || '');

  if (id != null && String(id).trim() !== '') {
    headers['x-user-id'] = String(id).trim();
  }
  if (rol) {
    headers['x-user-role'] = rol;
  }
  if (rut) {
    headers['x-user-rut'] = rut;
  }

  return headers;
};

// Funciones auxiliares
const handleResponse = async (response) => {
  if (!response.ok) {
    let message = 'Error en la solicitud';
    let datos = null;
    try {
      datos = await response.json();
      message = datos.error || datos.message || message;
    } catch {
      message = `Error ${response.status}: ${response.statusText || 'Respuesta no válida'}`;
    }

    // code/status/datos permiten reaccionar a errores de negocio puntuales
    // (ej. USAR_CODIGO_CORREO en el login) sin parsear el mensaje.
    throw Object.assign(new Error(message), { status: response.status, code: datos?.code, datos });
  }
  return response.json();
};

// ========== COMUNICACIONES ==========

export const comunicacionesAPI = {
  // Obtener todas
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/comunicaciones`);
    return handleResponse(response);
  },

  // Obtener una
  getById: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/comunicaciones/${id}`);
    return handleResponse(response);
  },

  // Una reacción por persona: repetir la misma la quita, otra la reemplaza.
  reaccionar: async (id, tipo) => {
    const response = await apiFetch(`${API_BASE_URL}/comunicaciones/${id}/reaccion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tipo }),
    });
    return handleResponse(response);
  },

  // Crear
  create: async (data) => {
    const response = await apiFetch(`${API_BASE_URL}/comunicaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return handleResponse(response);
  },

  // Sube un archivo de video para el cuerpo de una comunicación (distinto
  // de pegar un link de YouTube/Vimeo) — devuelve { id, url }, la
  // comunicación en sí se crea aparte con create() como con imagen.
  subirVideo: async (formData, { onProgress } = {}) => {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_BASE_URL}/comunicaciones/video`);
      if (authToken) {
        xhr.setRequestHeader('Authorization', `Bearer ${authToken}`);
      }

      if (typeof onProgress === 'function') {
        xhr.upload.onprogress = (event) => {
          if (!event.lengthComputable) return;
          const porcentaje = Math.round((event.loaded / event.total) * 100);
          onProgress(Math.max(0, Math.min(100, porcentaje)));
        };
      }

      xhr.onload = () => {
        let payload;
        try {
          payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
        } catch {
          payload = null;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(payload || {});
          return;
        }
        reject(new Error(payload?.error || payload?.message || `Error ${xhr.status}: ${xhr.statusText || 'Respuesta no válida'}`));
      };
      xhr.onerror = () => reject(new Error('Error de red al subir el video.'));
      xhr.onabort = () => reject(new Error('La subida del video fue cancelada.'));
      xhr.send(formData);
    });
  },

  // Actualizar
  update: async (id, data) => {
    const response = await apiFetch(`${API_BASE_URL}/comunicaciones/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return handleResponse(response);
  },

  // Eliminar
  delete: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/comunicaciones/${id}`, {
      method: 'DELETE'
    });
    return handleResponse(response);
  }
};

// ========== COMENTARIOS ==========

export const comentariosAPI = {
  // Obtener comentarios de una comunicación
  getByComId: async (comId) => {
    const response = await apiFetch(`${API_BASE_URL}/comunicaciones/${comId}/comentarios`);
    return handleResponse(response);
  },

  // Crear comentario
  create: async (comId, data) => {
    const response = await apiFetch(`${API_BASE_URL}/comunicaciones/${comId}/comentarios`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return handleResponse(response);
  },

  // Like
  like: async (comentId) => {
    const response = await apiFetch(`${API_BASE_URL}/comentarios/${comentId}/like`, {
      method: 'PUT'
    });
    return handleResponse(response);
  }
};

// ========== PAGOS ==========

export const pagosAPI = {
  // Obtener todos
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/pagos`);
    return handleResponse(response);
  },

  // Obtener por usuario
  getByUsuario: async (usuarioId) => {
    const response = await apiFetch(`${API_BASE_URL}/pagos/usuario/${usuarioId}`);
    return handleResponse(response);
  },

  // Crear
  create: async (data) => {
    const response = await apiFetch(`${API_BASE_URL}/pagos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return handleResponse(response);
  },

  // Validar (admin)
  validar: async (pagoId, estado) => {
    const response = await apiFetch(`${API_BASE_URL}/pagos/${pagoId}/validar`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ estado })
    });
    return handleResponse(response);
  }
};

// ========== USUARIOS ==========

export const usuariosAPI = {
  // Obtener todos
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/usuarios`);
    return handleResponse(response);
  },

  // Obtener uno
  getById: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/usuarios/${id}`);
    return handleResponse(response);
  },

  // Crear
  create: async (data) => {
    const response = await apiFetch(`${API_BASE_URL}/usuarios`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return handleResponse(response);
  }
};

// ========== AUTH ==========

export const authAPI = {
  // El auto-aprovisionamiento de cuentas jugador con clave '12345' ya lo
  // resuelve el propio backend dentro de POST /api/auth/login
  // (provisionarCuentaJugadorSiCorresponde en server.js) — no se necesita
  // reintento ni fallback aquí.
  login: async (rut, password) => {
    const payload = { rut, password };
    const response = await apiFetch(`${API_BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return handleResponse(response);
  },

  // ¿El club envía códigos por correo (SMTP configurado)? Si no, el código
  // de activación se pide por WhatsApp. Ante cualquier error: false.
  codigosPorCorreo: async () => {
    try {
      const response = await apiFetch(`${API_BASE_URL}/health`);
      const datos = await handleResponse(response);
      return datos?.codigosPorCorreo === true;
    } catch {
      return false;
    }
  },

  // Código de acceso por correo (primer ingreso / olvidé mi contraseña).
  solicitarCodigo: async (rut) => {
    const response = await apiFetch(`${API_BASE_URL}/auth/solicitar-codigo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rut })
    });
    return handleResponse(response);
  },

  canjearCodigo: async ({ rut, codigo, nuevaClave }) => {
    const response = await apiFetch(`${API_BASE_URL}/auth/canjear-codigo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rut, codigo, nuevaClave })
    });
    return handleResponse(response);
  },

  changePassword: async ({ rut, currentPassword, newPassword }) => {
    const response = await apiFetch(`${API_BASE_URL}/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rut, currentPassword, newPassword })
    });
    return handleResponse(response);
  }
};

// ========== CONSENTIMIENTO DE DATOS ==========

export const consentimientoAPI = {
  // { tramo: 'adulto'|'adolescente16'|'adolescente14'|'nino', edad, version_aceptada }
  estado: async () => {
    const response = await apiFetch(`${API_BASE_URL}/consentimiento/estado`);
    return handleResponse(response);
  },

  aceptar: async ({ version, acepta_tratamiento, acepta_datos_salud, autoriza_imagen, declara_lectura }) => {
    const response = await apiFetch(`${API_BASE_URL}/consentimiento`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version, acepta_tratamiento, acepta_datos_salud, autoriza_imagen, declara_lectura })
    });
    return handleResponse(response);
  },
};

// ========== CUENTAS ==========

export const cuentasAPI = {
  // Obtener todas
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/cuentas`);
    return handleResponse(response);
  },

  // Familia vinculada (ej. ambos padres): ven y pagan a los pupilos de la otra cuenta.
  vincularFamilia: async (rut, rutOtraCuenta) => {
    const response = await apiFetch(`${API_BASE_URL}/cuentas/${encodeURIComponent(rut)}/familia`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rut_otra_cuenta: rutOtraCuenta }),
    });
    return handleResponse(response);
  },
  desvincularFamilia: async (rut) => {
    const response = await apiFetch(`${API_BASE_URL}/cuentas/${encodeURIComponent(rut)}/familia`, { method: 'DELETE' });
    return handleResponse(response);
  },

  // Obtener incompletas
  getIncompletas: async () => {
    const response = await apiFetch(`${API_BASE_URL}/cuentas/incompletas`);
    return handleResponse(response);
  },

  // Obtener por ID
  getById: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/cuentas/${id}`);
    return handleResponse(response);
  },

  // Primer ingreso: registrar y verificar el correo propio con un código.
  solicitarVerificacionCorreo: async (correo) => {
    const response = await apiFetch(`${API_BASE_URL}/cuentas/propia/correo/solicitar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ correo })
    });
    return handleResponse(response);
  },

  confirmarCorreo: async (codigo) => {
    const response = await apiFetch(`${API_BASE_URL}/cuentas/propia/correo/confirmar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo })
    });
    return handleResponse(response);
  },

  // Admin: cuentas activas sin clave propia (Altas y bajas -> Cuentas sin activar).
  sinActivar: async () => handleResponse(await apiFetch(`${API_BASE_URL}/admin/cuentas/sin-activar`)),

  // Admin: código de activación para entregar por WhatsApp o en persona.
  generarCodigoActivacion: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/admin/cuentas/${id}/codigo-activacion`, { method: 'POST' });
    return handleResponse(response);
  },

  // Crear
  create: async (data) => {
    const payload = { ...data };
    if (Object.prototype.hasOwnProperty.call(payload, 'logo_url')) {
      delete payload.logo_url;
    }
    const response = await apiFetch(`${API_BASE_URL}/cuentas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return handleResponse(response);
  },

  // Actualizar
  update: async (id, data) => {
    const payload = { ...data };
    if (Object.prototype.hasOwnProperty.call(payload, 'logo_url')) {
      delete payload.logo_url;
    }
    const response = await apiFetch(`${API_BASE_URL}/cuentas/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return handleResponse(response);
  },

  // Eliminar definitivamente (solo super admin)
  delete: async (id, actor = null) => {
    const response = await apiFetch(`${API_BASE_URL}/cuentas/${id}`, {
      method: 'DELETE',
      headers: {
        ...construirHeadersActor(actor),
      },
    });
    return handleResponse(response);
  },

  getPerfilMismatch: async () => {
    const response = await apiFetch(`${API_BASE_URL}/admin/cuentas-perfil-mismatch`);
    return handleResponse(response);
  },

  reconciliarPerfilMismatch: async () => {
    const response = await apiFetch(`${API_BASE_URL}/admin/cuentas-perfil-mismatch/reconciliar`, { method: 'POST' });
    return handleResponse(response);
  },
};

// Utilitario de validación RUT chileno para formularios del frontend
export const validarRutChileno = (rut = '') => {
  const limpio = String(rut).replace(/\./g, '').replace(/-/g, '').trim().toUpperCase();
  if (!/^\d{7,8}[0-9K]$/.test(limpio)) return false;

  const cuerpo = limpio.slice(0, -1);
  const dv = limpio.slice(-1);

  let suma = 0;
  let multiplo = 2;
  for (let i = cuerpo.length - 1; i >= 0; i -= 1) {
    suma += Number(cuerpo[i]) * multiplo;
    multiplo = multiplo === 7 ? 2 : multiplo + 1;
  }

  const resto = 11 - (suma % 11);
  const esperado = resto === 11 ? '0' : resto === 10 ? 'K' : String(resto);
  return dv === esperado;
};

// ========== WHATSAPP ==========

export const whatsappAPI = {
  // Obtener contactos
  getContactos: async () => {
    const response = await apiFetch(`${API_BASE_URL}/whatsapp/contactos`);
    return handleResponse(response);
  },

  // Agregar contacto
  agregarContacto: async (nombre, numero) => {
    const response = await apiFetch(`${API_BASE_URL}/whatsapp/contactos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nombre, numero })
    });
    return handleResponse(response);
  },

  // Eliminar contacto
  eliminarContacto: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/whatsapp/contactos/${id}`, {
      method: 'DELETE'
    });
    return handleResponse(response);
  },

  // Enviar mensaje
  enviarMensaje: async (numero, mensaje, tipo) => {
    const response = await apiFetch(`${API_BASE_URL}/whatsapp/enviar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ numero, mensaje, tipo })
    });
    return handleResponse(response);
  }
};

// ========== REPORTES ==========

export const reportesAPI = {
  // Engagement
  getEngagement: async () => {
    const response = await apiFetch(`${API_BASE_URL}/reportes/engagement`);
    return handleResponse(response);
  },

  // Top comunicaciones
  getTopComunicaciones: async () => {
    const response = await apiFetch(`${API_BASE_URL}/reportes/top-comunicaciones`);
    return handleResponse(response);
  }
};

// ========== ENCUESTAS ==========

export const encuestasAPI = {
  // Obtener todas
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/encuestas`);
    return handleResponse(response);
  },

  // Crear
  create: async (pregunta, opciones) => {
    const response = await apiFetch(`${API_BASE_URL}/encuestas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pregunta, opciones })
    });
    return handleResponse(response);
  },

  // Votar
  votar: async (encuestaId, opcion) => {
    const response = await apiFetch(`${API_BASE_URL}/encuestas/${encuestaId}/votar`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ opcion })
    });
    return handleResponse(response);
  }
};

// ========== HEALTH CHECK ==========

export const healthCheck = async () => {
  try {
    const response = await apiFetch(`${API_BASE_URL}/health`);
    return response.ok;
  } catch {
    return false;
  }
};

export const adminAPI = {
  getSyncStatus: async (token) => {
    const response = await apiFetch(`${API_BASE_URL}/admin/sync-sheets/status`, {
      headers: {
        'x-sync-token': token,
      },
    });
    return handleResponse(response);
  },

  getOpsStatus: async (token) => {
    const response = await apiFetch(`${API_BASE_URL}/admin/ops-status`, {
      headers: {
        'x-sync-token': token,
      },
    });
    return handleResponse(response);
  },

  getBackupStatus: async (token) => {
    const response = await apiFetch(`${API_BASE_URL}/admin/backup-status`, {
      headers: {
        'x-sync-token': token,
      },
    });
    return handleResponse(response);
  },

  runBackupNow: async (token) => {
    const response = await apiFetch(`${API_BASE_URL}/admin/backup-run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sync-token': token,
      },
    });
    return handleResponse(response);
  },

  syncSheets: async (token) => {
    const response = await apiFetch(`${API_BASE_URL}/admin/sync-sheets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sync-token': token,
      },
    });
    return handleResponse(response);
  },

  exportSheets: async (token) => {
    const response = await apiFetch(`${API_BASE_URL}/admin/sync-sheets/export`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sync-token': token,
      },
    });
    return handleResponse(response);
  },

  getDataQualityDetails: async (token) => {
    const response = await apiFetch(`${API_BASE_URL}/admin/data-quality/details`, {
      headers: {
        'x-sync-token': token,
      },
    });
    return handleResponse(response);
  },

  getJugadoresRutConflicts: async (token) => {
    const response = await apiFetch(`${API_BASE_URL}/admin/jugadores-rut-conflicts`, {
      headers: {
        'x-sync-token': token,
      },
    });
    return handleResponse(response);
  },

  resolveJugadoresRutConflict: async (token, payload) => {
    const response = await apiFetch(`${API_BASE_URL}/admin/jugadores-rut-conflicts/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sync-token': token,
      },
      body: JSON.stringify(payload),
    });
    return handleResponse(response);
  }
};

// ========== JUGADORES (FASE 1) ==========

export const jugadoresAPI = {
  // Importar jugadores + apoderados desde filas pegadas (solo super admin):
  // sin aplicar solo revisa; con aplicar envía el resumen revisado.
  importarPlanilla: async ({ texto, rama, aplicar = false, resumen }) => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores/importar-planilla`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texto, rama, aplicar, resumen }),
    });
    return handleResponse(response);
  },

  // Obtener todos
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores`);
    return handleResponse(response);
  },

  // Obtener por RUT
  getByRut: async (rut) => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores/${rut}`);
    return handleResponse(response);
  },

  // Crear
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },

  // Actualizar por RUT
  update: async (rut, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores/${rut}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },

  // Marca/desmarca al deportista como autogestionable (puede pagar su
  // propia cuota) — crea su cuenta propia si todavía no existía.
  setAutogestionable: async (rut, activo) => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores/${rut}/autogestionable`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ activo }),
    });
    return handleResponse(response);
  },

  // Eliminar definitivamente (solo super admin)
  delete: async (rut, actor = null) => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores/${rut}`, {
      method: 'DELETE',
      headers: {
        ...construirHeadersActor(actor),
      },
    });
    return handleResponse(response);
  },

  // Foto para la tarjeta coleccionable (apoderado dueño del jugador, o admin)
  subirFoto: async (rut, formData) => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores/${rut}/foto`, {
      method: 'POST',
      body: formData,
    });
    return handleResponse(response);
  },

  // Foto SOLO para la tarjeta coleccionable (foto_tarjeta_coleccion), separada
  // de subirFoto (foto de perfil general) a pedido explicito del usuario.
  subirFotoTarjeta: async (rut, formData) => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores/${rut}/foto-tarjeta`, {
      method: 'POST',
      body: formData,
    });
    return handleResponse(response);
  },

  // Álbum de tarjetas coleccionadas (escaneadas del QR de colección de otros jugadores)
  getColeccion: async (rut) => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores/${rut}/coleccion`);
    return handleResponse(response);
  },

  agregarAColeccion: async (rut, rutObjetivo) => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores/${rut}/coleccion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rut_objetivo: rutObjetivo }),
    });
    return handleResponse(response);
  },

  // Ausencia por tipo (vacaciones, lesion, licencia) con período obligatorio;
  // archivos opcionales { certificado, indicaciones, licencia } (foto o PDF).
  reportarAusencia: async (rut, datos, archivos = {}) => {
    const formData = new FormData();
    Object.entries(datos).forEach(([campo, valor]) => { if (valor) formData.append(campo, valor); });
    Object.entries(archivos).forEach(([campo, archivo]) => { if (archivo) formData.append(campo, archivo); });
    const response = await apiFetch(`${API_BASE_URL}/jugadores/${rut}/ausencias`, { method: 'POST', body: formData });
    return handleResponse(response);
  },

  getAusencias: async (rut) => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores/${rut}/ausencias`);
    return handleResponse(response);
  },
};

export const ausenciasAPI = {
  getActivas: async () => {
    const response = await apiFetch(`${API_BASE_URL}/ausencias/activas`);
    return handleResponse(response);
  },
  confirmarRegreso: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/ausencias/${id}/confirmar-regreso`, { method: 'POST' });
    return handleResponse(response);
  },
  cancelar: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/ausencias/${id}`, { method: 'DELETE' });
    return handleResponse(response);
  },
  // clase: certificado | indicaciones | alta | licencia.
  subirDocumento: async (rut, id, clase, archivo) => {
    const formData = new FormData();
    formData.append('clase', clase);
    formData.append('archivo', archivo);
    const response = await apiFetch(`${API_BASE_URL}/jugadores/${rut}/ausencias/${id}/documentos`, { method: 'POST', body: formData });
    return handleResponse(response);
  },
  // Datos de salud: se bajan con sesión como blob, nunca por URL pública.
  documento: async (rut, id, docId) => {
    const r = await apiFetch(`${API_BASE_URL}/jugadores/${rut}/ausencias/${id}/documentos/${docId}`);
    if (!r.ok) throw new Error('No se pudo abrir el documento.');
    return r.blob();
  },
};

// ========== AVISOS NATIVOS (Web Push) ==========

export const pushAPI = {
  clavePublica: async () => handleResponse(await fetch(`${API_BASE_URL}/push/clave-publica`)),
  suscribir: async (suscripcion) => handleResponse(await apiFetch(`${API_BASE_URL}/push/suscribir`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ suscripcion }),
  })),
};

// ========== CERTIFICADOS DEL CLUB (apoderado solicita, admin emite) ==========

const postJson = async (url, datos) => handleResponse(await apiFetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(datos || {}),
}));

export const certificadosAPI = {
  listar: async (estado) => handleResponse(await apiFetch(`${API_BASE_URL}/certificados${estado ? `?estado=${encodeURIComponent(estado)}` : ''}`)),
  solicitar: (datos) => postJson(`${API_BASE_URL}/certificados`, datos),
  emitir: (id, cambios) => postJson(`${API_BASE_URL}/certificados/${id}/emitir`, cambios),
  rechazar: (id, motivo) => postJson(`${API_BASE_URL}/certificados/${id}/rechazar`, { motivo }),
  anular: (id, motivo) => postJson(`${API_BASE_URL}/certificados/${id}/anular`, { motivo }),
  recursos: async (id) => handleResponse(await apiFetch(`${API_BASE_URL}/certificados/${id}/recursos`)),
  verificar: async (codigo) => {
    const response = await fetch(`${API_BASE_URL}/certificados/verificar/${encodeURIComponent(codigo)}`);
    return response.json().catch(() => ({ valido: false, error: 'No se pudo verificar.' }));
  },
  estadoRecursos: async () => handleResponse(await apiFetch(`${API_BASE_URL}/certificados-recursos`)),
  subirRecurso: async (clave, archivo) => {
    const formData = new FormData();
    formData.append('archivo', archivo);
    return handleResponse(await apiFetch(`${API_BASE_URL}/certificados-recursos/${clave}`, { method: 'PUT', body: formData }));
  },
};

// ========== SOLICITUDES DE INCORPORACIÓN (staff propone, admin aprueba) ==========

export const solicitudesJugadorAPI = {
  listar: async (estado) => {
    const response = await apiFetch(`${API_BASE_URL}/solicitudes-jugador${estado ? `?estado=${encodeURIComponent(estado)}` : ''}`);
    return handleResponse(response);
  },
  crear: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/solicitudes-jugador`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos),
    });
    return handleResponse(response);
  },
  resolver: async (id, { aprobar, motivo, datos }) => {
    const response = await apiFetch(`${API_BASE_URL}/solicitudes-jugador/${id}/resolver`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aprobar, motivo, datos }),
    });
    return handleResponse(response);
  },
};

// ========== SOLICITUDES DE ACCESO (portada sin sesión → admin aprueba) ==========

export const solicitudesAccesoAPI = {
  enviar: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/solicitudes-acceso`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos),
    });
    return handleResponse(response);
  },
  listar: async (estado = 'pendiente') => {
    const response = await apiFetch(`${API_BASE_URL}/solicitudes-acceso?estado=${encodeURIComponent(estado)}`);
    return handleResponse(response);
  },
  resolver: async (id, { aprobar, motivo, vincular }) => {
    const response = await apiFetch(`${API_BASE_URL}/solicitudes-acceso/${id}/resolver`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aprobar, motivo, vincular }),
    });
    return handleResponse(response);
  },
};

// ========== SOLICITUDES DE BAJA (staff pide, admin aprueba) ==========

export const solicitudesBajaAPI = {
  listar: async (estado) => {
    const response = await apiFetch(`${API_BASE_URL}/solicitudes-baja${estado ? `?estado=${encodeURIComponent(estado)}` : ''}`);
    return handleResponse(response);
  },
  crear: async ({ rut_jugador, motivo }) => {
    const response = await apiFetch(`${API_BASE_URL}/solicitudes-baja`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rut_jugador, motivo }),
    });
    return handleResponse(response);
  },
  resolver: async (id, { aprobar, motivo }) => {
    const response = await apiFetch(`${API_BASE_URL}/solicitudes-baja/${id}/resolver`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aprobar, motivo }),
    });
    return handleResponse(response);
  },
};

// ========== UTM VIGENTE (para la cuota socio, 0.3 UTM) ==========

export const utmAPI = {
  getVigente: async () => {
    const response = await apiFetch(`${API_BASE_URL}/utm-vigente`);
    return handleResponse(response);
  },
  getHistorico: async (anio) => {
    const response = await apiFetch(`${API_BASE_URL}/utm-historico?anio=${encodeURIComponent(anio)}`);
    return handleResponse(response);
  },
  recalcularHistorico: async (anio) => {
    const response = await apiFetch(`${API_BASE_URL}/admin/utm-historico/recalcular`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ anio }),
    });
    return handleResponse(response);
  },
  getCuentasConOverride: async () => {
    const response = await apiFetch(`${API_BASE_URL}/admin/cuentas-socio-override`);
    return handleResponse(response);
  },
  limpiarOverrideViejo: async () => {
    const response = await apiFetch(`${API_BASE_URL}/admin/cuentas-socio-override/limpiar`, { method: 'POST' });
    return handleResponse(response);
  },
};

// ========== PAGOS MENSUALIDADES (FASE 1) ==========

export const pagosMensualidadesAPI = {
  // Importar pagos 2026 desde la planilla de Tesorería (solo super admin):
  // revisar no cambia nada; aplicar recibe el resumen revisado.
  revisarImportacionPlanilla: async (url) => {
    const response = await apiFetch(`${API_BASE_URL}/pagos-mensualidades/importar-planilla?url=${encodeURIComponent(url)}`);
    return handleResponse(response);
  },
  obtenerImportacionAutomatica: async () => {
    const response = await apiFetch(`${API_BASE_URL}/pagos-mensualidades/importar-planilla/auto`);
    return handleResponse(response);
  },
  guardarImportacionAutomatica: async ({ url, activo }) => {
    const response = await apiFetch(`${API_BASE_URL}/pagos-mensualidades/importar-planilla/auto`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, activo }),
    });
    return handleResponse(response);
  },
  aplicarImportacionPlanilla: async ({ url, resumen }) => {
    const response = await apiFetch(`${API_BASE_URL}/pagos-mensualidades/importar-planilla`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, resumen }),
    });
    return handleResponse(response);
  },

  // Obtener todos
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/pagos-mensualidades`);
    return handleResponse(response);
  },

  // Obtener por ID
  getById: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/pagos-mensualidades/${id}`);
    return handleResponse(response);
  },

  // Crear
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/pagos-mensualidades`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },

  // Actualizar
  // Solo admin/super admin (el backend lo exige).
  eliminar: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/pagos-mensualidades/${id}`, { method: 'DELETE' });
    return handleResponse(response);
  },

  update: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/pagos-mensualidades/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },

  // Validar pago
  validar: async (id, estado) => {
    const response = await apiFetch(`${API_BASE_URL}/pagos-mensualidades/${id}/validar`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ estado_pago: estado })
    });
    return handleResponse(response);
  },

  // Todos los meses de un mismo comprobante de una vez (un solo aviso a la familia).
  validarLote: async (ids, estado) => {
    const response = await apiFetch(`${API_BASE_URL}/pagos-mensualidades/validar-lote`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, estado_pago: estado })
    });
    return handleResponse(response);
  }
};

// ========== BECAS (revisión mensual) ==========

export const becaAPI = {
  getRevisiones: async (mes) => {
    const response = await apiFetch(`${API_BASE_URL}/beca-revisiones?mes=${encodeURIComponent(mes)}`);
    return handleResponse(response);
  },
  confirmar: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/beca-revisiones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  getBecas: async () => {
    const response = await apiFetch(`${API_BASE_URL}/becas`);
    return handleResponse(response);
  },
  getHistorial: async (rut) => {
    const response = await apiFetch(`${API_BASE_URL}/becas/historial/${encodeURIComponent(rut)}`);
    return handleResponse(response);
  },
  otorgar: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/becas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== CONVOCATORIAS (FASE 1) ==========

export const convocatoriasAPI = {
  // Obtener todas
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/convocatorias`);
    return handleResponse(response);
  },

  // Crear
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/convocatorias`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== CITACIONES (persistencia real + RSVP) ==========

export const citacionesAPI = {
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/citaciones`);
    return handleResponse(response);
  },
  getById: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/citaciones/${id}`);
    return handleResponse(response);
  },
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/citaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  update: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/citaciones/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  delete: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/citaciones/${id}`, {
      method: 'DELETE',
    });
    return handleResponse(response);
  },
  agregarConvocado: async (citacionId, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/citaciones/${citacionId}/convocados`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  quitarConvocado: async (citacionId, rutJugador) => {
    const response = await apiFetch(`${API_BASE_URL}/citaciones/${citacionId}/convocados/${rutJugador}`, {
      method: 'DELETE',
    });
    return handleResponse(response);
  },
  // Banca → titular (reemplazo de quien se bajó).
  promoverDesdeBanca: async (citacionId, rutJugador) => {
    const response = await apiFetch(`${API_BASE_URL}/citaciones/${citacionId}/convocados/${rutJugador}/promover`, { method: 'POST' });
    return handleResponse(response);
  },
  // Enlace de WhatsApp de la citación (?partido=TOKEN): con sesión, dice si a
  // esta cuenta le corresponde ('gestion' | 'apoderado' | 'jugador') o 404.
  porEnlace: async (token) => handleResponse(await apiFetch(`${API_BASE_URL}/citaciones/por-enlace/${encodeURIComponent(token)}`)),
  resolverExcepcionMorosidad: async (citacionId, rutJugador, aprobar) => {
    const response = await apiFetch(`${API_BASE_URL}/citaciones/${citacionId}/convocados/${rutJugador}/resolver-excepcion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aprobar }),
    });
    return handleResponse(response);
  },
  marcarAsistencia: async (citacionId, rutJugador) => {
    const response = await apiFetch(`${API_BASE_URL}/citaciones/${citacionId}/convocados/${rutJugador}/asistencia`, {
      method: 'PATCH',
    });
    return handleResponse(response);
  },
  responder: async (citacionId, rutJugador, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/citaciones/${citacionId}/convocados/${rutJugador}/rsvp`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
};

// ========== NOTIFICACIONES APP (in-app, persistidas) ==========

// Respaldos de la base (Panel → Sistema → Respaldos, solo super admin).
export const respaldosAPI = {
  estado: async () => handleResponse(await apiFetch(`${API_BASE_URL}/admin/respaldos`)),
  configurar: async ({ retencionAplicar }) => handleResponse(await apiFetch(`${API_BASE_URL}/admin/respaldos`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ retencionAplicar }),
  })),
  ejecutar: async () => handleResponse(await apiFetch(`${API_BASE_URL}/admin/respaldos/ejecutar`, { method: 'POST' })),
};

// Cumpleaños del mes (widget del Muro): nombre, día, categoría y foto.
// Muro -> "Conoce a nuestro staff técnico".
export const staffTecnicoAPI = {
  listar: async () => handleResponse(await apiFetch(`${API_BASE_URL}/staff-tecnico`)),
};

export const cumpleanosAPI = {
  delMes: async (mes) => handleResponse(await apiFetch(`${API_BASE_URL}/cumpleanos?mes=${Number(mes)}`)),
};

// Errores de la app: el navegador los reporta (sin sesión también) y el
// admin los ve en Panel → Sistema → Errores recientes.
export const erroresAppAPI = {
  reportar: async (datos) => {
    try {
      await apiFetch(`${API_BASE_URL}/errores-app`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos),
      });
    } catch {
      // Reportar un error nunca debe provocar otro.
    }
  },
  listar: async () => handleResponse(await apiFetch(`${API_BASE_URL}/admin/errores-app`)),
  limpiar: async () => handleResponse(await apiFetch(`${API_BASE_URL}/admin/errores-app`, { method: 'DELETE' })),
};

// Historial de activaciones/desactivaciones (Usuarios y Cuentas → Altas y bajas).
export const historialEstadosAPI = {
  listar: async (desde) => handleResponse(await apiFetch(`${API_BASE_URL}/historial-estados${buildQuery(desde ? { desde } : {})}`)),
};

// Tarifas de mensualidad con historial (Tesorería → Tarifas).
export const configuracionAPI = {
  getTarifas: async () => {
    const response = await apiFetch(`${API_BASE_URL}/configuracion/tarifas`);
    return handleResponse(response);
  },
  getMatricula: async () => handleResponse(await apiFetch(`${API_BASE_URL}/configuracion/matricula`)),
  guardarMatricula: async (anio, valor) => handleResponse(await apiFetch(`${API_BASE_URL}/configuracion/matricula`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ anio, valor }),
  })),
  guardarTarifas: async (historial) => {
    const response = await apiFetch(`${API_BASE_URL}/configuracion/tarifas`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ historial }),
    });
    return handleResponse(response);
  },
};

// Informe de pagos SIN montos: Tesorería publica los estados por mes; el staff los lee (sus categorías).
export const informePagosAPI = {
  getEstados: async () => handleResponse(await apiFetch(`${API_BASE_URL}/informe-pagos/estados`)),
  publicarEstados: async (anio, filas) => handleResponse(await apiFetch(`${API_BASE_URL}/informe-pagos/estados`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ anio, filas }),
  })),
};

export const notificacionesAppAPI = {
  // Recordatorio de pago en la app para las familias con deuda (Tesorería).
  enviarRecordatorioPagos: async (avisos) => {
    const response = await apiFetch(`${API_BASE_URL}/notificaciones/recordatorio-pagos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ avisos }),
    });
    return handleResponse(response);
  },
  ultimoRecordatorioPagos: async () => {
    const response = await apiFetch(`${API_BASE_URL}/notificaciones/recordatorio-pagos`);
    return handleResponse(response);
  },
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/notificaciones`);
    return handleResponse(response);
  },
  marcarTodasLeidas: async () => {
    const response = await apiFetch(`${API_BASE_URL}/notificaciones/leidas`, { method: 'PATCH' });
    return handleResponse(response);
  },
  marcarLeida: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/notificaciones/${id}/leida`, {
      method: 'PATCH',
    });
    return handleResponse(response);
  },
  eliminar: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/notificaciones/${id}`, {
      method: 'DELETE',
    });
    return handleResponse(response);
  },
};

// ========== EVENTOS (FASE 1) ==========

export const eventosAPI = {
  // Obtener todos
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/eventos`);
    return handleResponse(response);
  },

  // Crear
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/eventos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== ASISTENCIA (FASE 1) ==========

export const asistenciaAPI = {
  // Deportistas activos sin "presente" en las últimas N semanas.
  inactividad: async (semanas = 4) => handleResponse(await apiFetch(`${API_BASE_URL}/asistencia/inactividad${buildQuery({ semanas })}`)),
  // Lista de sesiones (historial/resumen), con filtros opcionales
  getSesiones: async (filtros = {}) => {
    const response = await apiFetch(`${API_BASE_URL}/asistencia/sesiones${buildQuery(filtros)}`);
    return handleResponse(response);
  },
  // Detalle de una sesión (una fila por jugador)
  resumenDeportistas: async (filtros = {}) => handleResponse(await apiFetch(`${API_BASE_URL}/asistencia/resumen-deportistas${buildQuery(filtros)}`)),
  // Faltas seguidas y teléfono del apoderado de los deportistas a cargo del staff.
  seguimientoStaff: async () => handleResponse(await apiFetch(`${API_BASE_URL}/staff/seguimiento`)),
  getSesion: async (sesionId) => {
    const response = await apiFetch(`${API_BASE_URL}/asistencia/sesiones/${sesionId}`);
    return handleResponse(response);
  },
  // Registrar una sesión completa de una sola vez
  crearSesion: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/asistencia/sesion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  // Corregir un registro individual dentro de una sesión
  actualizarRegistro: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/asistencia/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  // Borrar un registro individual
  borrarRegistro: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/asistencia/${id}`, { method: 'DELETE' });
    return handleResponse(response);
  },
  // Borrar una sesión completa
  borrarSesion: async (sesionId) => {
    const response = await apiFetch(`${API_BASE_URL}/asistencia/sesiones/${sesionId}`, { method: 'DELETE' });
    return handleResponse(response);
  },
  // Resumen de asistencia de un jugador (para su tarjeta/perfil)
  getResumenJugador: async (rut) => {
    const response = await apiFetch(`${API_BASE_URL}/asistencia/jugador/${rut}`);
    return handleResponse(response);
  },
};

// ========== PARTIDOS EN VIVO (FASE 1) ==========

export const partidosLiveAPI = {
  // Obtener todos
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/partidos-live`);
    return handleResponse(response);
  },

  // Crear
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/partidos-live`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },

  // Actualizar marcador
  updateScore: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/partidos-live/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },

  // Actualizar partido completo
  update: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/partidos-live/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },

  // Borrar
  delete: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/partidos-live/${id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' }
    });
    return handleResponse(response);
  },

  // Historial mesa con filtros
  getMesaHistorial: async (filtros = {}) => {
    const params = new URLSearchParams();
    Object.entries(filtros || {}).forEach(([k, v]) => {
      if (v == null) return;
      const text = String(v).trim();
      if (!text) return;
      params.set(k, text);
    });
    const suffix = params.toString() ? `?${params.toString()}` : '';
    const response = await apiFetch(`${API_BASE_URL}/partidos-live/historial${suffix}`);
    return handleResponse(response);
  },

  // Finalizar partido con payload completo de mesa
  finalizarMesa: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/partidos-live/${id}/finalizar-mesa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos),
    });
    return handleResponse(response);
  }
};

// ========== ESTADÍSTICAS (FASE 2) ==========

export const estadisticasAPI = {
  // Obtener de un partido
  getByPartido: async (partidoId) => {
    const response = await apiFetch(`${API_BASE_URL}/estadisticas/partido/${partidoId}`);
    return handleResponse(response);
  },

  // Promedio de estadísticas de juego de un jugador (para su Tarjeta)
  getResumenJugador: async (rut) => {
    const response = await apiFetch(`${API_BASE_URL}/estadisticas/jugador/${rut}/resumen`);
    return handleResponse(response);
  },

  // Crear
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/estadisticas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== EVALUACIONES (FASE 2) ==========

export const evaluacionesAPI = {
  // Obtener de un jugador
  getByJugador: async (rut) => {
    const response = await apiFetch(`${API_BASE_URL}/evaluaciones/jugador/${rut}`);
    return handleResponse(response);
  },

  // Crear
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/evaluaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== GAMIFICACIÓN (FASE 2) ==========

export const gamificacionAPI = {
  // Obtener de un jugador
  getByJugador: async (rut) => {
    const response = await apiFetch(`${API_BASE_URL}/gamificacion/${rut}`);
    return handleResponse(response);
  },

  // Crear logro
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/gamificacion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== MARCAS/RÉCORDS (FASE 2) ==========

export const marcasAPI = {
  // Obtener de un jugador
  getByJugador: async (rut) => {
    const response = await apiFetch(`${API_BASE_URL}/marcas/${rut}`);
    return handleResponse(response);
  },

  // Registrar marca
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/marcas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== RESULTADOS (FASE 2) ==========

export const resultadosAPI = {
  // Obtener de un partido
  getByPartido: async (partidoId) => {
    const response = await apiFetch(`${API_BASE_URL}/resultados/partido/${partidoId}`);
    return handleResponse(response);
  },

  // Crear
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/resultados`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== QUIZ (FASE 2) ==========

export const quizAPI = {
  // Obtener todas
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/quiz`);
    return handleResponse(response);
  },

  // Crear
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/quiz`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },

  actualizar: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/quiz/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },

  borrar: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/quiz/${id}`, { method: 'DELETE' });
    return handleResponse(response);
  },

  responder: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/quiz/${id}/responder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },

  respuestas: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/quiz/${id}/respuestas`);
    return handleResponse(response);
  }
};

// ========== ACADEMIA: DASHBOARD/TRACKING (staff) ==========

export const academiaAPI = {
  registrarInteraccion: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/academia-material-interacciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },

  interacciones: async (comunicacionId) => {
    const response = await apiFetch(`${API_BASE_URL}/academia-material-interacciones/${comunicacionId}`);
    return handleResponse(response);
  },

  ranking: async ({ rama, categoria } = {}) => {
    const params = new URLSearchParams();
    if (rama) params.set('rama', rama);
    if (categoria) params.set('categoria', categoria);
    const query = params.toString();
    const response = await apiFetch(`${API_BASE_URL}/academia/ranking${query ? `?${query}` : ''}`);
    return handleResponse(response);
  }
};

// ========== PIZARRA TÁCTICA (FASE 2) ==========

export const pizarraAPI = {
  // Obtener de un partido
  getByPartido: async (partidoId) => {
    const response = await apiFetch(`${API_BASE_URL}/pizarra/partido/${partidoId}`);
    return handleResponse(response);
  },

  // Crear
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/pizarra`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== MIGRACIÓN PAGOS (FASE 2) ==========

export const migracionPagosAPI = {
  // Obtener todos
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/migracion-pagos`);
    return handleResponse(response);
  },

  // Crear
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/migracion-pagos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== JUGADORES VISITA (FASE 2) ==========

export const jugadoresVisitaAPI = {
  // Obtener todos
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores-visita`);
    return handleResponse(response);
  },

  // Crear
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores-visita`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },

  // Actualizar
  update: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/jugadores-visita/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== AUDITORIA (FASE 3) ==========

export const auditoriaAPI = {
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/auditoria`);
    return handleResponse(response);
  }
};

// ========== STAFF (FASE 3) ==========

export const staffAPI = {
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/staff`);
    return handleResponse(response);
  },
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/staff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== TORNEOS (FASE 3) ==========

// Página pública "Conócenos": la lee cualquiera, la edita el super admin.
export const conocenosAPI = {
  get: async () => handleResponse(await apiFetch(`${API_BASE_URL}/conocenos`)),
  update: async (datos) => handleResponse(await apiFetch(`${API_BASE_URL}/conocenos`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(datos),
  })),
  agradecimientos: async () => handleResponse(await apiFetch(`${API_BASE_URL}/aportes/agradecimientos`)),
  // Admin o super admin: mostrar u ocultar "Donaciones y auspicios".
  mostrarDonaciones: async (mostrar) => handleResponse(await apiFetch(`${API_BASE_URL}/conocenos/donaciones`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mostrar: Boolean(mostrar) }),
  })),
};

// Donaciones y auspicios: el formulario es público; la lista, de admin/presidencia/secretaría.
export const aportesAPI = {
  enviar: async (formData) => handleResponse(await apiFetch(`${API_BASE_URL}/aportes`, { method: 'POST', body: formData })),
  listar: async () => handleResponse(await apiFetch(`${API_BASE_URL}/aportes`)),
  cambiarEstado: async (id, datos) => handleResponse(await apiFetch(`${API_BASE_URL}/aportes/${id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(datos),
  })),
  // Con sesión: se baja como blob para abrirlo sin exponer una URL pública.
  comprobante: async (id) => {
    const r = await apiFetch(`${API_BASE_URL}/aportes/${id}/comprobante`);
    if (!r.ok) throw new Error('No se pudo abrir el comprobante.');
    return r.blob();
  },
};

export const torneosAPI = {
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/torneos`);
    return handleResponse(response);
  },
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/torneos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  tablaPosiciones: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/torneos/${id}/tabla-posiciones`);
    return handleResponse(response);
  },
  update: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/torneos/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  delete: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/torneos/${id}`, { method: 'DELETE' });
    return handleResponse(response);
  },
  generarCuadro: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/torneos/${id}/generar-cuadro`, { method: 'POST' });
    return handleResponse(response);
  },
  equipos: {
    getAll: async (idTorneo) => {
      const response = await apiFetch(`${API_BASE_URL}/torneos/${idTorneo}/equipos`);
      return handleResponse(response);
    },
    create: async (idTorneo, datos) => {
      const response = await apiFetch(`${API_BASE_URL}/torneos/${idTorneo}/equipos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos)
      });
      return handleResponse(response);
    },
    remove: async (idTorneo, idEquipo) => {
      const response = await apiFetch(`${API_BASE_URL}/torneos/${idTorneo}/equipos/${idEquipo}`, { method: 'DELETE' });
      return handleResponse(response);
    },
    update: async (idTorneo, idEquipo, datos) => {
      const response = await apiFetch(`${API_BASE_URL}/torneos/${idTorneo}/equipos/${idEquipo}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos)
      });
      return handleResponse(response);
    },
  },
  muro: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/torneos/${id}/muro`);
    return handleResponse(response);
  },
  importarFixture: async (id, partidos, reemplazar) => {
    const response = await apiFetch(`${API_BASE_URL}/torneos/${id}/importar-fixture`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ partidos, reemplazar })
    });
    return handleResponse(response);
  },
  // Sesión de participante (club + RUT): token propio del torneo, aparte del login del club.
  acceso: async (id, club, rut, clave) => {
    const response = await apiFetch(`${API_BASE_URL}/torneos/${id}/acceso`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ club, rut, ...(clave ? { clave } : {}) }),
    });
    return handleResponse(response);
  },
  conSesion: (tokenTorneo) => {
    const h = (extra = {}) => ({ ...extra, ...(tokenTorneo ? { 'X-Torneo-Token': `Bearer ${tokenTorneo}` } : {}) });
    const json = (method, url, body) => apiFetch(url, { method, headers: h({ 'Content-Type': 'application/json' }), body: body === undefined ? undefined : JSON.stringify(body) }).then(handleResponse);
    return {
      miEquipo: (id) => json('GET', `${API_BASE_URL}/torneos/${id}/mi-equipo`),
      guardarEnMiEquipo: (id, idEquipo, datos) => json('POST', `${API_BASE_URL}/torneos/${id}/mi-equipo/${idEquipo}`, datos),
      quitarDeMiEquipo: (id, idEquipo, idPart) => json('DELETE', `${API_BASE_URL}/torneos/${id}/mi-equipo/${idEquipo}/${idPart}`),
      votacion: (id) => json('GET', `${API_BASE_URL}/torneos/${id}/votacion`),
      votar: (id, categoria, votos) => json('POST', `${API_BASE_URL}/torneos/${id}/votacion`, { categoria, votos }),
      mvpPartido: (id, idPartido) => json('GET', `${API_BASE_URL}/torneos/${id}/partidos/${idPartido}/mvp`),
      votarMvpPartido: (id, idPartido, idParticipante) => json('POST', `${API_BASE_URL}/torneos/${id}/partidos/${idPartido}/mvp`, { id_participante: idParticipante }),
      rankingPronosticos: (id) => json('GET', `${API_BASE_URL}/torneos/${id}/ranking-pronosticos`),
      pronosticar: (id, idPartido, lado, dispositivo) => json('POST', `${API_BASE_URL}/torneos/${id}/partidos/${idPartido}/pronostico`, { lado, dispositivo }),
      miSesion: (id) => json('GET', `${API_BASE_URL}/torneos/${id}/mi-sesion`),
      subirMiFoto: (id, formData) => apiFetch(`${API_BASE_URL}/torneos/${id}/mi-foto`, { method: 'POST', headers: h(), body: formData }).then(handleResponse),
    };
  },
  participantes: {
    getAll: async (id) => handleResponse(await apiFetch(`${API_BASE_URL}/torneos/${id}/participantes`)),
    importar: async (id, filas, reemplazar) => handleResponse(await apiFetch(`${API_BASE_URL}/torneos/${id}/importar-participantes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filas, reemplazar }),
    })),
    remove: async (id, idPart) => handleResponse(await apiFetch(`${API_BASE_URL}/torneos/${id}/participantes/${idPart}`, { method: 'DELETE' })),
  },
  avisos: {
    create: async (id, texto, importante) => handleResponse(await apiFetch(`${API_BASE_URL}/torneos/${id}/avisos`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ texto, importante }),
    })),
    remove: async (id, idAviso) => handleResponse(await apiFetch(`${API_BASE_URL}/torneos/${id}/avisos/${idAviso}`, { method: 'DELETE' })),
  },
  resultadosVotacion: async (id) => handleResponse(await apiFetch(`${API_BASE_URL}/torneos/${id}/votacion/resultados`)),
  fotos: {
    create: async (idTorneo, datos) => {
      const response = await apiFetch(`${API_BASE_URL}/torneos/${idTorneo}/fotos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos)
      });
      return handleResponse(response);
    },
    remove: async (idTorneo, idFoto) => {
      const response = await apiFetch(`${API_BASE_URL}/torneos/${idTorneo}/fotos/${idFoto}`, { method: 'DELETE' });
      return handleResponse(response);
    },
  },
};

// ========== ACTIVOS VISUALES ==========

// Nombres de archivo de los logos subidos, pedidos una vez por sesión: LogoAvatar
// solo pide los que existen (antes probaba ~50 nombres a ciegas por logo y el
// Muro disparaba cientos de peticiones fallidas). Subir o borrar lo renueva.
let catalogoLogosPromesa = null;

export const assetsAPI = {
  uploadLogo: async (formData, { onProgress } = {}) => {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_BASE_URL}/logo-assets`);
      if (authToken) {
        xhr.setRequestHeader('Authorization', `Bearer ${authToken}`);
      }

      if (typeof onProgress === 'function') {
        xhr.upload.onprogress = (event) => {
          if (!event.lengthComputable) return;
          const porcentaje = Math.round((event.loaded / event.total) * 100);
          onProgress(Math.max(0, Math.min(100, porcentaje)));
        };
      }

      xhr.onload = () => {
        let payload;
        try {
          payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
        } catch {
          payload = null;
        }

        if (xhr.status >= 200 && xhr.status < 300) {
          catalogoLogosPromesa = null;
          resolve(payload || {});
          return;
        }

        const errorMsg = payload?.error || payload?.message || `Error ${xhr.status}: ${xhr.statusText || 'Respuesta no válida'}`;
        reject(new Error(errorMsg));
      };

      xhr.onerror = () => reject(new Error('Error de red al subir el logo.'));
      xhr.onabort = () => reject(new Error('La subida del logo fue cancelada.'));
      xhr.send(formData);
    });
  },

  listLogos: async () => {
    const response = await apiFetch(`${API_BASE_URL}/logo-assets/list`);
    return handleResponse(response);
  },

  catalogoLogos: () => {
    if (!catalogoLogosPromesa) {
      catalogoLogosPromesa = assetsAPI.listLogos()
        .then((respuesta) => new Set((respuesta?.logos || []).map((logo) => String(logo.filename))))
        .catch((error) => { catalogoLogosPromesa = null; throw error; });
    }
    return catalogoLogosPromesa;
  },

  deleteLogo: async (filename) => {
    const safeFilename = encodeURIComponent(String(filename || '').trim());
    const response = await apiFetch(`${API_BASE_URL}/logo-assets/${safeFilename}`, {
      method: 'DELETE',
    });
    const resultado = await handleResponse(response);
    catalogoLogosPromesa = null;
    return resultado;
  },
};

// ========== ACADEMIA: VIDEOS CORTOS SUBIDOS ==========

export const academiaVideosAPI = {
  subir: async (formData, { onProgress } = {}) => {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_BASE_URL}/academia-videos`);
      if (authToken) {
        xhr.setRequestHeader('Authorization', `Bearer ${authToken}`);
      }

      if (typeof onProgress === 'function') {
        xhr.upload.onprogress = (event) => {
          if (!event.lengthComputable) return;
          const porcentaje = Math.round((event.loaded / event.total) * 100);
          onProgress(Math.max(0, Math.min(100, porcentaje)));
        };
      }

      xhr.onload = () => {
        let payload;
        try {
          payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
        } catch {
          payload = null;
        }

        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(payload || {});
          return;
        }

        const errorMsg = payload?.error || payload?.message || `Error ${xhr.status}: ${xhr.statusText || 'Respuesta no válida'}`;
        reject(new Error(errorMsg));
      };

      xhr.onerror = () => reject(new Error('Error de red al subir el video.'));
      xhr.onabort = () => reject(new Error('La subida del video fue cancelada.'));
      xhr.send(formData);
    });
  },
  actualizar: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/academia-videos/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  borrar: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/academia-videos/${id}`, { method: 'DELETE' });
    return handleResponse(response);
  },
};

// ========== ACADEMIA: PIZARRAS TÁCTICAS (captura de cancha + fichas) ==========

export const academiaPizarrasAPI = {
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/academia-pizarras`);
    return handleResponse(response);
  },
  guardar: async (formData) => {
    const response = await apiFetch(`${API_BASE_URL}/academia-pizarras`, {
      method: 'POST',
      body: formData,
    });
    return handleResponse(response);
  },
  actualizar: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/academia-pizarras/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  borrar: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/academia-pizarras/${id}`, { method: 'DELETE' });
    return handleResponse(response);
  },
};

// ========== CAJA EVENTO (FASE 3) ==========

export const cajaEventoAPI = {
  getByEvento: async (eventoId) => {
    const response = await apiFetch(`${API_BASE_URL}/caja-evento/${eventoId}`);
    return handleResponse(response);
  },
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/caja-evento`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== INVENTARIO (FASE 3) ==========

export const inventarioAPI = {
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/inventario`);
    return handleResponse(response);
  },
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/inventario`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== EGRESOS (FASE 3) ==========

export const egresosAPI = {
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/egresos`);
    return handleResponse(response);
  },
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/egresos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== CLUBES (FASE 3) ==========

export const clubesAPI = {
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/clubes`);
    return handleResponse(response);
  },
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/clubes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  update: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/clubes/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== LESIONES (FASE 3) ==========

export const lesionesAPI = {
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/lesiones`);
    return handleResponse(response);
  },
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/lesiones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== DISCIPLINA (FASE 3) ==========

export const disciplinaAPI = {
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/disciplina`);
    return handleResponse(response);
  },
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/disciplina`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== ENTRENAMIENTOS (FASE 3) ==========

export const entrenamientosAPI = {
  getAll: async () => {
    const response = await apiFetch(`${API_BASE_URL}/entrenamientos`);
    return handleResponse(response);
  },
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/entrenamientos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== ENCUESTAS RESPUESTAS (FASE 3) ==========

export const encuestasRespuestasAPI = {
  getByEncuesta: async (encuestaId) => {
    const response = await apiFetch(`${API_BASE_URL}/encuestas/${encuestaId}/respuestas`);
    return handleResponse(response);
  },
  create: async (encuestaId, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/encuestas/${encuestaId}/respuesta`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== ASISTENCIA EVENTOS (FASE 3) ==========

export const asistenciaEventosAPI = {
  getByEvento: async (eventoId) => {
    const response = await apiFetch(`${API_BASE_URL}/asistencia-eventos/${eventoId}`);
    return handleResponse(response);
  },
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/asistencia-eventos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  }
};

// ========== KIOSCO POS ==========

const buildQuery = (params = {}) => {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (entries.length === 0) return '';
  return `?${new URLSearchParams(entries).toString()}`;
};

export const kioscoAPI = {
  productos: {
    getAll: async () => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-productos`);
      return handleResponse(response);
    },
    create: async (datos) => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-productos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos)
      });
      return handleResponse(response);
    },
    update: async (id, datos) => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-productos/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos)
      });
      return handleResponse(response);
    },
    remove: async (id) => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-productos/${id}`, { method: 'DELETE' });
      return handleResponse(response);
    },
  },
  turnos: {
    getActual: async () => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-turnos/actual`);
      return handleResponse(response);
    },
    getAll: async (filtros = {}) => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-turnos${buildQuery(filtros)}`);
      return handleResponse(response);
    },
    abrir: async (datos) => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-turnos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos)
      });
      return handleResponse(response);
    },
    cerrar: async (id, datos) => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-turnos/${id}/cerrar`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos)
      });
      return handleResponse(response);
    },
    remove: async (id) => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-turnos/${id}`, {
        method: 'DELETE',
      });
      return handleResponse(response);
    },
  },
  ventas: {
    getAll: async (filtros = {}) => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-ventas${buildQuery(filtros)}`);
      return handleResponse(response);
    },
    create: async (datos) => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-ventas`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos)
      });
      return handleResponse(response);
    },
    resetAll: async () => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-ventas`, { method: 'DELETE' });
      return handleResponse(response);
    },
  },
  fiados: {
    getAll: async (filtros = {}) => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-fiados${buildQuery(filtros)}`);
      return handleResponse(response);
    },
    cargo: async (datos) => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-fiados/cargo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos)
      });
      return handleResponse(response);
    },
    pago: async (id, datos) => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-fiados/${id}/pago`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos)
      });
      return handleResponse(response);
    },
  },
  egresos: {
    getAll: async (filtros = {}) => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-egresos${buildQuery(filtros)}`);
      return handleResponse(response);
    },
    create: async (datos) => {
      const response = await apiFetch(`${API_BASE_URL}/kiosco-egresos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos)
      });
      return handleResponse(response);
    },
  },
};

export const arriendosCanchaAPI = {
  getAll: async (filtros = {}) => {
    const response = await apiFetch(`${API_BASE_URL}/arriendos-cancha${buildQuery(filtros)}`);
    return handleResponse(response);
  },
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/arriendos-cancha`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  createLote: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/arriendos-cancha/lote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  update: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/arriendos-cancha/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  remove: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/arriendos-cancha/${id}`, { method: 'DELETE' });
    return handleResponse(response);
  },
  removeSerie: async (serieId) => {
    const response = await apiFetch(`${API_BASE_URL}/arriendos-cancha/serie/${serieId}`, { method: 'DELETE' });
    return handleResponse(response);
  },
};

export const horariosEntrenamientoAPI = {
  getAll: async (filtros = {}) => {
    const response = await apiFetch(`${API_BASE_URL}/horarios-entrenamiento${buildQuery(filtros)}`);
    return handleResponse(response);
  },
  getPublico: async () => {
    const response = await apiFetch(`${API_BASE_URL}/horarios-entrenamiento/publico`);
    return handleResponse(response);
  },
  getInstancias: async (filtros = {}) => {
    const response = await apiFetch(`${API_BASE_URL}/horarios-entrenamiento/instancias${buildQuery(filtros)}`);
    return handleResponse(response);
  },
  create: async (datos) => {
    const response = await apiFetch(`${API_BASE_URL}/horarios-entrenamiento`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  update: async (id, datos) => {
    const response = await apiFetch(`${API_BASE_URL}/horarios-entrenamiento/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(datos)
    });
    return handleResponse(response);
  },
  remove: async (id) => {
    const response = await apiFetch(`${API_BASE_URL}/horarios-entrenamiento/${id}`, { method: 'DELETE' });
    return handleResponse(response);
  },
  excepciones: {
    getAll: async (idHorario) => {
      const response = await apiFetch(`${API_BASE_URL}/horarios-entrenamiento/${idHorario}/excepciones`);
      return handleResponse(response);
    },
    create: async (idHorario, datos) => {
      const response = await apiFetch(`${API_BASE_URL}/horarios-entrenamiento/${idHorario}/excepciones`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos)
      });
      return handleResponse(response);
    },
    remove: async (idExcepcion) => {
      const response = await apiFetch(`${API_BASE_URL}/horarios-entrenamiento-excepciones/${idExcepcion}`, { method: 'DELETE' });
      return handleResponse(response);
    },
  },
};
