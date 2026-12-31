import { staggerStyle } from '../../utils/spotlight';

export default function SectionTitle({ children, hint, index = 4 }: { children: React.ReactNode; hint?: string; index?: number }) {
  return (
    <div className="rise-in mb-4 flex items-baseline gap-3" style={staggerStyle(index)}>
      <h2 className="font-display text-xl uppercase tracking-[0.18em] text-text-primary">{children}</h2>
      {hint && <span className="text-xs text-text-secondary">{hint}</span>}
    </div>
  );
}
