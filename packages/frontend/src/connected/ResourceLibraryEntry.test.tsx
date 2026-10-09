import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ResourceLibraryEntry } from './ResourceLibraryEntry';

beforeEach(() => {
  vi.stubEnv('VITE_PUBLIC_DEPLOYMENT', 'false');
  vi.stubEnv('VITE_RESOURCE_LIBRARY_URL', '');
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('resource library deployment entry', () => {
  it('does not expose a desktop link in a public deployment without a configured library', () => {
    vi.stubEnv('VITE_PUBLIC_DEPLOYMENT', 'true');
    const { container } = render(<ResourceLibraryEntry />);
    expect(screen.queryByRole('link', { name: '教学资料库' })).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
  });

  it('preserves the same-host desktop library for a local desktop deployment', () => {
    expect(['localhost', '127.0.0.1']).toContain(window.location.hostname);
    render(<ResourceLibraryEntry />);
    expect(screen.getByRole('link', { name: '教学资料库' })).toHaveAttribute('href',
      `${window.location.protocol}//${window.location.hostname}:8766/`);
  });

  it.each(['https://library.example/materials', 'http://library.example:8080/materials'])
    ('uses an explicitly configured HTTP(S) library in a public deployment: %s', url => {
      vi.stubEnv('VITE_PUBLIC_DEPLOYMENT', 'true');
      vi.stubEnv('VITE_RESOURCE_LIBRARY_URL', ` ${url} `);
      render(<ResourceLibraryEntry />);
      expect(screen.getByRole('link', { name: '教学资料库' })).toHaveAttribute('href', url);
    });

  it('rejects a JavaScript URL without falling back to the desktop library', () => {
    vi.stubEnv('VITE_RESOURCE_LIBRARY_URL', 'javascript:alert(1)');
    render(<ResourceLibraryEntry />);
    expect(screen.queryByRole('link', { name: '教学资料库' })).not.toBeInTheDocument();
  });
});
