import { useText } from '../context/useText';
import {useEffect,useRef,useState} from 'react'
import {getStoredToken,request} from '../api/client'
import {Heart} from '../components/Heart'

export type Item=[string,string,string,string]
type Pref={ids:string[],enabled:boolean,ready:boolean}
const path='/api/account/wishlist'

export function useWishlist(email?:string){
  const tr = useText();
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
    return <button type="button" aria-label={(on?tr('Remove') + ' ':tr('Favorite') + ' ')+name} aria-pressed={on}
      onClick={()=>save({...pref,ids:on?pref.ids.filter(x=>x!==id):[id,...pref.ids]})}
      title={(on?tr('Remove from favorites'):tr('Add to favorites'))}
      className="group absolute right-0.5 top-1 z-10 grid h-11 w-11 place-items-center rounded-lg focus-visible:outline-2 focus-visible:outline-accent-red">
      <span className={'grid h-8 w-8 place-items-center rounded-lg ring-1 ring-inset transition-colors motion-safe:group-active:scale-90 '+(on?'bg-[#321d29] text-[#ff5666] ring-accent-red/30':'bg-[#101722]/80 text-slate-200 ring-white/10 group-hover:text-[#ff6876] group-hover:ring-accent-red/40')}>
        <Heart filled={on} size={21}/>
      </span>
    </button>
  }
  return {items,pref,error:tr(error),busy,star,save}
}
