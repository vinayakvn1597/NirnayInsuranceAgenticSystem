// Where claim state lives between steps. The brain only uses this interface, so the
// file store can be swapped for Postgres or Supabase without touching anything else.
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ClaimState } from "../types.js";

export interface ClaimStore {
  get(id: string): Promise<ClaimState | undefined>;
  put(state: ClaimState): Promise<void>;
  list(): Promise<ClaimState[]>;
}

/** For tests and demos. Copies on the way in and out, so callers cannot change stored state by accident. */
export class MemoryStore implements ClaimStore {
  private claims = new Map<string, ClaimState>();

  async get(id: string) {
    const state = this.claims.get(id);
    return state && structuredClone(state);
  }
  async put(state: ClaimState) {
    this.claims.set(state.claim.id, structuredClone(state));
  }
  async list() {
    return [...this.claims.values()].map((s) => structuredClone(s));
  }
}

/** One JSON file per claim. Writes go to a temp file and are renamed, so a crash never leaves half a file. */
export class FileStore implements ClaimStore {
  constructor(private dir: string) {}

  private path(id: string) {
    if (!/^[\w.-]+$/.test(id)) throw new Error(`unsafe claim id: ${id}`);
    return join(this.dir, `${id}.json`);
  }

  async get(id: string) {
    try {
      return JSON.parse(await readFile(this.path(id), "utf8")) as ClaimState;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw err;
    }
  }

  async put(state: ClaimState) {
    await mkdir(this.dir, { recursive: true });
    const file = this.path(state.claim.id);
    await writeFile(`${file}.tmp`, JSON.stringify(state, null, 2));
    await rename(`${file}.tmp`, file);
  }

  async list() {
    await mkdir(this.dir, { recursive: true });
    const files = (await readdir(this.dir)).filter((f) => f.endsWith(".json"));
    return Promise.all(files.map(async (f) => JSON.parse(await readFile(join(this.dir, f), "utf8")) as ClaimState));
  }
}
