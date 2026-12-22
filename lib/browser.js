const EventEmitter = require('bare-events')
const binding = require('../binding')
const { checkType, checkFunction } = require('./check')
const { instanceOf } = require('./name')
const errors = require('./errors')

// Anyone on the network can make up names, so the resolves at once and the
// names in line are bounded per browser. Past the line the newest is dropped.
const MAX_RESOLVING = 16
const MAX_WAITING = 256

module.exports = exports = class Browser extends EventEmitter {
  constructor(opts = {}) {
    super()

    const { type, filter } = opts

    checkType(type, 'type')
    if (filter !== undefined) checkFunction(filter, 'filter')

    this.type = type

    this._filter = filter
    this._handle = null
    this._services = new Map()
    this._resolving = 0
    this._waiting = new Set()
    this._destroyed = false

    try {
      this._handle = binding.browse(this, this._onbrowse, this._onerror, type + '.local')
    } catch (err) {
      queueMicrotask(() => this._onerror(err.code, err.message))
    }
  }

  destroy() {
    if (this._destroyed) return
    this._destroyed = true

    this._waiting.clear()

    for (const service of this._services.values()) service.close()

    if (this._handle !== null) binding.close(this._handle)
  }

  [Symbol.dispose]() {
    this.destroy()
  }

  [Symbol.for('bare.inspect')]() {
    return {
      __proto__: { constructor: Browser },
      type: this.type,
      services: [...this._services.keys()]
    }
  }

  // Windows reports a service each time it announces itself, so each report
  // resolves it again, and `up` fires again if anything changed. A name the
  // filter refuses is left as if never heard.
  _onbrowse(add, fullname) {
    const name = instanceOf(fullname, this.type)

    if (name === null) return

    let service = this._services.get(name)

    if (add) {
      if (service === undefined) {
        if (this._filter !== undefined && this._filter(name) === false) return

        service = new Service(this, name)
        this._services.set(name, service)
      }

      this._resolve(service)
      return
    }

    if (service === undefined) return

    this._services.delete(name)
    this._waiting.delete(service)

    service.close()
    service.down()

    this._next()
  }

  _resolve(service) {
    if (service.resolving) {
      service.again = true
    } else if (this._waiting.size < MAX_WAITING) {
      this._waiting.add(service)
      this._next()
    } else if (!this._waiting.has(service) && !service.up) {
      this._services.delete(service.name)
    }
  }

  _next() {
    while (this._resolving < MAX_RESOLVING && this._waiting.size > 0) {
      const [service] = this._waiting

      this._waiting.delete(service)

      service.resolve()
    }
  }

  // A resolve ended. One reported meanwhile goes again behind those in line,
  // and one that isn't up is forgotten until it's reported again.
  _ondone(service) {
    if (this._destroyed) return

    this._next()

    if (service.again) this._resolve(service)
    else if (!service.up) this._services.delete(service.name)
  }

  _onerror(code, msg) {
    if (this._destroyed) return
    this.emit('error', errors[code](msg))
  }
}

// A browsed service, resolved once for each time Windows reports it.
class Service {
  constructor(browser, name) {
    this.browser = browser
    this.name = name
    this.up = false
    this.again = false

    this._handle = null
    this._last = null
  }

  get resolving() {
    return this._handle !== null
  }

  resolve() {
    this.again = false

    try {
      this._handle = binding.resolve(
        this,
        this._onresolve,
        this._onerror,
        this.name + '.' + this.browser.type + '.local'
      )
    } catch (err) {
      return this._onerror(err.code, err.message)
    }

    this.browser._resolving++
  }

  close() {
    if (this._handle === null) return

    binding.close(this._handle)
    this._handle = null

    this.browser._resolving--
  }

  down() {
    if (!this.up) return

    this.up = false
    this._last = null

    this.browser.emit('down', { name: this.name, type: this.browser.type })
  }

  // A service with no address left is down until it has one again.
  _onresolve(host, port, addresses, txt) {
    this.close()

    if (addresses.length === 0) this.down()
    else this._update(host, port, addresses, txt)

    this.browser._ondone(this)
  }

  _update(host, port, addresses, txt) {
    const service = {
      name: this.name,
      type: this.browser.type,
      host,
      addresses: addresses.toSorted((a, b) => a.includes(':') - b.includes(':')),
      port,
      txt: toTxt(txt)
    }

    const key = JSON.stringify(service)

    if (key === this._last) return

    this._last = key
    this.up = true

    this.browser.emit('up', service)
  }

  // A service that left before it resolved isn't the browser's failure; it
  // resolves again when it next announces itself.
  _onerror(code, msg) {
    this.close()

    if (code === 'LOCAL_NETWORK_DENIED' || code === 'SERVICE_UNAVAILABLE') {
      this.browser._onerror(code, msg)
    }

    this.browser._ondone(this)
  }
}

// RFC 6763 §6.4: keys ignore case, and only the first of a repeated key counts.
function toTxt(entries) {
  const txt = new Map()

  for (const [key, value] of entries) {
    const lower = key.toLowerCase()

    if (!txt.has(lower)) txt.set(lower, [key, value])
  }

  return Object.fromEntries(txt.values())
}
