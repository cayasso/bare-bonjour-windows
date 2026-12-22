const Advertiser = require('../../lib/advertiser')
const Browser = require('../../lib/browser')

Bare.on('exit', () => {
  new Advertiser({ type: '_bbwtest._udp', name: Bare.argv[2], port: 4032 }).destroy()
  new Browser({ type: '_bbwtest._udp' }).destroy()
})
