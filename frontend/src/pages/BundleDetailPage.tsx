import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import * as api from '../api/client';
import type { BundleDetail } from '../types';
import AppHeader from '../components/AppHeader';
import SkinCollectionCard from '../components/SkinCollectionCard';
import CurrencyIcon from '../components/CurrencyIcon';
import { useLanguage } from '../context/useLanguage';
import { localizedName } from '../context/languageNames';

export default function BundleDetailPage() {
  const { uuid = '' } = useParams();
  const { language, localizedNames } = useLanguage();
  const [bundle, setBundle] = useState<BundleDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getBundleDetail(uuid)
      .then((res) => { if (!cancelled) setBundle(res); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load the bundle'); });
    return () => { cancelled = true; };
  }, [uuid]);

  const label = (en: string, zhTW: string, zhCN: string) => (language === 'en-US' ? en : language === 'zh-TW' ? zhTW : zhCN);
  const name = bundle ? localizedName(bundle.uuid, bundle.name, localizedNames) : '';

  return (
    <div className="min-h-dvh">
      <AppHeader />
      <main id="main" className="mx-auto max-w-6xl px-4 py-8">
        <Link to="/bundle?tab=history" className="text-xs uppercase tracking-widest text-text-secondary transition-colors hover:text-accent-red">
          ← {label('All bundles', '歷史套裝', '历史套装')}
        </Link>

        {error ? (
          <p className="py-20 text-center text-accent-red">{error}</p>
        ) : !bundle ? (
          <div className="mt-6 aspect-[16/7] animate-pulse rounded-lg bg-bg-card" />
        ) : (
          <>
            <div className="mt-4 overflow-hidden rounded-lg border border-border bg-bg-card">
              {bundle.image && (
                <img src={api.thumb(bundle.image, 1280)} alt={name} decoding="async" className="max-h-[420px] w-full object-cover" />
              )}
              <div className="p-5">
                <h2 className="font-display text-2xl uppercase tracking-[0.12em] text-text-primary">{name}</h2>
                {bundle.sub_text && <p className="mt-1 text-xs uppercase tracking-widest text-text-secondary">{bundle.sub_text}</p>}
                {bundle.description && <p className="mt-3 max-w-3xl text-sm leading-relaxed text-text-secondary">{bundle.description}</p>}
                {bundle.total_price != null && (
                  <p className="mt-3 flex items-center gap-1.5 text-sm text-text-primary">
                    <span className="text-text-secondary">{label('Skins total', '皮膚合計', '皮肤合计')}</span>
                    <CurrencyIcon kind="vp" className="h-5 w-5" />
                    <span className="font-bold tabular-nums">
                      {bundle.all_priced ? '' : '≥ '}
                      {bundle.total_price.toLocaleString()}
                    </span>
                    <span className="text-xs text-text-secondary">VP</span>
                  </p>
                )}
              </div>
            </div>

            {bundle.skins.length > 0 ? (
              <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {bundle.skins.map((skin, index) => (
                  <SkinCollectionCard
                    key={skin.uuid}
                    skin={skin}
                    index={index}
                    subtitle={
                      skin.price != null ? (
                        <span className="inline-flex items-center gap-1 align-middle text-text-primary">
                          <CurrencyIcon kind="vp" className="h-3.5 w-3.5" />
                          {skin.price.toLocaleString()}
                        </span>
                      ) : (
                        <span title={label('Price varies or is not known', '價格不固定或未知', '价格不固定或未知')}>—</span>
                      )
                    }
                  />
                ))}
              </div>
            ) : (bundle.accessories?.length ?? 0) > 0 ? null : (
              <p className="mt-8 text-center text-sm text-text-secondary">
                {label(
                  'The game data lists no skins for this pack (it may hold accessories or be a team capsule).',
                  '遊戲資料沒有列出這個套裝的皮膚（可能是配件包或戰隊膠囊）。',
                  '游戏数据没有列出这个套装的皮肤（可能是配件包或战队胶囊）。',
                )}
              </p>
            )}
            {bundle.skins.length > 0 && (
              <p className="mt-4 text-xs text-text-secondary">
                {label(
                  'Prices: from the store while the skin is sold, otherwise Riot\'s fixed price for Select, Deluxe and Premium editions. Ultra, Exclusive and knives vary, shown as —.',
                  '價格：商店有賣時用商店價格，否則用 Riot 的固定版本價（Select、Deluxe、Premium）。Ultra、Exclusive 和刀的價格不固定，顯示為 —。',
                  '价格：商店有售时用商店价格，否则用 Riot 的固定版本价（Select、Deluxe、Premium）。Ultra、Exclusive 和刀的价格不固定，显示为 —。',
                )}
              </p>
            )}
            {(bundle.accessories?.length ?? 0) > 0 && (
              <section className="mt-8">
                <h3 className="mb-3 font-display text-sm uppercase tracking-[0.18em] text-text-secondary">{label('Accessories', '配件', '配件')}</h3>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                  {bundle.accessories!.map((a) => (
                    <div key={a.uuid} className="flex flex-col items-center rounded-lg border border-border bg-bg-card p-3 text-center">
                      <div className="flex h-24 w-full items-center justify-center">
                        {a.animation || a.display_icon ? (
                          <img
                            src={a.animation || api.thumb(a.display_icon, 480)}
                            alt={a.name}
                            loading="lazy"
                            decoding="async"
                            className="max-h-full max-w-full object-contain"
                          />
                        ) : (
                          <span className="text-xs text-text-secondary">{label('Title', '稱號', '称号')}</span>
                        )}
                      </div>
                      <p className="mt-2 line-clamp-2 text-xs text-text-primary">{localizedName(a.uuid, a.name, localizedNames)}</p>
                      <p className="text-[10px] uppercase tracking-wider text-text-secondary">
                        {{ spray: label('Spray', '噴漆', '喷漆'), buddy: label('Charm', '吊飾', '吊饰'), card: label('Player card', '玩家卡面', '玩家卡面'), title: label('Title', '稱號', '称号') }[a.kind]}
                      </p>
                    </div>
                  ))}
                </div>
              </section>
            )}

          </>
        )}
      </main>
    </div>
  );
}
