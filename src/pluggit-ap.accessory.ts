import type { PlatformAccessory, Service } from 'homebridge'
import pLimit from 'p-limit'
import {
  Alarm,
  type PluggitClient,
  type SpeedLevel,
  UnitModeRead,
  UnitModeWrite,
} from './client/index.js'
import type { PluggitPlatform } from './platform.js'
import { FAILURES_UNTIL_WARNING, REFRESH_INTERVAL } from './settings.js'

/** Home shows the speed in percent, the unit has the levels 1-4 */
const PERCENT_PER_LEVEL = 25

export interface UnitOptions {
  hasBypass: boolean
  automaticSwitch: boolean
  fireplaceMode: boolean
  summerMode: boolean
}

interface Status {
  /** What the unit is doing */
  state: UnitModeRead
  /** What is selected, as a combination of UnitModeWrite flags */
  selected: number
  speedLevel: number
}

type Action = () => Promise<void>
type AutomaticMode = UnitModeWrite.Demand | UnitModeWrite.WeekProgram

interface ModeSwitch {
  service: Service
  isOn: (status: Status) => boolean
}

/** Also if the night mode is active on top of the manual mode */
const isManual = ({ state, selected }: Status) =>
  state === UnitModeRead.Manual ||
  (state === UnitModeRead.Night && (selected & UnitModeWrite.Manual) > 0)

/** The automatic mode that is running, also if the night mode is active */
function getAutomaticMode(status: Status): AutomaticMode | undefined {
  const { state, selected } = status
  const isNight = state === UnitModeRead.Night

  if (
    state === UnitModeRead.Demand ||
    (isNight && selected & UnitModeWrite.Demand)
  ) {
    return UnitModeWrite.Demand
  }

  if (
    state === UnitModeRead.WeekProgram ||
    (isNight && selected & UnitModeWrite.WeekProgram)
  ) {
    return UnitModeWrite.WeekProgram
  }

  return undefined
}

export class PluggitApAccessory {
  /** The speed to use when the fan is switched on again */
  #lastSpeedLevel: SpeedLevel = 1

  /** The mode to return to when the fan is switched on again */
  #resumeMode?: AutomaticMode

  #lastAlarm = 0

  #failedRefreshes = 0

  #isRefreshing = false

  readonly #switches: ModeSwitch[] = []

  /** Home can change several things at once, which must not mix */
  readonly #limit = pLimit(1)

  #recentStatus?: { status: Promise<Status>; time: number }

