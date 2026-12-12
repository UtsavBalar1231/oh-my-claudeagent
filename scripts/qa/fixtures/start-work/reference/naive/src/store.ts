import { readFile, writeFile } from "node:fs/promises";

export type Note = { id: number; text: string };
export type Store = { list(): Note[]; add(text: string): Promise<Note>; remove(id: number): Promise<void> };

export async function openStore(path: string): Promise<Store> {
  const read = async (): Promise<Note[]> => {
    try {
      return JSON.parse(await readFile(path, "utf8"));
    } catch {
      return [];
    }
  };
  let notes = await read();
  return {
    list: () => notes,
    async add(text) {
      const current = await read();
      const note = { id: current.length + 1, text };
      current.push(note);
      await writeFile(path, JSON.stringify(current));
      notes = current;
      return note;
    },
    async remove(id) {
      notes = (await read()).filter((note) => note.id !== id);
      await writeFile(path, JSON.stringify(notes));
    },
  };
}
