import { useText } from '../context/useText';
import {Link} from 'react-router-dom'
import {Heart} from './Heart'
import {useWishlist} from '../hooks/useWishlist'

export default function Wishlist({email,linked}:{email:string,linked:boolean}){
  const tr = useText();
  const {pref,error,busy,save}=useWishlist(email)
  return <div className="space-y-3 text-sm text-text-primary">
    <Link to="/catalog" className="inline-block rounded bg-accent-red px-4 py-3 font-semibold text-white">{tr('Browse skins & accessories →')}</Link>
    {pref && <>
      <Link to="/catalog?favorites=1" className="ml-3 inline-flex items-center gap-2 py-2 text-text-primary"><span className="text-accent-red"><Heart/></span> {tr('Favorites (')}{pref.ids.length})</Link>
      <label className="flex items-center gap-3"><input type="checkbox" checked={pref.enabled} onChange={e=>save({...pref,enabled:e.target.checked})}/> {tr('Email {0} when a favorite appears', email)} {busy && '…'}</label>
      {!linked && <p>{tr('Background checks follow your active Riot account. Select a linked Riot account to enable them.')}</p>}
      {!pref.ready && <p className="text-xs text-amber-300">{tr('Automatic email alerts are currently paused sitewide. You can still save your preferences.')}</p>}
    </>}
    {error && <p role="alert">{tr(error)}</p>}
  </div>
}
