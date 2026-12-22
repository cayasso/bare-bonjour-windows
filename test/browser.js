const test = require('brittle')
const { Browser, BonjourError } = require('..')
const {
  TYPE,
  advertise,
  browse,
  waitForEvent,
  waitForUp,
  waitForDown,
  countEvents,
  failStart
} = require('./helpers')

const opts = { timeout: 30000 }

test('browser validates its options', (t) => {
  for (const type of [
    undefined,
    '_bbtest',
    'bbtest._udp',
    '_bbtest._sctp',
    '_' + 'a'.repeat(16) + '._udp'
  ]) {
    t.exception.all(() => new Browser({ type }), /INVALID_TYPE: type must be/)
  }

  t.exception.all(() => new Browser(), /INVALID_TYPE/)

  for (const filter of [null, 'kept', {}]) {
    t.exception.all(
      () => new Browser({ type: TYPE, filter }),
      /^TypeError: filter must be a function$/
    )
  }
})

test('browser exposes its options', (t) => {
  t.is(browse(t).type, TYPE)
})

test('up carries every field', opts, async (t) => {
  const browser = browse(t)
  const ad = advertise(t, { port: 4010, txt: { tag: 'a1b2' } })

  const service = await waitForUp(browser, ad.name)

  t.alike(Object.keys(service), ['name', 'type', 'host', 'addresses', 'port', 'txt'])
  t.is(service.name, ad.name)
  t.is(service.type, TYPE)
  t.ok(/\.local\.?$/i.test(service.host), 'host: ' + service.host)
  t.ok(service.addresses.length > 0, 'addresses: ' + service.addresses.join(', '))
  t.is(service.port, 4010)
  t.alike(service.txt, { tag: 'a1b2' })
})

test('addresses list IPv4 first and scope link local IPv6', opts, async (t) => {
  const browser = browse(t)
  const ad = advertise(t)

  const { addresses } = await waitForUp(browser, ad.name)

  const v4 = addresses.findIndex((address) => !address.includes(':'))
  const v6 = addresses.findIndex((address) => address.includes(':'))

  t.ok(v4 === -1 || v6 === -1 || v4 < v6, 'IPv4 first: ' + addresses.join(', '))

  for (const address of addresses.filter((address) => address.startsWith('fe80:'))) {
    t.ok(/%\d+$/.test(address), 'interface index: ' + address)
  }
})

test('txt keeps empty values', opts, async (t) => {
  const txt = { flag: '', tag: 'a1b2', utf8: 'é😀' }

  const browser = browse(t)
  const ad = advertise(t, { txt })

  t.alike((await waitForUp(browser, ad.name)).txt, txt)
})

// The Windows DNS API hands back TXT values cut at their first "=", so a=b
// arrives as a. Reading the raw TXT record with DnsQueryEx would fix it.
test.todo('txt keeps "=" in values', opts, async (t) => {
  const txt = { eq: 'a=b' }

  const browser = browse(t)
  const ad = advertise(t, { txt })

  t.alike((await waitForUp(browser, ad.name)).txt, txt)
})

test('no txt gives an empty txt', opts, async (t) => {
  const browser = browse(t)
  const ad = advertise(t)

  t.alike((await waitForUp(browser, ad.name)).txt, {})
})

test('two services at once', opts, async (t) => {
  const browser = browse(t)
  const a = advertise(t, { port: 4012, txt: { who: 'a' } })
  const b = advertise(t, { port: 4013, txt: { who: 'b' } })

  const [upA, upB] = await Promise.all([waitForUp(browser, a.name), waitForUp(browser, b.name)])

  t.alike([upA.port, upA.txt], [4012, { who: 'a' }])
  t.alike([upB.port, upB.txt], [4013, { who: 'b' }])
})

test('destroying one of two services leaves the other up', opts, async (t) => {
  const browser = browse(t)
  const a = advertise(t)
  const b = advertise(t)

  await Promise.all([waitForUp(browser, a.name), waitForUp(browser, b.name)])

  let downB = 0

  browser.on('down', (service) => {
    if (service.name === b.name) downB++
  })

  const downA = waitForDown(browser, a.name)

  a.destroy()

  await downA

  t.is(downB, 0)
})

test('two browsers at once', opts, async (t) => {
  const browsers = [browse(t), browse(t)]
  const ad = advertise(t)

  const ups = await Promise.all(browsers.map((browser) => waitForUp(browser, ad.name)))

  // Each may first hear the service on another interface, so only the
  // addresses can differ.
  const [a, b] = ups.map((service) => ({ ...service, addresses: null }))

  t.alike(a, b, 'both saw the same service')

  const downs = browsers.map((browser) => waitForDown(browser, ad.name))

  ad.destroy()

  t.alike(await Promise.all(downs), [
    { name: ad.name, type: TYPE },
    { name: ad.name, type: TYPE }
  ])
})

test('a browser of another type sees nothing of this one', opts, async (t) => {
  const other = browse(t, { type: '_bbwother._udp' })
  const events = countEvents(other)

  const browser = browse(t)
  const ad = advertise(t)

  await waitForUp(browser, ad.name)

  t.is(events.count, 0)
})

for (const code of ['LOCAL_NETWORK_DENIED', 'SERVICE_UNAVAILABLE', 'BROWSE_FAILED']) {
  test('a failure at start is emitted as error: ' + code, async (t) => {
    failStart(t, 'browse', code)

    // Listening only after new() works, as the error never comes synchronously.
    const err = await waitForEvent(browse(t), 'error')

    t.ok(err instanceof BonjourError)
    t.is(err.code, code)
  })
}

test('destroy() twice is safe', (t) => {
  const browser = browse(t)

  browser.destroy()

  t.execution(() => browser.destroy())
})

test('destroy() right after new() emits nothing', opts, async (t) => {
  const destroyed = browse(t)

  destroyed.destroy()

  const events = countEvents(destroyed)

  const browser = browse(t)
  const ad = advertise(t)

  await waitForUp(browser, ad.name)

  t.is(events.count, 0)
})

test('no events after destroy()', opts, async (t) => {
  const destroyed = browse(t)
  const browser = browse(t)
  const ad = advertise(t)

  await Promise.all([waitForUp(destroyed, ad.name), waitForUp(browser, ad.name)])

  destroyed.destroy()

  const events = countEvents(destroyed)
  const down = waitForDown(browser, ad.name)

  ad.destroy()

  await down

  t.is(events.count, 0)
})

test('destroy() from an up listener stops the events at once', opts, async (t) => {
  const destroyed = browse(t)
  const browser = browse(t)
  const a = advertise(t)
  const b = advertise(t)

  let ups = 0

  const first = new Promise((resolve) => {
    destroyed.on('up', () => {
      ups++
      destroyed.destroy()
      resolve()
    })
  })

  await Promise.all([first, waitForUp(browser, a.name), waitForUp(browser, b.name)])

  t.is(ups, 1)
})
