import type { PluggitClient } from './client/index.js'
import type { PlatformAccessory, Service } from 'homebridge'
import type { PluggitPlatform } from './platform.js'
import { REFRESH_INTERVAL } from './settings.js'

export type SensorId = 'humidity' | 't1' | 't4'

/**
 * A sensor of the unit that is published as its own accessory, so that it can
 * be placed in a different room than the unit itself
 */
export class PluggitSensorAccessory {
  #isRefreshing = false

  constructor(
    private readonly platform: PluggitPlatform,
    private readonly accessory: PlatformAccessory,
    private readonly ap: PluggitClient,
    id: SensorId,
  ) {
    this.#setInformation(id)

    switch (id) {
      case 'humidity': {
        this.#createHumidity()
        break
      }
      case 't1': {
        this.#createTemperature(() => this.ap.getOutdoorTemperatureT1())
        break
      }
      case 't4': {
        this.#createTemperature(() => this.ap.getExhaustTemperatureT4())
        break
      }
    }
  }

  #setInformation(id: SensorId) {
    const { Manufacturer, Model, SerialNumber } = this.platform.Characteristic

    const service = this.#getService(this.platform.Service.AccessoryInformation)

    service.setCharacteristic(Manufacturer, 'Pluggit')
    service.getCharacteristic(Model).onGet(() => this.ap.getUnitType())
    service
      .getCharacteristic(SerialNumber)
      .onGet(async () => `${await this.ap.getSerialNumber()}-${id}`)
  }

  #createTemperature(read: () => Promise<number>) {
    this.#getService(this.platform.Service.TemperatureSensor)
      .getCharacteristic(this.platform.Characteristic.CurrentTemperature)
      .onGet(read)
  }

  #createHumidity() {
    const { CurrentRelativeHumidity, StatusActive } =
      this.platform.Characteristic

    const service = this.#getService(this.platform.Service.HumiditySensor)

    service
      .getCharacteristic(CurrentRelativeHumidity)
      .onGet(() => this.ap.getRelativeHumidity())

    service
      .getCharacteristic(StatusActive)
      .onGet(async () => (await this.ap.getRelativeHumidity()) > 0)

    setInterval(() => void this.#refreshHumidity(service), REFRESH_INTERVAL)
  }

  async #refreshHumidity(service: Service) {
    if (this.#isRefreshing) {
      return
    }

    this.#isRefreshing = true

    const { CurrentRelativeHumidity, StatusActive } =
      this.platform.Characteristic

    try {
      const humidity = await this.ap.getRelativeHumidity()

      service.updateCharacteristic(CurrentRelativeHumidity, humidity)
      service.updateCharacteristic(StatusActive, humidity > 0)
    } catch (error) {
      this.platform.log.debug('Failed to refresh humidity:', error)
    } finally {
      this.#isRefreshing = false
    }
  }

  #getService(
    type:
      | typeof Service.AccessoryInformation
      | typeof Service.HumiditySensor
      | typeof Service.TemperatureSensor,
  ): Service {
    return (
      this.accessory.getService(type) ?? this.accessory.addService(new type())
    )
  }
}
