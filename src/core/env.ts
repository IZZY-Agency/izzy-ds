/** True when CI is set to anything except exactly '', '0' or 'false' (case-insensitive, never trimmed). */
export function isCI(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env['CI'];
  if (v === undefined) return false;
  const s = v.toLowerCase();
  return s !== '' && s !== '0' && s !== 'false';
}
