import { describe, expect, it } from 'vitest';
import { DOC_NAME, sortDocs, viewUrl, type DocFile } from '../src/apps/docs/api';

const f = (name: string): DocFile => ({ name, size: 1, uploadedBy: 'a', updatedAt: '2026-12-12T00:00:00Z', source: 'github' });

describe('Shēmas', () => {
  it('accepts Archify file names, rejects anything path-like', () => {
    for (const ok of ['overview.html', 'request-path.html', 'wall-kiosk.html', 'a1.html']) expect(DOC_NAME.test(ok)).toBe(true);
    for (const bad of ['../x.html', 'Overview.html', 'x.htm', 'a b.html', '.html', 'x/y.html']) expect(DOC_NAME.test(bad)).toBe(false);
  });

  it('lists the start page first, then by name', () => {
    expect(sortDocs([f('wall-kiosk.html'), f('home-assistant.html'), f('overview.html')]).map((d) => d.name)).toEqual([
      'overview.html',
      'home-assistant.html',
      'wall-kiosk.html',
    ]);
  });

  it('opens pages under the sandboxed view path, so relative links stay inside it', () => {
    expect(viewUrl('overview.html')).toBe('/api/apps/docs/view/overview.html');
    expect(new URL('request-path.html', `https://libeks.eu${viewUrl('overview.html')}`).pathname).toBe('/api/apps/docs/view/request-path.html');
  });
});
