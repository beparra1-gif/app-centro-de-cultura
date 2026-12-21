import { describe, it, expect } from 'vitest';
import { construirLogoCandidates, esNuestroClub, normalizarSlugLogo } from './logoResolver';

describe('normalizarSlugLogo', () => {
  it('pasa a minúsculas, quita tildes y reemplaza espacios por guiones', () => {
    expect(normalizarSlugLogo('Centro de Cultura Física')).toBe('centro-de-cultura-fisica');
  });

  it('recorta guiones al inicio/final', () => {
    expect(normalizarSlugLogo('  Club Ñuñoa!!  ')).toBe('club-nunoa');
  });
});

describe('esNuestroClub', () => {
  it('reconoce el nombre completo del club', () => {
    expect(esNuestroClub('Centro de Cultura Física')).toBe(true);
  });

  it('reconoce el alias "CCF" (antes solo lo reconocía LogoPicker, no el filtro del Muro)', () => {
    expect(esNuestroClub('CCF')).toBe(true);
    expect(esNuestroClub('ccf')).toBe(true);
  });

  it('reconoce variantes con mayúsculas y tildes', () => {
    expect(esNuestroClub('CENTRO DE CULTURA FÍSICA')).toBe(true);
    expect(esNuestroClub('Club Centro de Cultura Física')).toBe(true);
  });

  it('rechaza nombres de equipos rivales', () => {
    expect(esNuestroClub('La Ligua')).toBe(false);
    expect(esNuestroClub('Club Deportivo Vikingos')).toBe(false);
  });

  it('nombre vacío no es nuestro club', () => {
    expect(esNuestroClub('')).toBe(false);
    expect(esNuestroClub()).toBe(false);
  });
});

describe('construirLogoCandidates', () => {
  it('con la lista de logos subidos solo pide archivos que existen', () => {
    const c = construirLogoCandidates({ nombre: 'Vikingos', tipo: 'club', disponibles: new Set(['club-vikingos.png']) });
    expect(c.length).toBeGreaterThan(0);
    expect(c.every((url) => url.endsWith('/api/logo-assets/file/club-vikingos.png'))).toBe(true);
  });

  it('con la lista vacía no adivina (el título de un aviso no dispara peticiones), pero conserva la URL directa', () => {
    expect(construirLogoCandidates({ nombre: 'Consulta el estado federativo', disponibles: new Set() })).toEqual([]);
    expect(construirLogoCandidates({ nombre: 'X', logoUrl: 'https://x.cl/a.png', disponibles: new Set() })).toEqual(['https://x.cl/a.png']);
  });

  it('sin la lista prueba a ciegas, como antes', () => {
    const c = construirLogoCandidates({ nombre: 'Vikingos' });
    expect(c[0]).toBe('/logos/vikingos.svg');
    expect(c.length).toBeGreaterThan(40);
  });
});
