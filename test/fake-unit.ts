import { createServer, Socket, type AddressInfo } from 'node:net'
import { vi } from 'vitest'

/** Wire addresses, one below the register numbers in the Pluggit document */
export const Address = {
  systemId: 2,
  serialNumber: 4,
  systemName: 8,
  macAddress: 40,
  t1: 133,
  t2: 135,
  t3: 137,
  t4: 139,
  unitMode: 168,
  humidity: 196,
  speedLevel: 324,
  filterDays: 554,
} as const

/** A Modbus TCP server with the registers of an AP310 */
export class FakeUnit {
  readonly registers = new Map<number, number>()
  readonly writes: { address: number; values: number[] }[] = []
  readonly #server = createServer((socket) => {
    socket.on('error', () => undefined)
    socket.on('data', (request) => socket.write(this.#respond(request)))
  })

  constructor() {
    this.set(Address.systemId, [0, 0x0200]) // AP310
    this.set(Address.serialNumber, [1234, 0])
    this.set(Address.macAddress, [0x0025, 0, 0x3456, 0x6f12])
    this.setText(Address.systemName, 'Ventilation unit')
    this.setFloat(Address.t1, 4.5)
    this.setFloat(Address.t2, 19.5)
    this.setFloat(Address.t3, 21.5)
    this.setFloat(Address.t4, 7.5)
    this.set(Address.humidity, [47])
    this.set(Address.speedLevel, [2])
    this.set(Address.filterDays, [200])
  }

  set(address: number, values: number[]) {
    values.forEach((value, i) => this.registers.set(address + i, value))
  }

  setFloat(address: number, value: number) {
    const buffer = Buffer.alloc(4)
    buffer.writeFloatBE(value)
    this.set(address, [buffer.readUInt16BE(0), buffer.readUInt16BE(2)])
  }

  setText(address: number, text: string) {
    const buffer = Buffer.alloc(32)
    buffer.write(text)
    buffer.swap16()
    for (let i = 0; i < 16; i++) {
      this.set(address + i, [buffer.readUInt16BE(i * 2)])
    }
  }

  /** Starts the server and redirects connections to port 502 to it */
  async start() {
    await new Promise<void>((resolve) =>
      this.#server.listen(0, '127.0.0.1', resolve),
    )
    const { port } = this.#server.address() as AddressInfo
    const connect = Socket.prototype.connect as (...args: unknown[]) => Socket
    vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (
      this: Socket,
      ...args: unknown[]
    ) {
      const [options, ...rest] = args
      const isUnit = (options as { port?: number }).port === 502
      return connect.call(
        this,
        isUnit ? { host: '127.0.0.1', port } : options,
        ...rest,
      )
    })
  }

  stop() {
    vi.restoreAllMocks()
    this.#server.close()
  }

  #respond(request: Buffer): Buffer {
    const address = request.readUInt16BE(8)
    const count = request.readUInt16BE(10)

    if (request[7] === 16) {
      const values = Array.from({ length: count }, (_, i) =>
        request.readUInt16BE(13 + i * 2),
      )
      this.writes.push({ address, values })
      this.set(address, values)
      const response = Buffer.from(request.subarray(0, 12))
      response.writeUInt16BE(6, 4)
      return response
    }

    const response = Buffer.alloc(9 + count * 2)
    request.copy(response, 0, 0, 8)
    response.writeUInt16BE(3 + count * 2, 4)
    response[8] = count * 2
    for (let i = 0; i < count; i++) {
      response.writeUInt16BE(this.registers.get(address + i) ?? 0, 9 + i * 2)
    }
    return response
  }
}
