// Lee la primera hoja de un .xlsx como filas de texto (sin fórmulas ni
// formatos). Alcanza para volver a subir el listado exportado después de
// marcar "¿Sigue?" en Excel, que al guardar pasa los textos a sharedStrings.
const textoDe = (nodo) => Array.from(nodo?.getElementsByTagName('t') || []).map((t) => t.textContent).join('');
const indiceColumna = (ref = '') => {
  const letras = String(ref).replace(/[^A-Z]/gi, '').toUpperCase();
  return [...letras].reduce((n, c) => n * 26 + (c.charCodeAt(0) - 64), 0) - 1;
};

// Todas las hojas del libro, en orden: [{ nombre, filas }].
export const leerHojasXlsx = async (buffer) => {
  const { unzipSync, strFromU8 } = await import('fflate');
  const zip = unzipSync(new Uint8Array(buffer));
  const parser = new DOMParser();
  const leer = (ruta) => (zip[ruta] ? parser.parseFromString(strFromU8(zip[ruta]), 'application/xml') : null);
  const compartidos = Array.from(leer('xl/sharedStrings.xml')?.getElementsByTagName('si') || []).map(textoDe);
  const libro = leer('xl/workbook.xml');
  const rels = Array.from(leer('xl/_rels/workbook.xml.rels')?.getElementsByTagName('Relationship') || []);
  const hojas = Array.from(libro?.getElementsByTagName('sheet') || []).map((h) => {
    const destino = rels.find((r) => r.getAttribute('Id') === h.getAttribute('r:id'))?.getAttribute('Target');
    return { nombre: h.getAttribute('name') || '', ruta: destino ? `xl/${destino.replace(/^\/?xl\//, '')}` : null };
  });
  if (hojas.length === 0) {
    const ruta = Object.keys(zip).find((k) => /^xl\/worksheets\/[^/]+\.xml$/.test(k));
    if (ruta) hojas.push({ nombre: '', ruta });
  }
  const resultado = hojas.map(({ nombre, ruta }) => {
    const hoja = ruta && leer(ruta);
    if (!hoja) return null;
    const filas = Array.from(hoja.getElementsByTagName('row')).map((fila) => {
      const valores = [];
      Array.from(fila.getElementsByTagName('c')).forEach((c, i) => {
        const col = c.getAttribute('r') ? indiceColumna(c.getAttribute('r')) : i;
        const tipo = c.getAttribute('t');
        const v = c.getElementsByTagName('v')[0]?.textContent ?? '';
        valores[col] = tipo === 's' ? (compartidos[Number(v)] ?? '') : tipo === 'inlineStr' ? textoDe(c) : v;
      });
      return Array.from(valores, (v) => String(v ?? '').trim());
    });
    return { nombre, filas };
  }).filter(Boolean);
  if (resultado.length === 0) throw new Error('El archivo no tiene hojas. ¿Es un Excel (.xlsx)?');
  return resultado;
};

export const leerPrimeraHojaXlsx = async (buffer) => (await leerHojasXlsx(buffer))[0].filas;
