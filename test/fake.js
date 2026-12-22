const test = require('brittle')
const { TYPE, browse, fakeBinding } = require('./helpers')

// The browser against a fake binding, for what a real network rarely shows.

const MAX_RESOLVING = 16
const MAX_WAITING = 256

// Each up and down, as [event, name]
function record(browser) {
  const events = []

  browser.on('up', (service) => events.push(['up', service.name]))
  browser.on('down', (service) => events.push(['down', service.name]))

  return events
}

test('the first of duplicate txt keys wins, in any case', (t) => {
  const fake = fakeBinding(t)
  const browser = browse(t)

  let txt = null

  browser.on('up', (service) => {
    txt = service.txt
  })

  fake.report('dupes')
  fake.answer(
    fake.resolves[0],
    ['10.0.0.7'],
    [
      ['tag', 'first'],
      ['flag', ''],
      ['tag', 'second'],
      ['TAG', 'third'],
      ['__proto__', 'kept']
    ]
  )

  t.alike(Object.entries(txt), [
    ['tag', 'first'],
    ['flag', ''],
    ['__proto__', 'kept']
  ])
})

test('a service that loses its addresses goes down, and up once it has one', (t) => {
  const fake = fakeBinding(t)
  const browser = browse(t)
  const events = record(browser)

  fake.report('host')
  fake.answer(fake.resolves[0])

  // Windows reports it again as it announces itself
  fake.report('host')
  fake.answer(fake.resolves[1], [])

  t.alike(events, [
    ['up', 'host'],
    ['down', 'host']
  ])

  fake.report('host', false)

  t.is(events.length, 2, 'no second down once it goes')

  fake.report('host')
  fake.answer(fake.resolves[2])

  t.alike(events.at(-1), ['up', 'host'])
})

test('a down from losing its addresses carries name and type', (t) => {
  const fake = fakeBinding(t)
  const browser = browse(t)

  let down = null

  browser.on('down', (service) => {
    down = service
  })

  fake.report('host')
  fake.answer(fake.resolves[0])
  fake.report('host')
  fake.answer(fake.resolves[1], [])

  t.alike(down, { name: 'host', type: TYPE })
})

test(`at most ${MAX_RESOLVING} resolves at once, and ${MAX_WAITING} names in line`, (t) => {
  const fake = fakeBinding(t)
  const browser = browse(t)
  const events = record(browser)

  for (let i = 0; i < 300; i++) fake.report('flood-' + i)

  t.is(fake.resolves.length, MAX_RESOLVING, 'no resolve past the bound')

  let most = 0

  while (fake.resolving().length > 0) {
    most = Math.max(most, fake.resolving().length)
    fake.answer(fake.resolving()[0])
  }

  t.is(most, MAX_RESOLVING, 'never more at once')
  t.is(events.length, MAX_RESOLVING + MAX_WAITING, 'the rest were dropped')
  t.alike(
    events.map(([, name]) => name),
    Array.from({ length: MAX_RESOLVING + MAX_WAITING }, (_, i) => 'flood-' + i),
    'in the order reported'
  )

  // Windows reports it again when it next announces itself
  fake.report('flood-299')
  fake.answer(fake.resolving()[0])

  t.alike(events.at(-1), ['up', 'flood-299'])
})

test('each browser has bounds of its own', (t) => {
  const fake = fakeBinding(t)
  const events = [record(browse(t)), record(browse(t))]

  for (let i = 0; i < 300; i++) {
    for (const browse of fake.browses) fake.report('flood-' + i, true, browse)
  }

  t.is(fake.resolving().length, 2 * MAX_RESOLVING)

  while (fake.resolving().length > 0) fake.answer(fake.resolving()[0])

  t.alike(
    events.map((e) => e.length),
    [MAX_RESOLVING + MAX_WAITING, MAX_RESOLVING + MAX_WAITING]
  )
})

test('names that never resolve leave nothing behind', (t) => {
  const fake = fakeBinding(t)
  const browser = browse(t)

  for (let i = 0; i < 300; i++) fake.report('flood-' + i)

  for (let i = 0; fake.resolving().length > 0; i++) {
    const handle = fake.resolving()[0]

    if (i % 2 === 0) fake.answer(handle, [])
    else handle.onerror.call(handle.ctx, 'BROWSE_FAILED', 'DnsServiceResolve failed (1460)')
  }

  t.is(browser._services.size, 0)
})

