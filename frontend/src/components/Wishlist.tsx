import { useLanguage } from '../context/useLanguage'
import {useEffect,useRef,useState} from 'react'
import {Link} from 'react-router-dom'
import {getStoredToken,request} from '../api/client'

// Heroicons v2.2.0, MIT — see /heroicons-license.txt
export function Heart({filled=true,size=17}:{filled?:boolean,size?:number}){
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" className="inline-block align-middle">
    {filled ? <path fill="currentColor" d="m11.645 20.91-.007-.003-.022-.012a15.247 15.247 0 0 1-.383-.218 25.18 25.18 0 0 1-4.244-3.17C4.688 15.36 2.25 12.174 2.25 8.25 2.25 5.322 4.714 3 7.688 3A5.5 5.5 0 0 1 12 5.052 5.5 5.5 0 0 1 16.313 3c2.973 0 5.437 2.322 5.437 5.25 0 3.925-2.438 7.111-4.739 9.256a25.175 25.175 0 0 1-4.244 3.17 15.247 15.247 0 0 1-.383.219l-.022.012-.007.004-.003.001a.752.752 0 0 1-.704 0l-.003-.001Z"/> :
      <path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" d="M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12Z"/>}
  </svg>
}

export type Item=[string,string,string,string]
type Pref={ids:string[],enabled:boolean,ready:boolean}
const path='/api/account/wishlist'

export function useWishlist(email?:string){
  const [items,setItems]=useState<Item[]>([])
  const [pref,setPref]=useState<Pref>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const pending=useRef<Pref|undefined>(undefined)
  const running=useRef(false)
  const confirmed=useRef<Pref|undefined>(undefined)
  const token=useRef(getStoredToken())
  useEffect(()=>{
    if(!email)return
    let active=true
    request<Pref & {items:Item[]}>(path).then(({items,...data})=>{
      if(active){setItems(items);setPref(data);confirmed.current=data}
    }).catch(()=>{if(active)setError('Could not load favorites. Refresh to retry.')})
    return ()=>{active=false}
  },[email])
  async function save(next:Pref){
    if(next.ids.length>200){setError('Limit reached. Remove a favorite first.');return}
    setError('')
    pending.current=next
    setPref(next)
    if(running.current)return
    running.current=true
    setBusy(true)
    try{
      while(pending.current){
        const {ids,enabled}=pending.current
        pending.current=undefined
        if(token.current!==getStoredToken())throw Error()
        confirmed.current=await request<Pref>(path,{method:'PUT',body:JSON.stringify({ids,enabled})})
      }
    }catch{
      pending.current=undefined
      setPref(confirmed.current)
      setError('Could not save. Please retry.')
    }finally{running.current=false;setBusy(false)}
  }
  function star(id:string,name:string){
    if(!pref)return null
    const on=pref.ids.includes(id)
    return <button type="button" aria-label={(on?'Remove ':'Favorite ')+name} aria-pressed={on}
      onClick={()=>save({...pref,ids:on?pref.ids.filter(x=>x!==id):[id,...pref.ids]})}
      title={(on?'Remove from favorites':'Add to favorites')}
      className="group absolute right-0.5 top-1 z-10 grid h-11 w-11 place-items-center rounded-lg focus-visible:outline-2 focus-visible:outline-accent-red">
      <span className={'grid h-8 w-8 place-items-center rounded-lg ring-1 ring-inset transition-colors motion-safe:group-active:scale-90 '+(on?'bg-[#321d29] text-[#ff5666] ring-accent-red/30':'bg-[#101722]/80 text-slate-200 ring-white/10 group-hover:text-[#ff6876] group-hover:ring-accent-red/40')}>
        <Heart filled={on} size={21}/>
      </span>
    </button>
  }
  return {items,pref,error,busy,star,save}
}

export default function Wishlist({email,linked}:{email:string,linked:boolean}){
  const {language}=useLanguage()
  const {pref,error,busy,save}=useWishlist(email)
  return <div className="space-y-3 text-sm text-text-primary">
    <Link to="/catalog" className="inline-block rounded bg-accent-red px-4 py-3 font-semibold text-white">Browse skins & accessories →</Link>
    {pref && <>
      <Link to="/catalog?favorites=1" className="ml-3 inline-flex items-center gap-2 py-2 text-text-primary"><span className="text-accent-red"><Heart/></span> Favorites ({pref.ids.length})</Link>
      <label className="flex items-center gap-3"><input type="checkbox" checked={pref.enabled} onChange={e=>save({...pref,enabled:e.target.checked})}/> Email {email} when a favorite appears {busy && '…'}</label>
      {!linked && <p>Link your Riot account to enable background checks.</p>}
      {!pref.ready && <p className="text-xs text-amber-300">{"zh-TW"===language ? "全站自動郵件提醒目前暫停，仍可儲存偏好設定。" : "zh-CN"===language ? "全站自动邮件提醒目前暂停，仍可保存偏好设置。" : "Automatic email alerts are currently paused sitewide. You can still save your preferences."}</p>}
    </>}
    {error && <p role="alert">{error}</p>}
  </div>
}
