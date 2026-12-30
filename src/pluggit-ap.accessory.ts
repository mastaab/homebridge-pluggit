import type { PluggitClient, SpeedLevel } from './client/index.js'
import type { PlatformAccessory, Service } from 'homebridge'
import type { PluggitPlatform } from './platform.js'
import { REFRESH_INTERVAL } from './settings.js'

/** Home shows the speed in percent, the unit has the levels 1-4 */
const PERCENT_PER_LEVEL = 25

export class PluggitApAccessory {
  /** The speed to use when the fan is switched on again */
  #lastSpeedLevel: SpeedLevel = 1

  constructor(
    private readonly platform: PluggitPlatform,
    private readonly accessory: PlatformAccessory,
    private readonly ap: PluggitClient,
  ) {
    const {
      Characteristic: {
        Active,
        FirmwareRevision,
        Manufacturer,
        Model,
        Name,
        RotationSpeed,
        SerialNumber,
      },
      Service: { AccessoryInformation },
    } = this.platform

    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const service = accessory.getService(AccessoryInformation)!

    service.setCharacteristic(Manufacturer, 'Pluggit')

    service.getCharacteristic(Model).onGet(() => this.ap.getUnitType())
    service
      .getCharacteristic(SerialNumber)
      .onGet(async () => (await this.ap.getSerialNumber()).toString())
    service
      .getCharacteristic(FirmwareRevision)
      .onGet(() => this.ap.getFirmwareVersion())
    service.getCharacteristic(Name).onGet(() => this.ap.getSystemName())

    const fanService =
      accessory.getService(platform.Service.Fanv2) ||
      accessory.addService(platform.Service.Fanv2)

    fanService
      .getCharacteristic(RotationSpeed)
      .setProps({
        format: 'float',
        unit: 'percentage',
        minValue: 0,
        maxValue: 100,
        minStep: PERCENT_PER_LEVEL,
        // Clears the levels 0-4 that earlier versions left in the cache
        validValues: null as unknown as undefined,
      })
      .onGet(async () => {
        this.#rememberSpeedLevel(await this.ap.getSpeedLevel())
        return this.#lastSpeedLevel * PERCENT_PER_LEVEL
      })
      .onSet(async (value) => {
        const percent = value as number
        const speedLevel =
          percent > 0 ? Math.max(1, Math.round(percent / PERCENT_PER_LEVEL)) : 0

        this.#rememberSpeedLevel(speedLevel)
        await this.ap.setSpeedLevel(speedLevel as SpeedLevel)
      })

    fanService
      .getCharacteristic(Active)
      .onGet(async () => ((await this.ap.getSpeedLevel()) > 0 ? 1 : 0))
      .onSet(async (value) => {
        const currentSpeedLevel = await ap.getSpeedLevel()

        if (value === 1 && currentSpeedLevel === 0) {
          await this.ap.setSpeedLevel(this.#lastSpeedLevel)
        } else if (value === 0 && currentSpeedLevel > 0) {
          this.#rememberSpeedLevel(currentSpeedLevel)
          await this.ap.setSpeedLevel(0)
        }
      })

    fanService
      .getCharacteristic(Name)
      .onGet(async () => this.ap.getSystemName())

    setInterval(
      () => void this.#refreshSpeedLevel(fanService),
      REFRESH_INTERVAL,
    )

    this.#removeSeparatedSensors()
    this.#createSwitches()

    this.#createTemperature('Supply T2', 't2', () =>
      this.ap.getSupplyTemperatureT2(),
    )
    this.#createTemperature('Extract T3', 't3', () =>
      this.ap.getExtractTemperatureT3(),
    )

    this.#createFilterMaintenance()