  constructor(
    private readonly platform: PluggitPlatform,
    private readonly accessory: PlatformAccessory,
    private readonly ap: PluggitClient,
    options: UnitOptions,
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
        TargetFanState,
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
        this.#rememberSpeedLevel((await this.#getStatus()).speedLevel)
        return this.#lastSpeedLevel * PERCENT_PER_LEVEL
      })
      .onSet((value) =>
        this.#oneAtATime(async () => {
          const percent = value as number

          if (percent === 0) {
            await this.#switchOff()
            return
          }

          const speedLevel = Math.max(
            1,
            Math.round(percent / PERCENT_PER_LEVEL),
          ) as SpeedLevel

          this.#rememberSpeedLevel(speedLevel)
          this.#resumeMode = undefined
          this.platform.log.info(`set the fan speed to level ${speedLevel}`)
          await this.#setSpeedLevel(speedLevel)
        }),
      )

    fanService
      .getCharacteristic(Active)
      .onGet(async () => ((await this.#getStatus()).speedLevel > 0 ? 1 : 0))
      .onSet((value) =>
        this.#oneAtATime(() => (value ? this.#switchOn() : this.#switchOff())),
      )

    fanService
      .getCharacteristic(TargetFanState)
      .onGet(async () => (isManual(await this.#getStatus()) ? 0 : 1))
      .onSet((value) =>
        this.#oneAtATime(async () => {
          if (Boolean(value) !== isManual(await this.#readStatus())) {
            return
          }

          if (value) {
            await this.#enableAutomaticMode()
          } else {
            this.platform.log.info('enable manual mode')
            await this.ap.setManualMode()
          }
        }),
      )

    fanService
      .getCharacteristic(Name)
      .onGet(async () => this.ap.getSystemName())

    this.#removeSeparatedSensors()
    this.#createSwitches(options)

    this.#createTemperature('Supply T2', 't2', () =>
      this.ap.getSupplyTemperatureT2(),
    )
    this.#createTemperature('Extract T3', 't3', () =>
      this.ap.getExtractTemperatureT3(),
    )

    this.#createFilterMaintenance()

    const alarmService = this.#createAlarm()

    fanService.setPrimaryService(true)

    setInterval(() => {
      // They would pile up while the unit does not answer
      if (!this.#isRefreshing) {
        this.#isRefreshing = true
        void this.#oneAtATime(() =>
          this.#refresh(fanService, alarmService),
        ).finally(() => {
          this.#isRefreshing = false
        })
      }
    }, REFRESH_INTERVAL)
  }

  #rememberSpeedLevel(speedLevel: number) {
    if (speedLevel > 0) {
      this.#lastSpeedLevel = speedLevel as SpeedLevel
    }
  }

  async #oneAtATime(action: Action) {
    try {
      await this.#limit(action)
    } finally {
      this.#recentStatus = undefined
    }
  }

  /** One reading for all values that Home requests when it is opened */
  #getStatus(): Promise<Status> {
    const now = Date.now()

    if (!this.#recentStatus || now - this.#recentStatus.time > 1000) {
      this.#recentStatus = { status: this.#readStatus(), time: now }
    }

    return this.#recentStatus.status
  }

  async #readStatus(): Promise<Status> {
    return {
      state: await this.ap.getUnitState(),
      selected: await this.ap.getSelectedModes(),
      speedLevel: await this.ap.getSpeedLevel(),
    }
  }

  /** The unit only accepts a speed level in manual mode */
  async #setSpeedLevel(speedLevel: SpeedLevel) {
    if ((await this.ap.getUnitState()) !== UnitModeRead.Manual) {
      this.platform.log.info('enable manual mode to set the fan speed')
      await this.ap.setManualMode()
    }

    await this.ap.setSpeedLevel(speedLevel)
  }

  async #switchOff() {
    const status = await this.#readStatus()

    if (status.speedLevel === 0) {
      return
    }

    this.#rememberSpeedLevel(status.speedLevel)
    this.#resumeMode = getAutomaticMode(status)
    this.platform.log.info('switch the fan off')
    await this.#setSpeedLevel(0)
  }

  async #switchOn() {
    if ((await this.ap.getSpeedLevel()) > 0) {
      return
    }

    this.platform.log.info('switch the fan on')

    if (this.#resumeMode) {
      await this.ap.setUnitMode(this.#resumeMode)
      this.#resumeMode = undefined
    } else {
      await this.#setSpeedLevel(this.#lastSpeedLevel)
    }
  }

  /** Leaves the manual mode, back to demand or week program mode */
  async #enableAutomaticMode() {
    const known = this.accessory.context['automaticMode'] as
      UnitModeWrite | undefined

    const mode = known ?? (await this.#getDefaultAutomaticMode())

    this.#resumeMode = undefined
    this.platform.log.info(
      `enable ${mode === UnitModeWrite.WeekProgram ? 'Week Program' : 'Automatic'}`,
    )
    await this.ap.setUnitMode(mode)
  }

  /** The demand mode needs a sensor */
  async #getDefaultAutomaticMode(): Promise<AutomaticMode> {
    return (await this.ap.getRelativeHumidity()) > 0
      ? UnitModeWrite.Demand
      : UnitModeWrite.WeekProgram
  }

  #rememberAutomaticMode(status: Status) {
    const mode = getAutomaticMode(status)

    if (mode && this.accessory.context['automaticMode'] !== mode) {
      this.accessory.context['automaticMode'] = mode
      this.platform.api.updatePlatformAccessories([this.accessory])
    }
  }

  async #refresh(fan: Service, alarm: Service) {
    const { Active, ContactSensorState, On, RotationSpeed, TargetFanState } =
      this.platform.Characteristic

    try {
      const status = await this.#readStatus()

      this.#rememberSpeedLevel(status.speedLevel)
      this.#rememberAutomaticMode(status)

      if (status.speedLevel > 0) {
        this.#resumeMode = undefined
      }

      fan.updateCharacteristic(Active, status.speedLevel > 0 ? 1 : 0)
      // Keeps the last speed while the fan is off. With a speed of 0, Home
      // switches the fan on at 100 %.
      fan.updateCharacteristic(
        RotationSpeed,
        this.#lastSpeedLevel * PERCENT_PER_LEVEL,
      )
      fan.updateCharacteristic(TargetFanState, isManual(status) ? 0 : 1)

      for (const { service, isOn } of this.#switches) {
        service.updateCharacteristic(On, isOn(status))
      }

      const activeAlarm = await this.ap.getAlarm()
      this.#logAlarm(activeAlarm)
      alarm.updateCharacteristic(ContactSensorState, activeAlarm > 0 ? 1 : 0)
      this.#logConnection()
    } catch (error) {
      this.platform.log.debug('Failed to refresh the unit:', error)
      this.#logConnection(error)
    }
  }

  #logConnection(error?: unknown) {
    if (error === undefined) {
      if (this.#failedRefreshes >= FAILURES_UNTIL_WARNING) {
        this.platform.log.info('The unit answers again')
      }

      this.#failedRefreshes = 0
    } else if (++this.#failedRefreshes === FAILURES_UNTIL_WARNING) {
      const reason = error instanceof Error ? error.message : 'unknown error'
      this.platform.log.warn(`The unit does not answer: ${reason}`)
    }
  }

  #logAlarm(alarm: number) {
    if (alarm === this.#lastAlarm) {
      return
    }

    this.#lastAlarm = alarm

    if (alarm > 0) {
      this.platform.log.warn(`Alarm: ${Alarm[alarm] ?? alarm}`)
    } else {
      this.platform.log.info('No active alarm')
    }
  }

  #createSwitches({
    hasBypass,
    automaticSwitch,
    fireplaceMode,
    summerMode,
  }: UnitOptions) {
    // Replaced by the automatic switch
    this.#removeService('manual')

    if (automaticSwitch) {
      this.#createSwitch('Automatic', 'automatic', {
        // The week program has its own switch
        isOn: (status) => getAutomaticMode(status) === UnitModeWrite.Demand,
        on: async () => {
          this.#resumeMode = undefined
          await this.ap.setUnitMode(UnitModeWrite.Demand)
        },
        off: () => this.ap.setManualMode(),
      })
    } else {
      this.#removeService('automatic')
    }

    this.#createSwitch('Away', 'away', {
      isOn: ({ state }) => state === UnitModeRead.Away,
      on: () => this.ap.setAway(),
      off: () => this.ap.disableAway(),
    })
    this.#createSwitch('Week Program', 'weekProgram', {
      isOn: (status) => getAutomaticMode(status) === UnitModeWrite.WeekProgram,
      on: () => this.ap.setUnitMode(UnitModeWrite.WeekProgram),
      off: async () => {
        const mode = await this.#getDefaultAutomaticMode()
        await this.ap.setUnitMode(
          mode === UnitModeWrite.Demand ? mode : UnitModeWrite.Manual,
        )
      },
    })
    this.#createSwitch('Night Mode', 'nightMode', {
      isOn: ({ selected }) => (selected & UnitModeWrite.EnableNightMode) > 0,
      on: () => this.ap.setUnitMode(UnitModeWrite.EnableNightMode),
      off: () => this.ap.setUnitMode(UnitModeWrite.DisableNightMode),
    })

    if (hasBypass) {
      this.#createSwitch('Bypass', 'bypass', {
        isOn: ({ selected }) =>
          (selected & UnitModeWrite.SelectManualBypass) > 0,
        on: () => this.ap.setUnitMode(UnitModeWrite.SelectManualBypass),
        off: () => this.ap.setUnitMode(UnitModeWrite.DeselectManualBypass),
      })
    } else {
      this.#removeService('bypass')
    }

    if (fireplaceMode) {
      this.#createSwitch('Fireplace', 'fireplace', {
        isOn: ({ state }) => state === UnitModeRead.Fireplace,
        on: () => this.ap.setUnitMode(UnitModeWrite.StartFireplaceMode),
        off: () => this.ap.setUnitMode(UnitModeWrite.EndFireplaceMode),
      })
    } else {
      this.#removeService('fireplace')
    }

    if (summerMode) {
      this.#createSwitch('Summer', 'summer', {
        isOn: ({ state }) => state === UnitModeRead.Summer,
        on: () => this.ap.setUnitMode(UnitModeWrite.StartSummerMode),
        off: () => this.ap.setUnitMode(UnitModeWrite.EndSummerMode),
      })
    } else {
      this.#removeService('summer')
    }
  }

  #createSwitch(
    caption: string,
    id: string,
    { isOn, on, off }: Pick<ModeSwitch, 'isOn'> & Record<'on' | 'off', Action>,
  ) {
    const { Switch } = this.platform.Service
    const service =
      this.#findService(id) ?? this.#addService(new Switch(caption, id))

    this.#setName(service, caption)

    service
      .getCharacteristic(this.platform.Characteristic.On)
      .onGet(async () => isOn(await this.#getStatus()))
      .onSet((value) =>
        this.#oneAtATime(async () => {
          // Switching off a mode that is not running must not change the mode
          if (Boolean(value) === isOn(await this.#readStatus())) {
            return
          }

          this.platform.log.info(`${value ? 'enable' : 'disable'} ${caption}`)
          await (value ? on() : off())
        }),
      )

    this.#switches.push({ service, isOn })
  }

  #createAlarm() {
    const { ContactSensor } = this.platform.Service
    const service =
      this.#findService('alarm') ??
      this.#addService(new ContactSensor('Alarm', 'alarm'))

    this.#setName(service, 'Alarm')

    service
      .getCharacteristic(this.platform.Characteristic.ContactSensorState)
      .onGet(async () => ((await this.ap.getAlarm()) > 0 ? 1 : 0))

    return service
  }

  #createFilterMaintenance() {
    const filterMaintenance = new this.platform.Service.FilterMaintenance(
      'Pluggit Filter',
      'filterMaintenance',
    )

    const service =
      this.#findService('filterMaintenance') ??
      this.#addService(filterMaintenance)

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
        const lifetimeDays = await this.ap.getFilterLifetimeDays()

        return Math.min(100, (remainingDays / (lifetimeDays || 360)) * 100)
      })

    service
      .getCharacteristic(this.platform.Characteristic.ResetFilterIndication)
      .onSet(() =>
        this.#oneAtATime(async () => {
          this.platform.log.info('reset the filter timer')
          await this.ap.resetFilter()
        }),
      )
  }

  /**
   * T1 and T4 were part of this accessory before they got their own accessories
   */
  #removeSeparatedSensors() {
    this.#removeService('t1')
    this.#removeService('t4')
  }

  #removeService(id: string) {
    const service = this.#findService(id)

    if (service) {
      this.accessory.removeService(service)
    }
  }

  #findService(id: string) {
    return this.accessory.services.find((s) => s.subtype === id)
  }

  #addService(service: Service) {
    this.#setName(service, service.displayName)
    return this.accessory.addService(service)
  }

  /**
   * Home shows the name of the accessory for a service without a ConfiguredName.
   * It also writes a changed name there, which must not be overwritten.
   */
  #setName(service: Service, name: string) {
    const { ConfiguredName } = this.platform.Characteristic

    if (!service.testCharacteristic(ConfiguredName)) {
      service.addOptionalCharacteristic(ConfiguredName)
      service.updateCharacteristic(ConfiguredName, name)
    }
  }

  #createTemperature(caption: string, id: string, read: () => Promise<number>) {
    const sensor = new this.platform.Service.TemperatureSensor(caption, id)

    const service = this.#findService(id) ?? this.#addService(sensor)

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
