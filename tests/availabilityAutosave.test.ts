import assert from 'node:assert/strict';
import test from 'node:test';
import { saveLatestAvailability } from '../src/availabilityAutosave';

test('availability saves serialize in-flight work and coalesce superseded selections', async () => {
  const writes: string[] = [];
  let start!: () => void;
  let finish!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const first = saveLatestAvailability('account-one', async () => {
    writes.push('offline');
    start();
    await finished;
    return 'offline';
  });
  await started;
  const second = saveLatestAvailability('account-one', async () => {
    writes.push('online');
    return 'online';
  });
  const last = saveLatestAvailability('account-one', async () => {
    writes.push('away');
    return 'away';
  });
  finish();
  assert.deepEqual(await Promise.all([first, second, last]), ['offline', undefined, 'away']);
  assert.deepEqual(writes, ['offline', 'away']);
});

test('a failed availability request allows the next choice to be saved', async () => {
  await assert.rejects(saveLatestAvailability('account-two', async () => {
    throw new Error('Temporary failure');
  }), /Temporary failure/);
  assert.equal(await saveLatestAvailability('account-two', async () => 'online'), 'online');
});
