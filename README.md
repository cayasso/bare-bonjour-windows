# bare-bonjour-windows

DNS-SD bindings for Bare on Windows, through the DNS-SD API built into Windows. Most apps use it through [`bare-bonjour`](https://github.com/cayasso/bare-bonjour).

```
npm i github:cayasso/bare-bonjour-windows
```

Needs Windows 10 version 1809 or later, with the DNS Client service running. Without it every object emits `error` with `SERVICE_UNAVAILABLE`.

## Usage

```js
const { Advertiser, Browser } = require('bare-bonjour-windows')

const browser = new Browser({ type: '_myapp._udp' })

browser.on('up', (service) => console.log('up', service))
browser.on('down', (service) => console.log('down', service))
browser.on('error', (err) => console.error(err.code, err.message))

const ad = new Advertiser({ type: '_myapp._udp', name: 'a1b2c3', port: 4000, txt: { tag: 'a1b2' } })

ad.on('advertise', (name) => console.log('advertised as', name))
ad.on('error', (err) => console.error(err.code, err.message))

// up { name: 'a1b2c3', type: '_myapp._udp', host: 'desktop-1.local', addresses: ['192.168.1.20'], port: 4000, txt: { tag: 'a1b2' } }

ad.destroy()

// down { name: 'a1b2c3', type: '_myapp._udp' }

browser.destroy()
```

## API

`new Advertiser({ type, name, port, txt })` and `new Browser({ type, filter })` work like the advertisements and browsers of [`bare-bonjour`](https://github.com/cayasso/bare-bonjour#api), with `type` in full, as in `_myapp._udp`. Used directly, a browser reports every address the system resolved: `bare-bonjour` adds the address checks, the limits, and suspend and resume. Errors are `BonjourError`s, also exported here; a `filter` that isn't a function throws a `TypeError`.

Windows cuts a txt value at its first `=`, so `a=b` arrives as `a`.

## Testing

```
npm test
```

## License

Apache-2.0
