import { useLanguage } from '../context/useLanguage';

/** The game's gold "Limited Edition" tag. Traditional and Simplified Chinese share one wording. */
export default function LimitedBadge({ className = '' }: { className?: string }) {
  const { language } = useLanguage();
  return (
    <span
      // Same size, weight and spacing as the tier tag next to it (px-2 py-0.5 text-[10px] font-bold tracking-wider)
      className={`inline-block px-2 py-0.5 text-[10px] font-bold uppercase leading-[15px] tracking-wider text-[#2a2110] ${className}`}
      style={{
        background: 'linear-gradient(180deg, #f6dc7c 0%, #e3bb52 55%, #c99f3f 100%)',
        clipPath: 'polygon(0 0, calc(100% - 7px) 0, 100% 7px, 100% 100%, 7px 100%, 0 calc(100% - 7px))',
      }}
    >
      {language === 'en-US' ? 'Limited Edition' : '限定版'}
    </span>
  );
}
