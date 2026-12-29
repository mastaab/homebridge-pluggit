import * as hap from '@homebridge/hap-nodejs'
import type { API, Logging, PlatformAccessory } from 'homebridge'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../config.schema.json' with { type: 'json' }
import { PluggitPlatform } from '../src/platform.js'
import { PLATFORM_NAME, REFRESH_INTERVAL } from '../src/settings.js'
import { Address, FakeUnit } from './fake-unit.js'

const { Service, Characteristic } = hap
const MAC = '00:25:6f:12:34:56'

let unit: FakeUnit
let intervals: (() => void)[]

beforeEach(async () => {
  unit = new FakeUnit()
  await unit.start()
  intervals = []
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((
    fn: () => void,
    ms: number,
  ) => {
    expect(ms).toBe(REFRESH_INTERVAL)
    intervals.push(fn)
  }) as unknown as typeof setInterval)
})
afterEach(() => unit.stop())

async function setup(cached: PlatformAccessory[] = []) {
  const accessories = [...cached]
  const register = vi.fn(
    (_plugin: string, _platform: string, added: PlatformAccessory[]) =>
      void accessories.push(...added),
  )
  const api = {
    hap,
    platformAccessory: hap.Accessory,
    on: vi.fn(),
    registerPlatformAccessories: register,
    updatePlatformAccessories: vi.fn(),
  }
  const log = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const platform = new PluggitPlatform(
    log as unknown as Logging,
    { platform: PLATFORM_NAME, address: '192.0.2.1' },
    api as unknown as API,
  )
  cached.forEach((accessory) => platform.configureAccessory(accessory))
  await platform.bootstrap()
  expect(log.error).not.toHaveBeenCalled()

  const find = (name: string) => {
    const accessory = accessories.find((a) => a.displayName.startsWith(name))
    if (!accessory) throw new Error(`No accessory ${name}`)
    return accessory
  }
  const fan = () => {
    const service = find('Ventilation unit').getService(Service.Fanv2)
    if (!service) throw new Error('No fan')
    return service
  }
  const humidity = () => {
    const service = find('House Humidity').getService(Service.HumiditySensor)
    if (!service) throw new Error('No humidity sensor')
    return service.getCharacteristic(Characteristic.CurrentRelativeHumidity)
  }
  return { register, accessories, find, fan, humidity, log }
}

describe('accessories', () => {
  it('keeps the names and IDs that Home knows', async () => {
    const { accessories } = await setup()
    const uuid = (id: string) => hap.uuid.generate(id)

    // Changing any of these makes the accessory new in Home
    expect(accessories.map((a) => [a.displayName, a.UUID])).toEqual([
      [`Ventilation unit (AP310, ${MAC})`, uuid(MAC)],
      ['Outdoor T1', uuid(`${MAC}-t1`)],
      ['Exhaust T4', uuid(`${MAC}-t4`)],
      ['House Humidity', uuid(`${MAC}-humidity`)],
    ])
    expect(PLATFORM_NAME).toBe('Pluggit')
    expect(schema.pluginAlias).toBe(PLATFORM_NAME)
  })

  it('publishes the services of the unit', async () => {
    const { find } = await setup()
    const subtypes = find('Ventilation unit').services.map((s) => s.subtype)

    expect(subtypes.filter(Boolean)).toEqual([
      'manual',
      'away',
      't2',
      't3',
      'filterMaintenance',
    ])
  })

  it('reads T1 and T4 in their own accessories', async () => {
    const { find } = await setup()
    const read = (name: string) =>
      find(name)
        .getService(Service.TemperatureSensor)
        ?.getCharacteristic(Characteristic.CurrentTemperature)
        .handleGetRequest()

    expect(await read('Outdoor T1')).toBe(4.5)
    expect(await read('Exhaust T4')).toBe(7.5)
  })

  it('restores all accessories from the cache', async () => {
    const { accessories } = await setup()
    const restored = await setup(accessories)

    expect(restored.accessories).toHaveLength(4)
    expect(restored.register).not.toHaveBeenCalled()
  })

  it('removes T1 and T4 from a unit cached by version 1', async () => {
    const { accessories, find } = await setup()
    const old = find('Ventilation unit')
    old.addService(new Service.TemperatureSensor('Outdoor T1', 't1'))
    old.addService(new Service.TemperatureSensor('Exhaust T4', 't4'))

    const upgraded = await setup(accessories)
    const subtypes = upgraded.find('Ventilation unit').services
    expect(subtypes.some((s) => s.subtype === 't1')).toBe(false)
    expect(subtypes.some((s) => s.subtype === 't4')).toBe(false)
  })
})

describe('humidity', () => {
  it('is left out if the unit has no sensor', async () => {
    unit.set(Address.humidity, [0])
    const { accessories } = await setup()

    expect(accessories).toHaveLength(3)
  })

  it('is kept if a known sensor reads 0 at startup', async () => {
    const { accessories } = await setup()
    unit.set(Address.humidity, [0])

    const restored = await setup(accessories)
    expect(await restored.humidity().handleGetRequest()).toBe(0)
  })

  it('is refreshed without a request', async () => {
    const { humidity } = await setup()

    unit.set(Address.humidity, [63])
    intervals.forEach((refresh) => refresh())
    await vi.waitFor(() => expect(humidity().value).toBe(63))
  })
})

describe('fan', () => {
  it('is refreshed without a request', async () => {
    const { fan } = await setup()

    unit.set(Address.speedLevel, [4])
    intervals.forEach((refresh) => refresh())
    await vi.waitFor(() =>
      expect(fan().getCharacteristic(Characteristic.RotationSpeed).value).toBe(
        4,
      ),
    )
  })

  const switchOn = (fan: hap.Service) =>
    fan.getCharacteristic(Characteristic.Active).handleSetRequest(1)

  it('switches on at the last speed', async () => {
    const { fan } = await setup()

    unit.set(Address.speedLevel, [3])
    await fan().getCharacteristic(Characteristic.Active).handleSetRequest(0)
    expect(unit.writes.at(-1)?.values).toEqual([0, 0])

    await switchOn(fan())
    expect(unit.writes.at(-1)?.values).toEqual([3, 0])
  })

  it('switches on at level 1 if the last speed is unknown', async () => {
    unit.set(Address.speedLevel, [0])
    const { fan } = await setup()

    await switchOn(fan())
    expect(unit.writes.at(-1)?.values).toEqual([1, 0])
  })

  it('survives failed refreshes', async () => {
    const { log } = await setup()
    const { PluggitClient } = await import('../src/client/index.js')
    const offline = () => Promise.reject(new Error('offline'))
    vi.spyOn(PluggitClient.prototype, 'getSpeedLevel').mockImplementation(
      offline,
    )
    vi.spyOn(PluggitClient.prototype, 'getRelativeHumidity').mockImplementation(
      offline,
    )

    // An unhandled rejection fails the test run
    intervals.forEach((refresh) => refresh())
    await vi.waitFor(() => expect(log.debug).toHaveBeenCalledTimes(3))
  })
})
