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
import { markAvailable, markUnavailable } from './availability.js'
import {
  LAST_RETRY_DELAY,
  PLATFORM_NAME,
  PLUGIN_NAME,
  RETRY_DELAYS,
} from './settings.js'

export interface PluggitConfig {
  address: string
  platform: string
  automaticSwitch?: boolean
  fireplaceMode?: boolean
  summerMode?: boolean
}

const toMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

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
      const { address } = this.config as Partial<PluggitConfig>

      if (!address) {
        this.log.info('Plugin is not configured')
      } else if (isIP(address)) {
        this.log.debug('address is an IP address')
        await this.#retry(() => this.handleDiscoveredDevice(address))
      } else {
        // Throws if the address is not valid, which a retry does not change
        const scanner = new NetScan(address)
        this.log.debug('address is a network address')
        await this.#retry(() => this.discoverDevices(address, scanner))
      }
    } catch (error) {
      this.log.error(toMessage(error))
    }
  }

  /** The unit or the network may start later than Homebridge */
  async #retry(action: () => Promise<void>, attempt = 0): Promise<void> {
    try {
      await action()
    } catch (error) {
      const delay = RETRY_DELAYS[attempt] ?? LAST_RETRY_DELAY
      const message = `${toMessage(error)}. Next try in ${delay / 1000} seconds.`

      if (attempt === 0) {
        this.log.warn(message)
        this.accessories.forEach((accessory) => {
          markUnavailable(this.api, accessory)
        })
      } else {
        this.log.debug(message)
      }

      setTimeout(() => void this.#retry(action, attempt + 1), delay)
    }
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.log.info('Loading accessory from cache:', accessory.displayName)
    this.accessories.push(accessory)
  }

  async discoverDevices(network: string, scanner: NetScan): Promise<void> {
    this.log.info(`Scanning network ${network} for Pluggit devices...`)

    const addresses = await scanner.scan(502)
    let found = 0

    // Other devices can also use this port
    await Promise.all(
      addresses.map(async (address) => {
        try {
          await this.handleDiscoveredDevice(address)
          found++
        } catch (error) {
          this.log.warn(`No Pluggit unit at ${address}: ${toMessage(error)}`)
        }
      }),
    )

    if (found === 0) {
      throw new Error(`No Pluggit unit found in ${network}`)
    }
  }

  async handleDiscoveredDevice(ipAddress: string): Promise<void> {
    const pluggit = new PluggitClient(ipAddress)

    const macAddress = await pluggit.getMacAddress()
    const displayName = `${await pluggit.getSystemName()} (${await pluggit.getUnitType()}, ${macAddress})`

    const { automaticSwitch, fireplaceMode, summerMode } = this
      .config as PluggitConfig
    const components = await pluggit.getInstalledComponents()

    // The humidity sensor is optional, the unit reports 0 if it is not connected.
    // A known sensor is kept, as a single reading of 0 does not mean it is gone.
    const hasHumidity =
      this.#findAccessory(`${macAddress}-humidity`) !== undefined ||
      (await pluggit.getRelativeHumidity()) > 0

    // Nothing can fail from here on, so a retry never publishes anything twice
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

    if (hasHumidity) {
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

      markAvailable(this.api, existingAccessory)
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
