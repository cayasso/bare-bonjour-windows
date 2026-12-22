const test = require('brittle')
const b4a = require('b4a')
const { Advertiser, BonjourError } = require('..')
const {
  TYPE,
  uniqueName,
  advertise,
  browse,
  waitForEvent,
  waitForUp,
  waitForDown,
  countEvents,
  failStart
} = require('./helpers')

const opts = { timeout: 30000 }

test('advertiser validates its options', (t) => {
  const good = { type: TYPE, name: 'a1b2c3', port: 4000 }

  t.exception.all(() => new Advertiser(), /INVALID_TYPE/)
  t.exception.all(() => new Advertiser({ ...good, type: 'bbtest' }), /INVALID_TYPE: type must be/)
  t.exception.all(
    () => new Advertiser({ ...good, name: 'é'.repeat(32) }),
    /INVALID_NAME: name must be/
  )
  t.exception.all(() => new Advertiser({ ...good, port: '80' }), /INVALID_PORT: port must be/)
  t.exception.all(() => new Advertiser({ ...good, port: 0 }), /INVALID_PORT/)
  t.exception.all(() => new Advertiser({ ...good, port: 65536 }), BonjourError)
  t.exception.all(() => new Advertiser({ ...good, txt: { 'a=b': 'c' } }), /INVALID_TXT: txt keys/)
  t.exception.all(() => new Advertiser({ ...good, txt: { tag: 1 } }), /INVALID_TXT: txt values/)
})

test('advertiser exposes its options', (t) => {
  const name = uniqueName()
  const ad = advertise(t, { name, port: 4001, txt: { tag: 'a1b2' } })

  t.is(ad.type, TYPE)
  t.is(ad.name, name)
  t.is(ad.port, 4001)
  t.alike(ad.txt, { tag: 'a1b2' })
})

test('advertiser defaults to no txt', (t) => {
  t.alike(advertise(t).txt, {})
})

test('advertise is emitted with the registered name', opts, async (t) => {
  const name = uniqueName()
  const ad = advertise(t, { name })

  t.is(await waitForEvent(ad, 'advertise'), name)
  t.is(ad.name, name)
})

test('a UTF-8 name of 63 bytes is advertised as is', opts, async (t) => {
  const name = 'é😀 ' + uniqueName('') + ' ' + 'ñ'.repeat(23) + 'a'

  t.is(b4a.byteLength(name), 63)

  const browser = browse(t)
  const up = waitForUp(browser, name)
  const ad = advertise(t, { name })

  t.is(await waitForEvent(ad, 'advertise'), name)
  t.is((await up).name, name, 'browsed back the same')
})

for (const code of ['LOCAL_NETWORK_DENIED', 'SERVICE_UNAVAILABLE', 'ADVERTISE_FAILED']) {
  test('a failure at start is emitted as error: ' + code, async (t) => {
    failStart(t, 'register', code)

    // Listening only after new() works, as the error never comes synchronously.
    const err = await waitForEvent(advertise(t), 'error')

    t.ok(err instanceof BonjourError)
    t.is(err.code, code)
  })
}

test('destroy() twice is safe', (t) => {
  const ad = advertise(t)

  ad.destroy()

  t.execution(() => ad.destroy())
})

test('destroy() takes the service down', opts, async (t) => {
  const browser = browse(t)
  const ad = advertise(t)

  await waitForUp(browser, ad.name)

  const down = waitForDown(browser, ad.name)

  ad.destroy()

  t.alike(await down, { name: ad.name, type: TYPE })
})

test('no events after destroy()', opts, async (t) => {
  const browser = browse(t)
  const ad = advertise(t)

  await waitForUp(browser, ad.name)

  const down = waitForDown(browser, ad.name)

  ad.destroy()

  const events = countEvents(ad)

  await down

  t.is(events.count, 0)
})

test('Symbol.dispose destroys it', opts, async (t) => {
  const ad = advertise(t)

  ad[Symbol.dispose]()

  const events = countEvents(ad)

  // Windows has answered since once a later advertisement is up.
  const browser = browse(t)
  const later = advertise(t)

  await waitForUp(browser, later.name)

  t.is(events.count, 0)
})

test('destroy() right after new() emits nothing', opts, async (t) => {
  const ad = advertise(t)

  ad.destroy()

  const events = countEvents(ad)

  // Windows has answered since once a later advertisement is up.
  const browser = browse(t)
  const later = advertise(t)

  await waitForUp(browser, later.name)

  t.is(events.count, 0)
})