test('a name gone while resolving or in line gives up its place', (t) => {
  const fake = fakeBinding(t)
  const browser = browse(t)
  const events = record(browser)

  for (let i = 0; i < MAX_RESOLVING + 2; i++) fake.report('flood-' + i)

  fake.report('flood-0', false)

  t.ok(fake.resolves[0].closed, 'its resolve stopped')
  t.is(fake.resolving().length, MAX_RESOLVING, 'the next in line took its place')
  t.is(fake.resolves.at(-1).query, 'flood-' + MAX_RESOLVING + '.' + TYPE + '.local')

  fake.report('flood-' + (MAX_RESOLVING + 1), false)

  while (fake.resolving().length > 0) fake.answer(fake.resolving()[0])

  t.is(events.length, MAX_RESOLVING, 'all but the two gone')
  t.absent(events.some(([, name]) => name === 'flood-' + (MAX_RESOLVING + 1)))
})

test('a name reported again resolves once more, after those in line', (t) => {
  const fake = fakeBinding(t)
  const browser = browse(t)

  for (let i = 0; i < MAX_RESOLVING + 1; i++) fake.report('flood-' + i)

  // Twice while resolving, and twice while in line: once more each
  fake.report('flood-0')
  fake.report('flood-0')
  fake.report('flood-' + MAX_RESOLVING)

  fake.answer(fake.resolves[0])

  t.is(fake.resolves.at(-1).query, 'flood-' + MAX_RESOLVING + '.' + TYPE + '.local', 'line first')

  fake.answer(fake.resolving().find((handle) => handle.query.startsWith('flood-1.')))

  t.is(fake.resolves.at(-1).query, 'flood-0.' + TYPE + '.local', 'then once more')

  while (fake.resolving().length > 0) fake.answer(fake.resolving()[0])

  t.is(fake.resolves.length, MAX_RESOLVING + 2)
  t.is(browser._services.size, MAX_RESOLVING + 1)
})

test('a name the filter refuses never reaches a resolve', (t) => {
  const fake = fakeBinding(t)
  const heard = []
  const browser = browse(t, {
    filter: (name) => {
      heard.push(name)
      return name === 'refused' ? false : undefined
    }
  })
  const events = record(browser)

  fake.report('refused')
  fake.report('kept')
  fake.report('refused')
  fake.report('refused', false)

  t.alike(heard, ['refused', 'kept', 'refused'], 'given each name as it comes')
  t.alike(
    fake.resolves.map((handle) => handle.query),
    ['kept.' + TYPE + '.local'],
    'anything but false keeps it'
  )

  fake.answer(fake.resolves[0])

  t.alike(events, [['up', 'kept']])
  t.alike(browser[Symbol.for('bare.inspect')]().services, ['kept'])
})

test('names the filter refuses take no place in line', (t) => {
  const fake = fakeBinding(t)
  const browser = browse(t, { filter: (name) => !name.startsWith('refused-') })
  const events = record(browser)

  for (let i = 0; i < MAX_RESOLVING; i++) fake.report('kept-' + i)
  for (let i = 0; i < 1000; i++) fake.report('refused-' + i)
  for (let i = MAX_RESOLVING; i < MAX_RESOLVING + MAX_WAITING; i++) fake.report('kept-' + i)

  while (fake.resolving().length > 0) fake.answer(fake.resolving()[0])

  t.is(events.length, MAX_RESOLVING + MAX_WAITING, 'none dropped')
  t.absent(fake.resolves.some((handle) => handle.query.startsWith('refused-')))
})

test('Symbol.dispose destroys it', (t) => {
  const fake = fakeBinding(t)
  const browser = browse(t)

  fake.report('host')

  browser[Symbol.dispose]()

  t.ok(fake.browses[0].closed, 'its browse stopped')
  t.ok(fake.resolves[0].closed, 'its resolve stopped')
})

test('destroy() stops every resolve and the line', (t) => {
  const fake = fakeBinding(t)
  const browser = browse(t)

  for (let i = 0; i < MAX_RESOLVING + 2; i++) fake.report('flood-' + i)

  browser.destroy()

  t.is(fake.resolving().length, 0)
  t.is(fake.resolves.length, MAX_RESOLVING, 'none started from the line')
})
