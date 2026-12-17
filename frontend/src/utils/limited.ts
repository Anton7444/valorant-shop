// Skins that were only sold for a limited time and never return to the store or Night Market:
// the Champions and VCT esports collections (including VCT team capsules and LOCK//IN), Arcane and Ignite.
// valorant-api has no flag for it, so this is matched on the English name.
export function isLimitedEdition(englishName: string): boolean {
  return /^(champions|vct|arcane\b|ignite\b)/i.test(englishName.trim());
}
