import { describe, expect, it } from 'vitest';
import { roleOf, withBudget, withHaRole } from '../src/pages/admin/grants';

describe('admin app grants', () => {
  it('changing the HA role keeps the budget grant', () => {
    const apps = withBudget([{ app: 'ha', role: 'user' }], true);
    expect(withHaRole(apps, 'viewer')).toEqual([{ app: 'ha', role: 'viewer' }, { app: 'budget', role: 'user' }]);
    expect(withHaRole(apps, 'none')).toEqual([{ app: 'budget', role: 'user' }]);
  });

  it('toggling the budget keeps the HA role', () => {
    const apps = withBudget([{ app: 'ha', role: 'viewer' }], true);
    expect(roleOf(withBudget(apps, false))).toBe('viewer');
    expect(withBudget(apps, false)).toEqual([{ app: 'ha', role: 'viewer' }]);
    expect(withBudget(withBudget(apps, true), true).filter((a) => a.app === 'budget')).toHaveLength(1);
  });
});
