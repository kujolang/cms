// Standalone plugin archives ship this parser with their runtime.
const dateOnly = /^\d{4}-\d{2}-\d{2}$/u;
const explicitTime = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u;

export function parseIsoInstant(value, { allowDate = false } = {}) {
  if (typeof value !== "string" || (!explicitTime.test(value) && !(allowDate && dateOnly.test(value)))) return NaN;
  const day = value.slice(0, 10);
  const midnight = Date.parse(day + "T00:00:00.000Z");
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) return NaN;
  return Date.parse(value);
}
