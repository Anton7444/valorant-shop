// Skins that were only sold for a limited time and never return to the store or Night Market:
// the Champions and VCT esports collections. Matched on the English name (valorant-api has no flag for it).
export function isLimitedEdition(englishName: string): boolean {
  return /^(champions|vct)/i.test(englishName.trim());
}
