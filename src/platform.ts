import { NetScan } from './net-scan/index.js'
import { PluggitClient } from './client/index.js'
import type {
  API,
  Characteristic,
  DynamicPlatformPlugin,
  Logger,
  PlatformAccessory,
  PlatformConfig,
  Service,
} from 'homebridge'
import { isIP } from 'net'
import { PluggitApAccessory } from './pluggit-ap.accessory.js'
import {
  PluggitSensorAccessory,
  type SensorId,
} from './pluggit-sensor.accessory.js'
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js'

export interface PluggitConfig {
  address: string
  platform: string
  automaticSwitch?: boolean
  fireplaceMode?: boolean
  summerMode?: boolean
}

export class PluggitPlatform implements DynamicPlatformPlugin {
  public readonly Service: typeof Service
  public readonly Characteristic: typeof Characteristic

  public readonly accessories: PlatformAccessory[] = []

  constructor(
    public readonly log: Logger,
    public readonly config: PlatformConfig,
    public readonly api: API,
  ) {
    this.Service = api.hap.Service
    this.Characteristic = api.hap.Characteristic

    this.log.info('Finished initializing platform:', this.config.platform)

    this.api.on('didFinishLaunching', () => {
      void this.bootstrap()
    })
  }

  async bootstrap(): Promise<void> {
    try {
      const address = (this.config as PluggitConfig).address

      if (/\/\d{1,2}$/.test(address)) {
        this.log.debug('address is a network address')
        await this.discoverDevices()
      } else if (isIP(address)) {
        this.log.debug('address is an IP address')
        await this.handleDiscoveredDevice(address)
      } else {
        this.log.info('Plugin is not configured')
      }
    } catch (error_) {
      const error =
        error_ instanceof Error ? error_ : new Error(JSON.stringify(error_))
      this.log.error(error.message)
    }
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.log.info('Loading accessory from cache:', accessory.displayName)
    this.accessories.push(accessory)
  }

  async discoverDevices(): Promise<void> {
    const address = (this.config as PluggitConfig).address
    const scanner = new NetScan(address)
    this.log.info(`Scanning network ${address} for Pluggit devices...`)

    const addresses = await scanner.scan(502)

    this.log.info('Found Pluggit devices:', addresses.join(', '))

    await Promise.all(
      addresses.map((address) => this.handleDiscoveredDevice(address)),
    )
  }

  async handleDiscoveredDevice(ipAddress: string): Promise<void> {
    const pluggit = new PluggitClient(ipAddress)

    const macAddress = await pluggit.getMacAddress()
    const displayName = `${await pluggit.getSystemName()} (${await pluggit.getUnitType()}, ${macAddress})`

    const { automaticSwitch, fireplaceMode, summerMode } = this
      .config as PluggitConfig
    const components = await pluggit.getInstalledComponents()
    const options = {
      hasBypass: components['Bypass'] ?? false,
      automaticSwitch: automaticSwitch ?? true,
      fireplaceMode: fireplaceMode ?? false,
      summerMode: summerMode ?? false,
    }

    this.#publishAccessory(
      displayName,
      macAddress,
      (accessory) => new PluggitApAccessory(this, accessory, pluggit, options),
    )

    this.#publishSensor('Outdoor T1', macAddress, pluggit, 't1')
    this.#publishSensor('Exhaust T4', macAddress, pluggit, 't4')

    // The humidity sensor is optional, the unit reports 0 if it is not connected.
    // A known sensor is kept, as a single reading of 0 does not mean it is gone.
    if (
      this.#findAccessory(`${macAddress}-humidity`) ||
      (await pluggit.getRelativeHumidity()) > 0
    ) {
      this.#publishSensor('House Humidity', macAddress, pluggit, 'humidity')
    } else {
      this.log.info('No humidity sensor detected')
    }
  }

  #publishSensor(
    displayName: string,
    macAddress: string,
    pluggit: PluggitClient,
    id: SensorId,
  ) {
    this.#publishAccessory(
      displayName,
      `${macAddress}-${id}`,
      (accessory) => new PluggitSensorAccessory(this, accessory, pluggit, id),
    )
  }

  #findAccessory(uniqueId: string) {
    const uuid = this.api.hap.uuid.generate(uniqueId)
    return this.accessories.find((accessory) => accessory.UUID === uuid)
  }

  #publishAccessory(
    displayName: string,
    uniqueId: string,
    setup: (accessory: PlatformAccessory) => unknown,
  ) {
    const existingAccessory = this.#findAccessory(uniqueId)

    if (existingAccessory) {
      this.log.info(`Restoring existing accessory from cache: ${displayName}`)

      setup(existingAccessory)
      this.api.updatePlatformAccessories([existingAccessory])
    } else {
      this.log.info(`Adding new accessory: ${displayName}`)

      const accessory = new this.api.platformAccessory(
        displayName,
        this.api.hap.uuid.generate(uniqueId),
      )

      setup(accessory)
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [
        accessory,
      ])
    }
  }
}
