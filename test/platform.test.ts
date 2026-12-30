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
  const { Active, RotationSpeed } = Characteristic
  const refresh = () => intervals.forEach((fn) => fn())
  const written = () => unit.writes.map(({ values }) => values[0])

  it.each([
    [1, 25],
    [2, 50],
    [3, 75],
    [4, 100],
  ])('shows level %i as %i percent', async (level, percent) => {
    unit.set(Address.speedLevel, [level])
    const { fan } = await setup()
    const speed = fan().getCharacteristic(RotationSpeed)

    expect(await speed.handleGetRequest()).toBe(percent)
    await speed.handleSetRequest(percent)
    expect(written()).toEqual([level])
  })

  it('never turns a low percentage into off', async () => {
    const { fan } = await setup()

    await fan().getCharacteristic(RotationSpeed).handleSetRequest(4)
    expect(written()).toEqual([1])
  })

  it('replaces the 0-4 range of a fan cached by an earlier version', async () => {
    const { accessories, fan } = await setup()
    fan()
      .getCharacteristic(RotationSpeed)
      .setProps({
        format: 'int',
        unit: 'absolute',
        maxValue: 4,
        minStep: 1,
        validValues: [0, 1, 2, 3, 4],
      })

    const restored = await setup(accessories)
    const speed = restored.fan().getCharacteristic(RotationSpeed)
    expect(speed.props).toMatchObject({
      unit: 'percentage',
      minValue: 0,
      maxValue: 100,
      minStep: 25,
    })
    expect(speed.props.validValues).toBeUndefined()
    await speed.handleSetRequest(75)
    expect(written()).toEqual([3])
  })

  it('is refreshed without a request', async () => {
    const { fan } = await setup()

    unit.set(Address.speedLevel, [4])
    refresh()
    await vi.waitFor(() =>
      expect(fan().getCharacteristic(RotationSpeed).value).toBe(100),
    )
    expect(fan().getCharacteristic(Active).value).toBe(1)
  })

  // Home switches the fan on at 100 % if the speed is 0 while it is off
  it('keeps showing the last speed while it is off', async () => {
    unit.set(Address.speedLevel, [3])
    const { fan } = await setup()
    const active = fan().getCharacteristic(Active)
    const speed = fan().getCharacteristic(RotationSpeed)

    await active.handleSetRequest(0)
    refresh()
    await vi.waitFor(() => expect(speed.value).toBe(75))
    expect(await speed.handleGetRequest()).toBe(75)
    expect(await active.handleGetRequest()).toBe(0)

    await active.handleSetRequest(1)
    expect(written()).toEqual([0, 3])
  })

  it('switches on at the last speed after the slider was moved to 0', async () => {
    const { fan } = await setup()
    const speed = fan().getCharacteristic(RotationSpeed)

    await speed.handleSetRequest(75)
    await speed.handleSetRequest(0)
    await fan().getCharacteristic(Active).handleSetRequest(1)
    expect(written()).toEqual([3, 0, 3])
  })

  it('switches on at level 1 if the last speed is unknown', async () => {
    unit.set(Address.speedLevel, [0])
    const { fan } = await setup()

    await fan().getCharacteristic(Active).handleSetRequest(1)
    expect(written()).toEqual([1])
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
