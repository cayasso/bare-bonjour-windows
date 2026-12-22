const EventEmitter = require('bare-events')
const binding = require('../binding')
const { checkType, checkName, checkPort, checkTxt } = require('./check')
const { instanceOf } = require('./name')
const errors = require('./errors')

module.exports = exports = class Advertiser extends EventEmitter {
  constructor(opts = {}) {
    super()

    const { type, name, port, txt = {} } = opts

    checkType(type, 'type')
    checkName(name, 'name')
    checkPort(port, 'port')
    checkTxt(txt, 'txt')

    this.type = type
    this.name = name
    this.port = port
    this.txt = txt

    this._handle = null
    this._destroyed = false

    try {
      this._handle = binding.register(
        this,
        this._onregister,
        this._onerror,
        name + '.' + type + '.local',
        port,
        Object.entries(txt)
      )
    } catch (err) {
      queueMicrotask(() => this._onerror(err.code, err.message))
    }
  }

  // Windows deregisters in the background.
  destroy() {
    if (this._destroyed) return
    this._destroyed = true

    if (this._handle !== null) binding.close(this._handle)
  }

  [Symbol.dispose]() {
    this.destroy()
  }

  [Symbol.for('bare.inspect')]() {
    return {
      __proto__: { constructor: Advertiser },
      type: this.type,
      name: this.name,
      port: this.port,
      txt: this.txt
    }
  }

  _onregister(fullname) {
    this.name = instanceOf(fullname, this.type) || this.name
    this.emit('advertise', this.name)
  }

  _onerror(code, msg) {
    if (this._destroyed) return
    this.emit('error', errors[code](msg))
  }
}
