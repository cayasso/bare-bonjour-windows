const test = require('brittle')
const { Advertiser, Browser } = require('..')
const { isCI, TYPE, uniqueName, advertise, browse, waitForUp, waitForDown } = require('./helpers')

const ROUNDS = 150

const opts = { skip: isCI, timeout: 600000 }

test('stress: advertise, see it up, destroy, see it down', opts, async (t) => {
  const browser = browse(t)

  for (let i = 0; i < ROUNDS; i++) {
    const ad = advertise(t, { port: 5000 + i })

    await waitForUp(browser, ad.name)

    const down = waitForDown(browser, ad.name)

    ad.destroy()

    await down
  }

  t.pass(ROUNDS + ' rounds')
})

test('stress: destroy right after new', opts, async (t) => {
  for (let i = 0; i < ROUNDS; i++) {
    new Advertiser({ type: TYPE, name: uniqueName(), port: 6000 + i }).destroy()
    new Browser({ type: TYPE }).destroy()
  }

  // Still answering once a later advertisement is up.
  const browser = browse(t)
  const ad = advertise(t)

  await waitForUp(browser, ad.name)

  t.pass(ROUNDS + ' rounds')
})

test('stress: destroy a browser while services resolve', opts, async (t) => {
  const ads = []

  for (let i = 0; i < 10; i++) ads.push(advertise(t, { port: 7000 + i }))

  for (let i = 0; i < ROUNDS; i++) {
    const browser = new Browser({ type: TYPE })

    await waitForUp(browser, ads[i % ads.length].name)

    browser.destroy()
  }

  t.pass(ROUNDS + ' rounds')
})
