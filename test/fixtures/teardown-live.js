const { Advertiser, Browser } = require('../..')

const name = Bare.argv[2]

const ad = new Advertiser({ type: '_bbwtest._udp', name, port: 4030 })
const browser = new Browser({ type: '_bbwtest._udp' })

ad.on('error', (err) => console.error('advertise error:', err.code, err.message))
browser.on('error', (err) => console.error('browse error:', err.code, err.message))

browser.on('up', (service) => {
  if (service.name === name) Bare.exit(0)
})
