import * as hap from '@homebridge/hap-nodejs'
import type { API, Logging, PlatformAccessory } from 'homebridge'
import { createServer, Socket, type AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ModBusConnection } from '../src/client/connection-manager.js'
import { PluggitClient } from '../src/client/index.js'
import { NetScan } from '../src/net-scan/index.js'
import { PluggitPlatform } from '../src/platform.js'
import { FakeUnit } from './fake-unit.js'

const { Service, Characteristic } = hap

class TestAccessory extends hap.Accessory {
  context = {}
}

let unit: FakeUnit
let retries: { fn: () => void; delay: number }[]
let intervals: (() => void)[]

beforeEach(async () => {
  unit = new FakeUnit()
  await unit.start()
  retries = []
  intervals = []
  const original = globalThis.setTimeout
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
    fn: () => void,
    delay: number,
  ) => {
    if (delay >= 10_000) {
      retries.push({ fn, delay })
      return
    }
    // The time limits of 5 seconds
    return original(fn, delay >= 5000 ? 150 : delay)
  }) as unknown as typeof setTimeout)
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void) => {
    intervals.push(fn)
  }) as unknown as typeof setInterval)
})
afterEach(() => unit.stop())

function createPlatform(config: object, cached: PlatformAccessory[] = []) {
  const accessories = [...cached]
  const log = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const platform = new PluggitPlatform(
    log as unknown as Logging,
    { platform: 'Pluggit', ...config },
    {
      hap,
      platformAccessory: TestAccessory,
      on: vi.fn(),
      registerPlatformAccessories: (
        _plugin: string,
        _platform: string,
        added: PlatformAccessory[],
      ) => void accessories.push(...added),
      updatePlatformAccessories: vi.fn(),
    } as unknown as API,
  )
  cached.forEach((accessory) => platform.configureAccessory(accessory))
  return { platform, log, accessories }
}

const goOffline = () =>
  vi
    .spyOn(PluggitClient.prototype, 'getMacAddress')
    .mockRejectedValue(new Error('offline'))

describe('a unit that is not reachable at startup', () => {
  it('is tried again, with longer pauses', async () => {
    const offline = goOffline()
    const { platform, log, accessories } = createPlatform({
      address: '192.0.2.1',
    })
    await platform.bootstrap()

    for (const count of [2, 3, 4, 5]) {
      retries.at(-1)?.fn()
      await vi.waitFor(() => expect(retries).toHaveLength(count))
    }
    expect(retries.map(({ delay }) => delay / 1000)).toEqual([
      10, 30, 60, 300, 300,
    ])
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(accessories).toEqual([])

    offline.mockRestore()
    retries.at(-1)?.fn()
    await vi.waitFor(() => expect(accessories).toHaveLength(4))
    expect(retries).toHaveLength(5)
    expect(intervals).toHaveLength(2)
  })

  it('shows no response until it is found', async () => {
    const first = createPlatform({ address: '192.0.2.1' })
    await first.platform.bootstrap()

    const offline = goOffline()
    const { platform, accessories } = createPlatform(
      { address: '192.0.2.1' },
      first.accessories,
    )
    await platform.bootstrap()
    const fan = accessories[0]?.getService(Service.Fanv2)
    const active = fan?.getCharacteristic(Characteristic.Active)
    const failure = hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE
    await expect(active?.handleGetRequest()).rejects.toBe(failure)
    await expect(active?.handleSetRequest(0)).rejects.toBe(failure)

    offline.mockRestore()
    retries[0]?.fn()
    await vi.waitFor(async () =>
      expect(await active?.handleGetRequest()).toBe(1),
    )
    for (const accessory of accessories) {
      for (const { characteristics } of accessory.services) {
        for (const characteristic of characteristics) {
          if (characteristic.props.perms.includes(hap.Perms.PAIRED_READ)) {
            await characteristic.handleGetRequest()
          }
        }
      }
    }
  })
})

