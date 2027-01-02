import { ModbusTCPClient } from 'jsmodbus'
import { Socket } from 'net'
import pLimit from 'p-limit'

const CONNECT_TIMEOUT = 5000

/** The Modbus client rejects with objects that are not errors */
function toError(reason: unknown): Error {
  if (reason instanceof Error) {
    return reason
  }

  const { err, message } = (reason ?? {}) as { err?: string; message?: string }
  return new Error(`Modbus request failed (${err ?? message ?? 'unknown'})`)
}

const isTimeout = (reason: unknown) =>
  (reason as { err?: string } | undefined)?.err === 'Timeout'

export class ModBusConnection {
  readonly #modbus: ModbusTCPClient
  readonly #ipAddress: string
  readonly #limited = pLimit(1)
  readonly #socket: Socket

  constructor(ipAddress: string, socket = new Socket()) {
    this.#ipAddress = ipAddress
    this.#socket = socket
    this.#modbus = new ModbusTCPClient(this.#socket)
  }

  async request<T>(
    fn: (modbus: ModbusTCPClient) => T | Promise<T>,
  ): Promise<T> {
    return this.#limited(async () => {
      await this.ensureConnected()

      try {
        return await fn(this.#modbus)
      } catch (error) {
        // The unit may have restarted without closing the connection
        if (isTimeout(error)) {
          await this.#close()
        }

        throw toError(error)
      }
    })
  }

  async ensureConnected(): Promise<void> {
    if (this.#modbus.connectionState === 'offline') {
      await this.connect()
    }
  }

  async connect(): Promise<void> {
    const socket = this.#socket

    await new Promise<void>((resolve, reject) => {
      let failure = new Error('The connection was closed')

      const settle = () => {
        clearTimeout(timer)
        socket.off('connect', onConnect)
        socket.off('error', onError)
        socket.off('close', onClose)
      }
      const onConnect = () => {
        settle()
        resolve()
      }
      const onError = (error: Error) => {
        failure = error
      }
      // Always follows an error. The socket can be used again only after it.
      const onClose = () => {
        settle()
        reject(failure)
      }
      const timer = setTimeout(
        () => socket.destroy(new Error('No answer when connecting')),
        CONNECT_TIMEOUT,
      )

      socket.on('connect', onConnect)
      socket.on('error', onError)
      socket.on('close', onClose)
      socket.connect({ host: this.#ipAddress, port: 502 })
    })
  }

  async disconnect(): Promise<void> {
    await new Promise<void>((resolve) =>
      this.#socket.end(() => {
        resolve()
      }),
    )
  }

  async #close() {
    if (!this.#socket.destroyed) {
      await new Promise<void>((resolve) => {
        this.#socket.once('close', () => {
          resolve()
        })
        this.#socket.destroy()
      })
    }
  }
}
