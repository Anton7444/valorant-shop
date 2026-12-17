import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import * as api from '../api/client';
import type { BundleDetail } from '../types';
import AppHeader from '../components/AppHeader';
import SkinCollectionCard from '../components/SkinCollectionCard';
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
              </div>
            </div>

            {bundle.skins.length > 0 ? (
              <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {bundle.skins.map((skin, index) => (
                  <SkinCollectionCard key={skin.uuid} skin={skin} index={index} />
                ))}
              </div>
            ) : (
              <p className="mt-8 text-center text-sm text-text-secondary">
                {label(
                  'The game data lists no skins for this pack (it may hold accessories or be a team capsule).',
                  '遊戲資料沒有列出這個套裝的皮膚（可能是配件包或戰隊膠囊）。',
                  '游戏数据没有列出这个套装的皮肤（可能是配件包或战队胶囊）。',
                )}
              </p>
            )}
          </>
        )}
      </main>
    </div>
  );
}
