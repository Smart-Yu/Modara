import { createRoot } from 'react-dom/client'
import App from './App'

import { restoreLanguage } from './i18n'
import { syncLanguage } from './i18n/native'

// Establish the same language for native errors and the first catalog load.
async function start() {
  try {
    await restoreLanguage(syncLanguage)
  } catch (error) {
    console.warn('Unable to restore UI language', error)
  }
  createRoot(document.getElementById('root')!).render(<App />)
}
void start()