describe('settings', () => {
  it.each([undefined, ''])('can be missing (%j)', async (address) => {
    const { platform, log } = createPlatform({ address })
    await platform.bootstrap()
    expect(log.info).toHaveBeenCalledWith('Plugin is not configured')
  })

  it.each(['192.168.0.0/40', '10.0.0.0/8', 'pluggit', 42])(
    'with the address %j are reported and not tried again',
    async (address) => {
      const { platform, log } = createPlatform({ address })
      await platform.bootstrap()
      expect(log.error).toHaveBeenCalledTimes(1)
      expect(retries).toEqual([])
    },
  )

  it('can have a network in which another device answers too', async () => {
    const real = PluggitClient.prototype.getMacAddress
    let calls = 0
    vi.spyOn(PluggitClient.prototype, 'getMacAddress').mockImplementation(
      function (this: PluggitClient) {
        return calls++ ? real.call(this) : Promise.reject(new Error('other'))
      },
    )
    vi.spyOn(NetScan.prototype, 'scan').mockResolvedValue([
      '192.0.2.1',
      '192.0.2.2',
    ])
    const { platform, log, accessories } = createPlatform({
      address: '192.0.2.0/30',
    })
    await platform.bootstrap()
    expect(log.warn.mock.calls[0]?.[0]).toContain('No Pluggit unit at')
    expect(accessories).toHaveLength(4)
    expect(retries).toEqual([])
  })
})

describe('a unit that stops answering', () => {
  it('is logged once, and when it is back', async () => {
    const { platform, log } = createPlatform({ address: '192.0.2.1' })
    await platform.bootstrap()
    const offline = vi
      .spyOn(PluggitClient.prototype, 'getUnitState')
      .mockRejectedValue(new Error('offline'))
    const failures = () =>
      log.debug.mock.calls.filter(([m]) => m === 'Failed to refresh the unit:')

    for (const count of [1, 2, 3, 4]) {
      intervals.forEach((fn) => fn())
      await vi.waitFor(() => expect(failures()).toHaveLength(count))
      expect(log.warn).toHaveBeenCalledTimes(count < 3 ? 0 : 1)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(log.warn).toHaveBeenCalledWith('The unit does not answer: offline')

    offline.mockRestore()
    intervals.forEach((fn) => fn())
    await vi.waitFor(() =>
      expect(log.info).toHaveBeenCalledWith('The unit answers again'),
    )
  })
})

describe('connection', () => {
  const read = (connection: ModBusConnection) =>
    connection.request((modbus) => modbus.readHoldingRegisters(0, 1))

  it('gives up when nothing answers, and can be used again', async () => {
    const connect = vi
      .spyOn(Socket.prototype, 'connect')
      .mockImplementationOnce(function (this: Socket) {
        return this
      })
    const connection = new ModBusConnection('192.0.2.1')

    await expect(read(connection)).rejects.toThrow('No answer when connecting')
    await expect(read(connection)).resolves.toBeDefined()
    expect(connect).toHaveBeenCalledTimes(2)
    await connection.disconnect()
  })

  it('is opened again after a request without an answer', async () => {
    const sockets: Socket[] = []
    const silent = createServer((socket) => void sockets.push(socket))
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
    const { port } = silent.address() as AddressInfo
    const real = Socket.prototype.connect as (...args: unknown[]) => Socket
    vi.spyOn(Socket.prototype, 'connect').mockImplementationOnce(function (
      this: Socket,
    ) {
      return real.call(this, { host: '127.0.0.1', port })
    })
    const connection = new ModBusConnection('192.0.2.1')

    await expect(read(connection)).rejects.toThrow('Timeout')
    await expect(read(connection)).resolves.toBeDefined()
    await connection.disconnect()
    sockets.forEach((socket) => socket.destroy())
    silent.close()
  })

  it('survives refused connections', async () => {
    unit.stop()
    const connection = new ModBusConnection('127.0.0.1')
    for (let i = 0; i < 3; i++) {
      await expect(read(connection)).rejects.toThrow('ECONNREFUSED')
    }
  })
})
