import { describe, expect, it } from 'vitest';
import { db } from '../src/lib/db';

describe('HungryBirdsDB Dexie schema v25 (BUG-026 LevelDB index-bloat prevention)', () => {
  it('upgrades to version 25 and drops the secondary index on settings.value while preserving primary key', () => {
    expect(db.verno).toBe(25);
    expect(db.settings.schema.primKey.name).toBe('key');
    expect(db.settings.schema.indexes.map((idx) => idx.name)).toEqual([]);
  });
});
