import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './styles-ios.css'
import App from './App'
import { startProviderNetworkSync } from './config/providerNetworkSync'

// When opened inside a RougeChain wallet host (Qwalla in-app browser / extension),
// follow the wallet's active network instead of keeping a separate toggle in sync.
startProviderNetworkSync()

// A tab left open across a deploy asks for page files that are gone. Reload once
// to pick up the new version (at most once a minute, so it can't loop).
window.addEventListener('vite:preloadError', () => {
  const KEY = 'qrougee:reloaded-at'
  try {
    if (Date.now() - Number(sessionStorage.getItem(KEY) || 0) < 60_000) return
    sessionStorage.setItem(KEY, String(Date.now()))
  } catch { return }
  window.location.reload()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
