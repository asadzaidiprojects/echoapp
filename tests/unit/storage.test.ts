import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RecordingStore, type NewRecording } from '../../src/storage';

let store: RecordingStore;
let dbName: string;
let counter = 0;

function recording(createdAt: number, samples: number[] = [1, -1]): NewRecording {
  return {
    name: `Recording ${String(createdAt)}`,
    createdAt,
    duration: samples.length / 8000,
    sampleRate: 8000,
    pcm: new Int16Array(samples).buffer,
  };
}

beforeEach(async () => {
  dbName = `echo-test-${String(++counter)}`;
  store = await RecordingStore.open(dbName);
});

afterEach(() => {
  store.close();
});

describe('RecordingStore', () => {
  it('starts empty', async () => {
    expect(await store.list()).toEqual([]);
  });

  it('saves a recording and reads it back intact', async () => {
    const id = await store.add(recording(1000, [100, -200, 300]));
    const saved = await store.get(id);
    expect(saved).toMatchObject({ id, name: 'Recording 1000', createdAt: 1000, sampleRate: 8000 });
    expect(Array.from(new Int16Array(saved?.pcm ?? new ArrayBuffer(0)))).toEqual([100, -200, 300]);
  });

  it('gives each recording its own id', async () => {
    const a = await store.add(recording(1));
    const b = await store.add(recording(2));
    expect(a).not.toBe(b);
  });

  it('lists newest first', async () => {
    await store.add(recording(2000));
    await store.add(recording(3000));
    await store.add(recording(1000));
    expect((await store.list()).map((r) => r.createdAt)).toEqual([3000, 2000, 1000]);
  });

  it('deletes a recording', async () => {
    const keep = await store.add(recording(1));
    const remove = await store.add(recording(2));
    await store.delete(remove);
    expect(await store.get(remove)).toBeUndefined();
    expect((await store.list()).map((r) => r.id)).toEqual([keep]);
  });

  it('keeps recordings when the database is reopened', async () => {
    await store.add(recording(42));
    store.close();
    store = await RecordingStore.open(dbName);
    expect((await store.list()).map((r) => r.createdAt)).toEqual([42]);
  });

  it('returns undefined for an id that does not exist', async () => {
    expect(await store.get(999)).toBeUndefined();
  });
});
