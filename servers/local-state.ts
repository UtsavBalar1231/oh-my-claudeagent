import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { hasCode, projectRoot } from "./io.ts";

/** Registry-free state ceiling for the ledger and each notepad section; oversized files are refused. */
export const STATE_FILE_BYTE_LIMIT = 4 * 1024 * 1024;
function canonical(path: string): string {
  try {
    return realpathSync.native(path);
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Dangling symlinks are not allowed");
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(canonical(parent), basename(path));
  }
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`));
}

export const rootOf = (directory: string): string => realpathSync.native(projectRoot(resolve(directory)));

/** The path with its symlinks resolved, refused when it would land outside the checkout. */
export function contained(path: string, root: string): string {
  if (!inside(root, path)) throw new Error("Path is outside the allowed checkout");
  const actual = canonical(path);
  if (!inside(root, actual)) throw new Error("Path escapes its allowed directory through a symlink");
  return actual;
}

function readBoundedFile(path: string, limit: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("Expected a regular file");
    if (stat.size > limit) throw new Error(`File exceeds the ${limit}-byte native read limit`);
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length > stat.size) throw new Error("File grew during inspection; refresh before reading it");
    return bytes.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

export function readLocal(root: string, path: string, limit = STATE_FILE_BYTE_LIMIT): Buffer | null {
  const actual = contained(path, root);
  if (actual !== resolve(path)) throw new Error("OMCA state paths must not contain symlinks");
  try {
    return readBoundedFile(actual, limit);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
}
