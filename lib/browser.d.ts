import { EventEmitter, EventMap } from 'bare-events'
import BonjourError from './errors'

export interface BrowserOptions {
  /** `_<service>._udp` or `_<service>._tcp`. */
  type: string
  /** Given each name as it's found; one it returns `false` for is never resolved. */
  filter?: (name: string) => boolean
}

export interface Service {
  name: string
  type: string
  host: string
  /** IPv4 first; link local IPv6 carries its interface index, as in `fe80::1%12`. */
  addresses: string[]
  port: number
  txt: { [key: string]: string }
}

export interface BrowserEventMap extends EventMap {
  /** Emitted once a service resolves, and again when its addresses, port or txt change. */
  up: [service: Service]
  down: [service: Pick<Service, 'name' | 'type'>]
  error: [error: BonjourError]
}

export default class Browser extends EventEmitter<BrowserEventMap> {
  /** Starts browsing at once. */
  constructor(opts: BrowserOptions)

  readonly type: string

  /** Stop browsing. No event is emitted after. */
  destroy(): void

  [Symbol.dispose](): void
}