    fanService.setPrimaryService(true)
  }

  #rememberSpeedLevel(speedLevel: number) {
    if (speedLevel > 0) {
      this.#lastSpeedLevel = speedLevel as SpeedLevel
    }
  }

  async #refreshSpeedLevel(service: Service) {
    try {
      const speedLevel = await this.ap.getSpeedLevel()

      this.#rememberSpeedLevel(speedLevel)
      service.updateCharacteristic(
        this.platform.Characteristic.Active,
        speedLevel > 0 ? 1 : 0,
      )
      // Keeps the last speed while the fan is off. With a speed of 0, Home
      // switches the fan on at 100 %.
      service.updateCharacteristic(
        this.platform.Characteristic.RotationSpeed,
        this.#lastSpeedLevel * PERCENT_PER_LEVEL,
      )
    } catch (error) {
      this.platform.log.debug('Failed to refresh speed level:', error)
    }
  }

  #createSwitches() {
    const manualModeSwitch = new this.platform.Service.Switch(
      'Manual',
      'manual',
    )

    const manualSwitchService =
      this.accessory.services.find((s) => s.subtype === 'manual') ??
      this.accessory.addService(manualModeSwitch)

    manualSwitchService
      .getCharacteristic(this.platform.Characteristic.On)
      .onGet(() => this.ap.isManualModeActive())
      .onSet(async (value) => {
        if (value) {
          this.platform.log.info('enable manual mode')
          await this.ap.setManualMode()
          awaySwitchService
            .getCharacteristic(this.platform.Characteristic.On)
            .updateValue(false)
        } else {
          this.platform.log.info('disable manual mode')
          await this.ap.disableManualMode()
        }
      })

    const AwayModeSwitch = new this.platform.Service.Switch('Away', 'away')

    const awaySwitchService =
      this.accessory.services.find((s) => s.subtype === 'away') ??
      this.accessory.addService(AwayModeSwitch)

    awaySwitchService
      .getCharacteristic(this.platform.Characteristic.On)
      .onGet(() => this.ap.isAwayModeActive())
      .onSet(async (value) => {
        if (value) {
          this.platform.log.info('enable away mode')
          await this.ap.setAway()
          manualSwitchService
            .getCharacteristic(this.platform.Characteristic.On)
            .updateValue(false)
        } else {
          this.platform.log.info('disable away mode')
          await this.ap.disableAway()
        }
      })
  }

  #createFilterMaintenance() {
    const filterMaintenance = new this.platform.Service.FilterMaintenance(
      'Pluggit Filter',
      'filterMaintenance',
    )

    const service =
      this.accessory.services.find((s) => s.subtype === 'filterMaintenance') ??
      this.accessory.addService(filterMaintenance)

    service
      .getCharacteristic(this.platform.Characteristic.FilterChangeIndication)
      .onGet(async () => {
        const remainingDays = await this.ap.getRemainingFilterDays()
        const thresholdDays = 30

        return remainingDays <= thresholdDays
          ? this.platform.Characteristic.FilterChangeIndication.CHANGE_FILTER
          : this.platform.Characteristic.FilterChangeIndication.FILTER_OK
      })

    service
      .getCharacteristic(this.platform.Characteristic.FilterLifeLevel)
      .onGet(async () => {
        const remainingDays = await this.ap.getRemainingFilterDays()

        return (remainingDays / 365) * 100
      })
  }

  /**
   * T1 and T4 were part of this accessory before they got their own accessories
   */
  #removeSeparatedSensors() {
    for (const id of ['t1', 't4']) {
      const service = this.accessory.services.find((s) => s.subtype === id)

      if (service) {
        this.accessory.removeService(service)
      }
    }
  }

  #createTemperature(caption: string, id: string, read: () => Promise<number>) {
    const sensor = new this.platform.Service.TemperatureSensor(caption, id)

    const service =
      this.accessory.services.find((s) => s.subtype === id) ??
      this.accessory.addService(sensor)

    service
      .getCharacteristic(this.platform.Characteristic.CurrentTemperature)
      .onGet(read)

    service
      .getCharacteristic(this.platform.Characteristic.Name)
      .onGet(() => caption)

    service
      .getCharacteristic(this.platform.Characteristic.StatusActive)
      .onGet(() => true)

    return service
  }
}
