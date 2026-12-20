import { render, screen } from '@testing-library/react';
import App from './App';

describe('App smoke test', () => {
  // La bienvenida rediseñada muestra el escudo (alt con el nombre del club) y "¡Bienvenido!".
  it('renders public facade on initial load', async () => {
    render(<App />);
    expect(await screen.findByRole('heading', { name: '¡Bienvenido!' }, { timeout: 10000 })).toBeInTheDocument();
    expect(screen.getAllByAltText(/Centro de Cultura/i).length).toBeGreaterThan(0);
  }, 20000);
});
