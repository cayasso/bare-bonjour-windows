import { EventEmitter, EventMap } from 'bare-events'
import BonjourError from './errors'

export interface AdvertiserOptions {
  /** `_<service>._udp` or `_<service>._tcp`. */
  type: string
  /** At most 63 bytes of UTF-8. */
  name: string
  /** 1 to 65535. */
  port: number
  /** At most 255 bytes per `key=value` entry. */
  txt?: { [key: string]: string }
}

export interface AdvertiserEventMap extends EventMap {
  /** Emitted once registered, with the name Windows registered. */
  advertise: [name: string]
  error: [error: BonjourError]
}

export default class Advertiser extends EventEmitter<AdvertiserEventMap> {
  /** Starts advertising at once. */
  constructor(opts: AdvertiserOptions)

  readonly type: string
  /** The registered name, once `advertise` is emitted. */
  readonly name: string
  readonly port: number
  readonly txt: { [key: string]: string }

  /** Stop advertising. No event is emitted after. */
  destroy(): void

  [Symbol.dispose](): void
}
