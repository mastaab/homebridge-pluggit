import type { API, PlatformAccessory } from 'homebridge'

/** The characteristics that belong to the unit, not to Homebridge or Home */
function getCharacteristics({ hap }: API, accessory: PlatformAccessory) {
  const { AccessoryInformation } = hap.Service
  const { ConfiguredName, Name } = hap.Characteristic

  return accessory.services
    .filter(({ UUID }) => UUID !== AccessoryInformation.UUID)
    .flatMap(({ characteristics }) => characteristics)
    .filter(({ UUID }) => UUID !== Name.UUID && UUID !== ConfiguredName.UUID)
}

/**
 * Shows "No Response" in Home. Without this, Home shows the values of the last
 * run, and accepts changes that never reach the unit.
 */
export function markUnavailable(api: API, accessory: PlatformAccessory) {
  const fail = () => {
    throw new api.hap.HapStatusError(
      api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
    )
  }

  for (const characteristic of getCharacteristics(api, accessory)) {
    characteristic.onGet(fail).onSet(fail)
  }
}

export function markAvailable(api: API, accessory: PlatformAccessory) {
  for (const characteristic of getCharacteristics(api, accessory)) {
    characteristic.removeOnGet().removeOnSet()
  }
}
