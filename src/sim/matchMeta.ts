/** Shared match metadata with no simulation-map or content-data dependencies. */
export const BOT_CALLSIGNS = [
  'EMBER', 'VERDANT', 'AMBER', 'AEGIS', 'BOREAL', 'CINDER', 'DELTA', 'ECHO',
  'FATHOM', 'GAMBIT', 'HALCYON', 'ION', 'JACKAL', 'KESTREL', 'LUMEN', 'MERCY',
  'NOMAD', 'ORACLE', 'PALISADE', 'QUARTZ', 'RIFT', 'SABLE', 'TALON', 'UMBRA',
  'VECTOR', 'WARDEN', 'XENON', 'YARROW', 'ZEPHYR', 'CASTOR', 'DYNAMO', 'FLINT',
];

/** Recommended theater dimensions for a full lobby (2..24 commanders). */
export function mapDimensions(playerCount: number): { width: number; height: number } {
  const count = Math.max(2, Math.min(24, playerCount));
  if (count <= 2) return { width: 192, height: 192 };
  if (count <= 4) return { width: 224, height: 224 };
  if (count <= 8) return { width: 288, height: 288 };
  return { width: 352, height: 352 };
}
