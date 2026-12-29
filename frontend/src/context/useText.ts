import { translations } from './translate';
import { useLanguage } from './useLanguage';

export type { Translate } from './translate';

export function useText() {
  return translations[useLanguage().language];
}
