const generatedCode = /^(.*?)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function compactReference(code: string) {
  const match = generatedCode.exec(code);
  if (!match) return code;
  const [, prefix, identifier] = match;
  return prefix + identifier.slice(0, 8).toUpperCase() + "…" + identifier.slice(-4).toUpperCase();
}
