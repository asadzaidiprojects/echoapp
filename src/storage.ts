// Saved recordings, kept in IndexedDB so they survive closing the app.
// Samples are stored as 16-bit PCM, half the size of the float samples.

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export interface NewRecording {
  name: string;
  /** Milliseconds since the epoch. */
  createdAt: number;
  /** Seconds. */
  duration: number;
  sampleRate: number;
  /** Mono 16-bit PCM samples, as recorded: effects are applied when played. */
  pcm: ArrayBuffer;
  /** Play it with the echo effect. */
  echo: boolean;
}

export interface Recording extends NewRecording {
  id: number;
}

/**
 * As stored. The id is assigned by IndexedDB on insert, and recordings saved
 * before the echo setting existed don't have one.
 */
type StoredRecording = Omit<NewRecording, 'echo'> & { id?: number; echo?: boolean };

interface EchoSchema extends DBSchema {
  recordings: {
    key: number;
    value: StoredRecording;
    indexes: { createdAt: number };
  };
}

const DB_VERSION = 1;

export class RecordingStore {
  private constructor(private readonly db: IDBPDatabase<EchoSchema>) {}

  static async open(name = 'echo'): Promise<RecordingStore> {
    const db = await openDB<EchoSchema>(name, DB_VERSION, {
      upgrade(database) {
        const store = database.createObjectStore('recordings', { keyPath: 'id', autoIncrement: true });
        store.createIndex('createdAt', 'createdAt');
      },
    });
    // A newer version of the app wants to upgrade the database in another tab: step aside.
    db.addEventListener('versionchange', () => {
      db.close();
    });
    return new RecordingStore(db);
  }

  add(recording: NewRecording): Promise<number> {
    return this.db.add('recordings', recording);
  }

  async get(id: number): Promise<Recording | undefined> {
    const row = await this.db.get('recordings', id);
    return row && withId(row);
  }

  /** Newest first. */
  async list(): Promise<Recording[]> {
    const rows = await this.db.getAllFromIndex('recordings', 'createdAt');
    return rows.reverse().flatMap((row) => {
      const recording = withId(row);
      return recording ? [recording] : [];
    });
  }

  /** Changes whether a saved recording plays with echo. */
  async setEcho(id: number, echo: boolean): Promise<void> {
    const tx = this.db.transaction('recordings', 'readwrite');
    const row = await tx.store.get(id);
    if (row) await tx.store.put({ ...row, echo });
    await tx.done;
  }

  delete(id: number): Promise<void> {
    return this.db.delete('recordings', id);
  }

  close(): void {
    this.db.close();
  }
}

/** Reads a stored row into a Recording, filling in defaults for older rows. */
function withId(row: StoredRecording): Recording | undefined {
  return row.id === undefined ? undefined : { ...row, id: row.id, echo: row.echo ?? false };
}
