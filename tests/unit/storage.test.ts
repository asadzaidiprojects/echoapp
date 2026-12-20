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
    echo: false,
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

  it('remembers whether a recording plays with echo', async () => {
    const id = await store.add({ ...recording(1), echo: true });
    expect((await store.get(id))?.echo).toBe(true);
  });

  it('changes the echo setting of a saved recording, keeping the audio', async () => {
    const id = await store.add(recording(1, [5, 6, 7]));
    await store.setEcho(id, true);
    const saved = await store.get(id);
    expect(saved?.echo).toBe(true);
    expect(Array.from(new Int16Array(saved?.pcm ?? new ArrayBuffer(0)))).toEqual([5, 6, 7]);
  });

  it('ignores an echo change for a recording that does not exist', async () => {
    await expect(store.setEcho(999, true)).resolves.toBeUndefined();
    expect(await store.list()).toEqual([]);
  });

  it('reads recordings saved before the echo setting existed as having no echo', async () => {
    store.close();
    // Write a row the way the previous version of the app did: no echo field.
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(dbName);
      open.onsuccess = () => {
        const tx = open.result.transaction('recordings', 'readwrite');
        tx.objectStore('recordings').add({
          name: 'Old recording',
          createdAt: 7,
          duration: 1,
          sampleRate: 8000,
          pcm: new Int16Array([1]).buffer,
        });
        tx.oncomplete = () => {
          open.result.close();
          resolve();
        };
        tx.onerror = () => {
          reject(tx.error ?? new Error('write failed'));
        };
      };
      open.onerror = () => {
        reject(open.error ?? new Error('open failed'));
      };
    });
    store = await RecordingStore.open(dbName);
    const [old] = await store.list();
    expect(old).toMatchObject({ createdAt: 7, echo: false });
  });

  it('returns undefined for an id that does not exist', async () => {
    expect(await store.get(999)).toBeUndefined();
  });
});
