import * as hap from '@homebridge/hap-nodejs'
import type { API, Logging, PlatformAccessory } from 'homebridge'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import schema from '../config.schema.json' with { type: 'json' }
import { PluggitPlatform } from '../src/platform.js'
import { PLATFORM_NAME, REFRESH_INTERVAL } from '../src/settings.js'
import { UnitModeWrite } from '../src/client/index.js'
import { Address, FakeUnit } from './fake-unit.js'

const { Service, Characteristic } = hap
const MAC = '00:25:6f:12:34:56'

/** Homebridge adds a context that is kept in its cache */
class TestAccessory extends hap.Accessory {
  context = {}
}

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

async function setup(cached: PlatformAccessory[] = [], config: object = {}) {
  const accessories = [...cached]
  const register = vi.fn(
    (_plugin: string, _platform: string, added: PlatformAccessory[]) =>
      void accessories.push(...added),
  )
  const api = {
    hap,
    platformAccessory: TestAccessory,
    on: vi.fn(),
    registerPlatformAccessories: register,
    updatePlatformAccessories: vi.fn(),
  }
  const log = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const platform = new PluggitPlatform(
    log as unknown as Logging,
    { platform: PLATFORM_NAME, address: '192.0.2.1', ...config },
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

const refresh = () => intervals.forEach((fn) => fn())
const writtenTo = (address: number) =>
  unit.writes.filter((w) => w.address === address).map((w) => w.values[0])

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
      'automatic',
      'away',
      'weekProgram',
      'nightMode',
      'bypass',
      't2',
      't3',
      'filterMaintenance',
      'alarm',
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
  const written = () => writtenTo(Address.speedLevel)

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

describe('modes', () => {
  const { Active, On, RotationSpeed, TargetFanState } = Characteristic
  const { Demand, Manual, WeekProgram } = UnitModeWrite
  const modes = () => writtenTo(Address.unitMode)

  async function setupModes(config: object = {}, cached?: PlatformAccessory[]) {
    const result = await setup(cached, config)
    const service = (id: string) =>
      result.find('Ventilation unit').services.find((s) => s.subtype === id)
    const on = (id: string) => {
      const found = service(id)
      if (!found) throw new Error(`No switch ${id}`)
      return found.getCharacteristic(On)
    }
    const fan = (type: typeof Active | typeof RotationSpeed) =>
      result.fan().getCharacteristic(type)
    return { ...result, service, on, fan }
  }

  it.each([
    ['away', Demand, 0x0010, 0x8010],
    ['weekProgram', Demand, 0x0008, 0x0002],
    ['nightMode', Demand, 0x0020, 0x8020],
    ['bypass', Demand, 0x0080, 0x8080],
    ['fireplace', Demand, 0x0040, 0x8040],
    ['summer', Demand, 0x0800, 0x8800],
  ])('switches %s on and off', async (id, before, start, end) => {
    unit.selectMode(before)
    const { on } = await setupModes({ fireplaceMode: true, summerMode: true })
    refresh()
    await vi.waitFor(() => expect(on('automatic').value).toBe(true))
    expect(await on(id).handleGetRequest()).toBe(false)

    await on(id).handleSetRequest(true)
    expect(await on(id).handleGetRequest()).toBe(true)
    await on(id).handleSetRequest(false)
    expect(await on(id).handleGetRequest()).toBe(false)
    expect(modes()).toEqual([start, end])
  })

  it('switches automatic off and on', async () => {
    unit.selectMode(Demand)
    const { on } = await setupModes()
    expect(await on('automatic').handleGetRequest()).toBe(true)

    await on('automatic').handleSetRequest(false)
    expect(await on('automatic').handleGetRequest()).toBe(false)
    expect(unit.state).toBe(1)
    await on('automatic').handleSetRequest(true)
    expect(await on('automatic').handleGetRequest()).toBe(true)
    expect(modes()).toEqual([Manual, Demand])
  })

  it('shows only the mode that is running', async () => {
    unit.selectMode(Demand)
    const { on, fan } = await setupModes()
    const target = fan(TargetFanState as unknown as typeof Active)
    const shown = async () =>
      Promise.all(
        ['automatic', 'weekProgram', 'away'].map((id) =>
          on(id).handleGetRequest(),
        ),
      )
    expect(await shown()).toEqual([true, false, false])

    await on('weekProgram').handleSetRequest(true)
    expect(await shown()).toEqual([false, true, false])
    // Home only knows manual and automatic for a fan
    expect(await target.handleGetRequest()).toBe(1)

    await on('automatic').handleSetRequest(false)
    expect(await shown()).toEqual([false, true, false])

    await on('away').handleSetRequest(true)
    expect(await shown()).toEqual([false, false, true])

    await on('automatic').handleSetRequest(true)
    expect(await shown()).toEqual([true, false, false])

    await on('automatic').handleSetRequest(false)
    expect(await shown()).toEqual([false, false, false])
    expect(await target.handleGetRequest()).toBe(0)
  })

  it('replaces the manual switch of earlier versions', async () => {
    const { find, accessories } = await setupModes()
    find('Ventilation unit').addService(new Service.Switch('Manual', 'manual'))

    const { service } = await setupModes({}, accessories)
    expect(service('manual')).toBeUndefined()
    expect(service('automatic')).toBeDefined()
  })

  it('names the switches for Home and keeps names that were changed', async () => {
    const names = (accessory: PlatformAccessory) =>
      Object.fromEntries(
        accessory.services
          .filter((s) => s.testCharacteristic(Characteristic.ConfiguredName))
          .map((s) => [
            s.subtype,
            s.getCharacteristic(Characteristic.ConfiguredName).value,
          ]),
      )
    const { find, service, accessories } = await setupModes()
    expect(names(find('Ventilation unit'))).toEqual({
      automatic: 'Automatic',
      away: 'Away',
      weekProgram: 'Week Program',
      nightMode: 'Night Mode',
      bypass: 'Bypass',
      t2: 'Supply T2',
      t3: 'Extract T3',
      filterMaintenance: 'Pluggit Filter',
      alarm: 'Alarm',
    })

    await service('nightMode')
      ?.getCharacteristic(Characteristic.ConfiguredName)
      .handleSetRequest('Nachtmodus')
    const restarted = await setupModes({}, accessories)
    expect(names(restarted.find('Ventilation unit'))).toMatchObject({
      nightMode: 'Nachtmodus',
    })
  })

  it('names switches that were cached without a name for Home', async () => {
    const { service, accessories } = await setupModes()
    const bypass = service('bypass')
    bypass?.removeCharacteristic(
      bypass.getCharacteristic(Characteristic.ConfiguredName),
    )

    const restarted = await setupModes({}, accessories)
    expect(
      restarted
        .service('bypass')
        ?.getCharacteristic(Characteristic.ConfiguredName).value,
    ).toBe('Bypass')
  })

  it('leaves the mode alone when a mode that is not running is ended', async () => {
    unit.selectMode(Demand)
    const { on } = await setupModes({ fireplaceMode: true, summerMode: true })

    await on('automatic').handleSetRequest(true)
    for (const id of ['away', 'weekProgram', 'fireplace', 'summer']) {
      await on(id).handleSetRequest(false)
    }
    expect(modes()).toEqual([])
  })

  it('only offers fireplace and summer mode if they are configured', async () => {
    const enabled = await setupModes({ fireplaceMode: true, summerMode: true })
    expect(enabled.service('summer')).toBeDefined()

    const disabled = await setupModes({}, enabled.accessories)
    expect(disabled.service('fireplace')).toBeUndefined()
    expect(disabled.service('summer')).toBeUndefined()
    expect(schema.schema.properties.summerMode.default).toBe(false)
  })

  it('removes the automatic switch only if that is configured', async () => {
    const shown = await setupModes()
    expect(shown.service('automatic')).toBeDefined()
    expect(schema.schema.properties.automaticSwitch.default).toBe(true)

    const { service, fan } = await setupModes(
      { automaticSwitch: false },
      shown.accessories,
    )
    expect(service('automatic')).toBeUndefined()
    expect(service('away')).toBeDefined()

    await fan(TargetFanState as unknown as typeof Active).handleSetRequest(1)
    expect(unit.state).toBe(2)
  })

  it('has no bypass switch if the unit has no bypass', async () => {
    unit.set(Address.systemId, [0x35f3])
    expect((await setupModes()).service('bypass')).toBeUndefined()
  })

  it.each([Demand, WeekProgram])(
    'returns from manual to mode %i, also after a restart',
    async (mode) => {
      unit.selectMode(mode)
      const { fan, accessories, find } = await setupModes()
      refresh()
      await vi.waitFor(() =>
        expect(find('Ventilation unit').context['automaticMode']).toBe(mode),
      )
      await fan(TargetFanState as unknown as typeof Active).handleSetRequest(0)

      const restarted = await setupModes({}, accessories)
      await restarted
        .fan(TargetFanState as unknown as typeof Active)
        .handleSetRequest(1)
      expect(modes()).toEqual([Manual, mode])
    },
  )

  it.each([
    [47, Demand],
    [0, WeekProgram],
  ])(
    'leaves manual at %i %% humidity, mode %i, if no other is known',
    async (humidity, mode) => {
      unit.set(Address.humidity, [humidity])
      const { fan } = await setupModes()

      await fan(TargetFanState as unknown as typeof Active).handleSetRequest(1)
      expect(modes()).toEqual([mode])
    },
  )

  it('shows and sets manual and automatic on the fan', async () => {
    unit.selectMode(Demand)
    const { fan } = await setupModes()
    const target = fan(TargetFanState as unknown as typeof Active)

    expect(await target.handleGetRequest()).toBe(1)
    await target.handleSetRequest(0)
    expect(unit.state).toBe(1)
    await target.handleSetRequest(1)
    expect(unit.state).toBe(2)
  })

  it('logs changes made on the fan', async () => {
    unit.selectMode(Demand)
    const { fan, log } = await setupModes()
    const target = fan(TargetFanState as unknown as typeof Active)
    log.info.mockClear()

    await target.handleSetRequest(0)
    await target.handleSetRequest(1)
    await fan(RotationSpeed).handleSetRequest(75)
    await fan(Active).handleSetRequest(0)
    await fan(Active).handleSetRequest(1)
    expect(log.info.mock.calls.flat()).toEqual([
      'enable manual mode',
      'enable Automatic',
      'set the fan speed to level 3',
      'enable manual mode to set the fan speed',
      'switch the fan off',
      'switch the fan on',
    ])
  })

  it('enables manual mode to set the speed', async () => {
    unit.selectMode(Demand)
    const { fan } = await setupModes()

    await fan(RotationSpeed).handleSetRequest(75)
    expect(modes()).toEqual([Manual])
    expect(unit.speedLevel).toBe(3)
  })

  it('returns to demand mode when the fan is switched off and on', async () => {
    unit.selectMode(Demand)
    const { fan } = await setupModes()

    await fan(Active).handleSetRequest(0)
    expect([unit.state, unit.speedLevel]).toEqual([1, 0])
    refresh()
    await fan(Active).handleSetRequest(1)
    expect([unit.state, unit.speedLevel]).toEqual([2, 1])
  })

  it('uses the speed that Home sends together with on', async () => {
    unit.selectMode(Demand)
    const { fan } = await setupModes()

    await fan(Active).handleSetRequest(0)
    await Promise.all([
      fan(Active).handleSetRequest(1),
      fan(RotationSpeed).handleSetRequest(50),
    ])
    expect([unit.state, unit.speedLevel]).toEqual([1, 2])
  })

  it('knows the basic mode during the night', async () => {
    unit.selectMode(Demand)
    unit.set(Address.unitState, [16])
    const { on, fan } = await setupModes()

    expect(await on('weekProgram').handleGetRequest()).toBe(false)
    expect(
      await fan(TargetFanState as unknown as typeof Active).handleGetRequest(),
    ).toBe(1)
  })

  it('knows during the night that manual mode is selected', async () => {
    unit.selectMode(Manual)
    unit.set(Address.unitState, [16])
    const { on } = await setupModes()

    expect(await on('automatic').handleGetRequest()).toBe(false)
  })

  it('follows changes made on the unit', async () => {
    const { on } = await setupModes()
    expect(await on('automatic').handleGetRequest()).toBe(false)

    unit.selectMode(WeekProgram)
    refresh()
    await vi.waitFor(() => expect(on('weekProgram').value).toBe(true))
    expect(on('automatic').value).toBe(false)
  })
})

describe('alarm and filter', () => {
  it('shows and logs an alarm once', async () => {
    const { find, log } = await setup()
    const alarm = find('Ventilation unit')
      .getService(Service.ContactSensor)
      ?.getCharacteristic(Characteristic.ContactSensorState)

    unit.set(Address.alarm, [15])
    refresh()
    await vi.waitFor(() => expect(alarm?.value).toBe(1))
    refresh()
    unit.set(Address.alarm, [0])
    await vi.waitFor(() => {
      refresh()
      expect(alarm?.value).toBe(0)
    })
    expect(log.warn.mock.calls).toEqual([['Alarm: High water level']])
  })

  it('shows the filter life and resets it', async () => {
    const { find } = await setup()
    const filter = find('Ventilation unit').getService(
      Service.FilterMaintenance,
    )

    expect(
      await filter
        ?.getCharacteristic(Characteristic.FilterLifeLevel)
        .handleGetRequest(),
    ).toBe(50)
    await filter
      ?.getCharacteristic(Characteristic.ResetFilterIndication)
      .handleSetRequest(1)
    expect(writtenTo(Address.filterReset)).toEqual([1])
  })
})
