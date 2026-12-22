const Advertiser = require('../../lib/advertiser')

Bare.on('exit', () => {
  const ad = new Advertiser({ type: '_bbwtest._udp', name: Bare.argv[2], port: 4031 })

  ad.on('error', (err) => console.error('advertise error:', err.code, err.message))
})
