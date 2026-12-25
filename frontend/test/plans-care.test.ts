import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from 'three';
import { euros, groupTasks, hours, inSeason, sortIdeas } from '../src/apps/plans/care';
import { PLAN_TO_WORLD_SCALE, flippedRect, planToScreen, planToWorld } from '../src/apps/plans/geometry';
import { parseRange } from '../src/apps/plans/ui';
import { FAKE_IDEAS, FAKE_TASKS } from './fixtures/fakeHouse';

describe('orientation (plan +y is up, not mirrored)', () => {
  it('2D: a point at +x,+y is right of and above the origin on screen', () => {
    const view = { x: 100, y: 400, s: 0.1 };
    const o = planToScreen([0, 0], view);
    const p = planToScreen([1000, 2000], view);
    expect(p[0]).toBeGreaterThan(o[0]); // right
    expect(p[1]).toBeLessThan(o[1]); // up (screen y smaller)
    // the fit rectangle is the plan bounds in flipped y
    expect(flippedRect(0, -500, 8000, 6000)).toEqual([0, -6000, 8000, 500]);
  });

  it('3D: plan (x, y, z) → three (x, z, −y), and the mirrored local frame lands on the same point', () => {
    expect(planToWorld([1000, 2000], 500)).toEqual([1, 0.5, -2]);
    // meshes are built as local (x, z, y); the root group scale turns that into world (x, z, −y)
    const local = new Vector3(1, 0.5, 2);
    const world = local.applyMatrix4(new Matrix4().makeScale(...PLAN_TO_WORLD_SCALE));
    expect(world.toArray()).toEqual(planToWorld([1000, 2000], 500));
    // seen from the default camera side (+z, looking toward −z) plan +y is farther away: not mirrored
    expect(world.z).toBeLessThan(0);
  });
});

describe('ideas', () => {
  it('sorts proposals first, then cheap and easy', () => {
    expect(sortIdeas(FAKE_IDEAS).map((i) => i.id)).toEqual(['ai-1', 'seal', 'pump']);
  });
  it('formats euros and hours', () => {
    expect(euros([50, 150])).toBe('50–150 €');
    expect(euros([80, 80])).toBe('80 €');
    expect(hours([2, 4])).toBe('2–4 h');
  });
  it('parses ranges typed in two fields', () => {
    expect(parseRange('100', '300')).toEqual([100, 300]);
    expect(parseRange('100', '')).toEqual([100, 100]);
    expect(parseRange('', '')).toBeNull();
    expect(parseRange('300', '100')).toBeNull();
    expect(parseRange('-1', '5')).toBeNull();
  });
});

describe('maintenance', () => {
  it('groups overdue / this month / later and keeps AI proposals apart', () => {
    const g = groupTasks(FAKE_TASKS);
    expect(g.proposed.map((t) => t.id)).toEqual(['ai-m']);
    expect(g.overdue.map((t) => t.id)).toEqual(['gutters']);
    expect(g.month.map((t) => t.id)).toEqual(['smoke']);
    expect(g.later.map((t) => t.id)).toEqual(['m-1']);
    expect(groupTasks([{ ...FAKE_TASKS[0]!, status: 'rejected' }]).overdue).toEqual([]);
  });
  it('knows the season', () => {
    expect(inSeason('autumn', 10)).toBe(true);
    expect(inSeason('winter', 1)).toBe(true);
    expect(inSeason('summer', 1)).toBe(false);
    expect(inSeason(undefined, 1)).toBe(false);
  });
});
