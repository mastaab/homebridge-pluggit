import { Socket } from 'net'
import { Netmask } from 'netmask'
import pLimit, { type LimitFunction } from 'p-limit'

/** 65,534 addresses */
const MIN_PREFIX = 16

export interface NetScanOptions {
  /** @default: 500 */
  concurrency?: number

  /** @default 500 */
  timeout?: number
}

export class NetScan {
  readonly #addresses: string[] = []
  readonly #limited: LimitFunction
  readonly #timeout: number

  constructor(
    cidr: string,
    { concurrency = 500, timeout = 500 }: NetScanOptions = {},
  ) {
    this.#limited = pLimit(concurrency)
    this.#timeout = timeout

    const network = new Netmask(cidr)

    if (network.bitmask < MIN_PREFIX) {
      throw new Error(`The network ${cidr} is too large to be searched`)
    }

    network.forEach((ip) => {
      this.#addresses.push(ip)
    })
  }

  async scan(port: number): Promise<string[]> {
    const scans = this.#addresses.map((address) =>
      this.#limited(() => this.#scan(address, port)),
    )

    const results = await Promise.all(scans)

    return results.filter(
      (result): result is string => typeof result === 'string',
    )
  }

  async #scan(ipAddress: string, port: number): Promise<string | undefined> {
    return new Promise((resolve) => {
      const socket = new Socket()

      socket.on('connect', () => {
        socket.end()
      })

      socket.on('timeout', () => {
        socket.end()
        resolve(undefined)
      })

      socket.on('close', () => {
        resolve(ipAddress)
      })
      socket.on('error', () => {
        resolve(undefined)
      })

      socket.setTimeout(this.#timeout)
      socket.connect(port, ipAddress)
    })
  }
}
