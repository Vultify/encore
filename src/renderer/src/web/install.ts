import { createWebApi } from './api'

// Imported first by the web app's entry, so window.encore is there before any module that reads it is evaluated,
// just as the desktop app's preload script sets it before the page loads.
window.encore = createWebApi()
