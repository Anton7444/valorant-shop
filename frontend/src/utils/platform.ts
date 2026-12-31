/** Tencent (China) accounts have ids like "cn:…"; international Riot accounts use a plain PUUID. */
export function isTencentId(puuid: string | null | undefined): boolean {
  return puuid?.startsWith('cn:') ?? false;
}
