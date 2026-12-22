const os = require('bare-os')
const { spawn } = require('bare-subprocess')
const binding = require('../binding')
const { Advertiser, Browser } = require('..')

exports.isCI = !!os.getEnv('CI')

exports.TYPE = '_bbwtest._udp'

exports.uniqueName = function uniqueName(prefix = 'bbw-') {
  return prefix + Math.random().toString(16).slice(2, 10).padEnd(8, '0')
}

// Destroyed once the test ends.
exports.advertise = function advertise(t, opts = {}) {
  const ad = new Advertiser({ type: exports.TYPE, name: exports.uniqueName(), port: 4000, ...opts })
  t.teardown(() => ad.destroy())
  return ad
}

exports.browse = function browse(t, opts = {}) {
  const browser = new Browser({ type: exports.TYPE, ...opts })
  t.teardown(() => browser.destroy())
  return browser
}

// Resolves with the first event that passes filter. There is no timer: the
// test's own timeout bounds the wait.
exports.waitForEvent = function waitForEvent(emitter, name, filter = () => true) {
  return new Promise((resolve) => {
    emitter.on(name, function onevent(value) {
      if (!filter(value)) return

      emitter.off(name, onevent)
      resolve(value)
    })
  })
}

exports.waitForUp = function waitForUp(browser, name) {
  return exports.waitForEvent(browser, 'up', (service) => service.name === name)
}

exports.waitForDown = function waitForDown(browser, name) {
  return exports.waitForEvent(browser, 'down', (service) => service.name === name)
}

// Counts the events emitted from now on.
exports.countEvents = function countEvents(emitter) {
  const counter = { count: 0 }

  for (const name of ['advertise', 'up', 'down', 'error']) emitter.on(name, () => counter.count++)

  return counter
}

// Makes the binding fail to start as Windows would, until the test ends.
exports.failStart = function failStart(t, fn, code) {
  const original = binding[fn]

  binding[fn] = () => {
    const err = new Error(code + ' at start')
    err.code = code
    throw err
  }

  t.teardown(() => {
    binding[fn] = original
  })
}

// Stands in for the binding's browse, resolve and close until the test ends,
// keeping each call for the test to answer as Windows would.
exports.fakeBinding = function fakeBinding(t) {
  const original = { browse: binding.browse, resolve: binding.resolve, close: binding.close }
  const fake = { browses: [], resolves: [] }

  binding.browse = (ctx, onbrowse, onerror, query) => {
    const handle = { ctx, onbrowse, onerror, query, closed: false }
    fake.browses.push(handle)
    return handle
  }

  binding.resolve = (ctx, onresolve, onerror, query) => {
    const handle = { ctx, onresolve, onerror, query, closed: false }
    fake.resolves.push(handle)
    return handle
  }

  binding.close = (handle) => {
    handle.closed = true
  }

  // Windows reports a name, there or gone, to the last browser made or another.
  fake.report = (name, add = true, browse = fake.browses[fake.browses.length - 1]) => {
    browse.onbrowse.call(browse.ctx, add, name + '.' + exports.TYPE + '.local')
  }

  // The resolves still waiting for an answer.
  fake.resolving = () => fake.resolves.filter((handle) => !handle.closed)

  fake.answer = (handle, addresses = ['10.0.0.7'], txt = []) => {
    handle.onresolve.call(handle.ctx, 'fake.local', 4000, addresses, txt)
  }

  // Last, as the browsers made in the test close their fake handles first.
  t.teardown(() => Object.assign(binding, original), { order: Infinity })

  return fake
}

// Runs a fixture in a child Bare and resolves with how it exited.
exports.fixture = function fixture(name, args = []) {
  const child = spawn(os.execPath(), [require.resolve('./fixtures/' + name), ...args], {
    stdio: ['ignore', 'inherit', 'inherit']
  })

  return new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
}
