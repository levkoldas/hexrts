/**
 * Structure plot shapes, kept separate from the content database so map
 * generation and previews do not pull in every unit/building definition.
 */
export type FootprintKind = 'single' | 'triple' | 'compact';

interface FootprintOffset {
  q: number;
  r: number;
}

/** Ring one, center first so `cells[0]` is always the command/anchor hex. */
const COMPACT_CELLS: FootprintOffset[] = [
  { q: 0, r: 0 },
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];

/** A centered three-hex strip, used only by the T2 fortified wall segment. */
const TRIPLE_CELLS: FootprintOffset[] = [
  { q: 0, r: 0 },
  { q: -1, r: 0 },
  { q: 1, r: 0 },
];

export const FOOTPRINTS: Record<FootprintKind, FootprintOffset[]> = {
  single: [{ q: 0, r: 0 }],
  triple: TRIPLE_CELLS,
  compact: COMPACT_CELLS,
};
