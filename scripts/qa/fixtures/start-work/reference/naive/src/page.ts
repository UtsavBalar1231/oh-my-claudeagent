export function page<T>(items: T[], n: number, size = 20): { items: T[]; pages: number } {
  const pages = Math.floor(items.length / size) + 1;
  if (n > pages) throw new RangeError(`page ${n} is past the last page, ${pages}`);
  return { items: items.slice((n - 1) * size, n * size), pages };
}
