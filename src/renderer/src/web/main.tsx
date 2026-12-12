import './install'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/manrope'
import '../styles/tokens.css'
import '../styles/global.css'
import { Gate } from './Gate'

// Encore Server's web app: the desktop app's interface, run in a browser behind the server's sign-in.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Gate />
  </StrictMode>
)
