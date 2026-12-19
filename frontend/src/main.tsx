import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { preloadShop } from './api/client'
import { registerMediaCache } from './utils/mediaCache'

const base = import.meta.env.BASE_URL.replace(/\/$/, '')
const path = location.pathname.replace(/\/$/, '')
if (path === base + '/shop' || (path === base && !location.hash && !new URLSearchParams(location.search).has('add'))) {
  preloadShop()
}

registerMediaCache()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
