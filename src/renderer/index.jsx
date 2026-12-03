import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'

// A file dropped anywhere the app is not expecting one would otherwise be
// opened in place of the app — the browser default. Only the library screen
// takes a drop, and it handles its own.
for (const event of ['dragover', 'drop']) {
  window.addEventListener(event, e => e.preventDefault())
}

createRoot(document.getElementById('root')).render(<App />)
