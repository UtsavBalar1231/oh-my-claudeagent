export function page<T>(items: T[], n: number, size = 20): { items: T[]; pages: number } {
  if (!Number.isInteger(size) || size < 1) throw new RangeError(`page size ${size} is not a whole number of at least 1`);
  const pages = Math.max(1, Math.ceil(items.length / size));
  if (!Number.isInteger(n) || n < 1 || n > pages) throw new RangeError(`page ${n} is not a page from 1 to ${pages}`);
  return { items: items.slice((n - 1) * size, n * size), pages };
}
