import { mismoTexto } from './texto';
import { CATEGORIAS_FORMATIVAS } from './categoriaPorEdad';

// Catálogo único de categorías por rama — antes vivía duplicado como objeto
// local en SuperAdminPanel.jsx; ahora también lo usa el formulario de
// Horarios de Entrenamiento. No es una tabla editable (decisión explícita:
// reusar la lista fija existente en vez de armar un catálogo nuevo).
// Mismas categorías que asigna la edad (categoriaPorEdad.js).
export const CATEGORIAS_POR_RAMA = {
  Mixta: CATEGORIAS_FORMATIVAS,
  Femenina: CATEGORIAS_FORMATIVAS,
  Masculina: CATEGORIAS_FORMATIVAS,
  Adulto: ['General'],
};

export const RAMAS_DISPONIBLES = Object.keys(CATEGORIAS_POR_RAMA);

// Sin distinguir mayúsculas: "MASCULINA" y "Masculina" son la misma rama.
export const categoriasDeRama = (rama) => CATEGORIAS_POR_RAMA[Object.keys(CATEGORIAS_POR_RAMA).find((k) => mismoTexto(k, rama))] || [];
