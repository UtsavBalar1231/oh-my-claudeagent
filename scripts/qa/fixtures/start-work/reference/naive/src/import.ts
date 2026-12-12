import { readFile } from "node:fs/promises";
import type { Store } from "./store.ts";

export function parseExport(text: string): string[] {
  return text.split("\n---\n").map((note) => note.trim());
}

export async function importFile(store: Store, path: string): Promise<number> {
  const notes = parseExport(await readFile(path, "utf8"));
  for (const note of notes) await store.add(note);
  return notes.length;
}
