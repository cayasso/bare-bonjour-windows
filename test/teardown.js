const test = require('brittle')
const { TYPE, uniqueName, browse, waitForUp, waitForDown, fixture } = require('./helpers')

const opts = { timeout: 30000 }

test('exit with a live advertiser and browser', opts, async (t) => {
  const name = uniqueName()

  const browser = browse(t)
  const up = waitForUp(browser, name)
  const down = waitForDown(browser, name)

  // The child exits once it browses its own service, with both still live.
  const exited = fixture('teardown-live.js', [name])

  await up

  t.alike(await exited, { code: 0, signal: 0 })
  t.alike(await down, { name, type: TYPE }, 'teardown deregistered it')
})

test('exit with an advertiser made during exit', opts, async (t) => {
  t.alike(await fixture('teardown-advertise.js', [uniqueName()]), { code: 0, signal: 0 })
})

test('exit with a browser made during exit', opts, async (t) => {
  t.alike(await fixture('teardown-browse.js'), { code: 0, signal: 0 })
})

test('exit right after destroy()', opts, async (t) => {
  t.alike(await fixture('teardown-destroy.js', [uniqueName()]), { code: 0, signal: 0 })
})
