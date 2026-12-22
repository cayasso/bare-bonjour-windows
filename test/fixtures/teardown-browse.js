const Browser = require('../../lib/browser')

Bare.on('exit', () => {
  const browser = new Browser({ type: '_bbwtest._udp' })

  browser.on('error', (err) => console.error('browse error:', err.code, err.message))
})
