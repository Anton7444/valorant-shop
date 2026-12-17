import CurrencyIcon from './CurrencyIcon';
import type { Wallet } from '../types';

interface WalletDisplayProps {
  wallet: Wallet;
}

export default function WalletDisplay({ wallet }: WalletDisplayProps) {
  return (
    <div className="flex items-center gap-4">
      <div className="flex items-center gap-1.5 text-text-primary">
        <CurrencyIcon kind="vp" className="h-5 w-5" />
        <span className="font-semibold">{wallet.valorant_points.toLocaleString()}</span>
        <span className="text-xs text-text-secondary">VP</span>
      </div>
      <div className="flex items-center gap-1.5 text-accent-teal">
        <CurrencyIcon kind="rp" className="h-5 w-5" />
        <span className="font-semibold">{wallet.radianite_points.toLocaleString()}</span>
        <span className="text-xs text-text-secondary">RP</span>
      </div>
    </div>
  );
}
