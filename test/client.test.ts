import { afterEach, beforeEach, expect, it } from 'vitest'
import { PluggitClient } from '../src/client/index.js'
import { Address, FakeUnit } from './fake-unit.js'

let unit: FakeUnit
let client: PluggitClient

beforeEach(async () => {
  unit = new FakeUnit()
  await unit.start()
  client = new PluggitClient('192.0.2.1')
})
afterEach(() => unit.stop())

it('reads the temperatures', async () => {
  expect(await client.getOutdoorTemperatureT1()).toBe(4.5)
  expect(await client.getSupplyTemperatureT2()).toBe(19.5)
  expect(await client.getExtractTemperatureT3()).toBe(21.5)
  expect(await client.getExhaustTemperatureT4()).toBe(7.5)
})

it('reads the humidity', async () => {
  expect(await client.getRelativeHumidity()).toBe(47)
})

it('reads the name and type of the unit', async () => {
  expect(await client.getSystemName()).toBe('Ventilation unit')
  expect(await client.getUnitType()).toBe('AP310')
})

it('writes the speed level', async () => {
  await client.setSpeedLevel(3)
  expect(unit.writes).toEqual([{ address: Address.speedLevel, values: [3, 0] }])
  expect(await client.getSpeedLevel()).toBe(3)
})

it('writes the unit modes', async () => {
  await client.setAway()
  await client.disableAway()
  expect(unit.writes.map(({ values }) => values[0])).toEqual([0x0010, 0x8010])
})

it('reads the installed components', async () => {
  expect(await client.getInstalledComponents()).toMatchObject({
    Bypass: true,
    RhSenser: true,
    HAC1: false,
  })
})
