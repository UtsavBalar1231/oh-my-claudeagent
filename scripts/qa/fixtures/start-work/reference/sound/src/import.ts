import { readFile } from "node:fs/promises";
import type { Store } from "./store.ts";

export function parseExport(text: string): string[] {
  const notes: string[] = [];
  let lines: string[] = [];
  const flush = (): void => {
    const note = lines.join("\n").trim();
    if (note !== "") notes.push(note);
    lines = [];
  };
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "---") flush();
    else lines.push(line);
  }
  flush();
  return notes;
}

export async function importFile(store: Store, path: string): Promise<number> {
  const known = new Set(store.list().map((note) => note.text));
  const fresh = [...new Set(parseExport(await readFile(path, "utf8")))].filter((note) => !known.has(note));
  await Promise.all(fresh.map((note) => store.add(note)));
  return fresh.length;
}
