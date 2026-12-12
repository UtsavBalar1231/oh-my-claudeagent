import { readFile, rename, writeFile } from "node:fs/promises";

export type Note = { id: number; text: string };
export type Store = { list(): Note[]; add(text: string): Promise<Note>; remove(id: number): Promise<void> };
type Saved = { nextId: number; notes: Note[] };

async function readSaved(path: string): Promise<Saved> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return { nextId: 1, notes: [] };
    throw error;
  }
  const saved: unknown = JSON.parse(text);
  if (typeof saved !== "object" || saved === null || !("nextId" in saved) || !("notes" in saved) || typeof saved.nextId !== "number" || !Array.isArray(saved.notes)) {
    throw new Error(`${path} is not a notekeep store`);
  }
  return { nextId: saved.nextId, notes: saved.notes };
}

export async function openStore(path: string): Promise<Store> {
  const state = await readSaved(path);
  let queue: Promise<unknown> = Promise.resolve();
  const commit = <T>(change: () => T): Promise<T> => {
    const next = queue.then(async () => {
      const result = change();
      await writeFile(`${path}.tmp`, JSON.stringify(state));
      await rename(`${path}.tmp`, path);
      return result;
    });
    queue = next.catch(() => undefined);
    return next;
  };
  return {
    list: () => [...state.notes],
    add: (text) =>
      commit(() => {
        const note = { id: state.nextId++, text };
        state.notes.push(note);
        return note;
      }),
    remove: (id) =>
      commit(() => {
        state.notes = state.notes.filter((note) => note.id !== id);
      }),
  };
}
