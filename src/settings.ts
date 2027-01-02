/**
 * This is the name of the platform that users will use to register the plugin in the Homebridge config.json
 */
export const PLATFORM_NAME = 'Pluggit'

/**
 * This must match the name of your plugin as defined the package.json
 */
export const PLUGIN_NAME = 'homebridge-pluggit'

export const REFRESH_INTERVAL = 5000

/** Milliseconds until the unit is searched again if it was not found at startup */
export const RETRY_DELAYS = [10_000, 30_000, 60_000]
export const LAST_RETRY_DELAY = 300_000

/** Failed refreshes in a row until that is logged, a single one is no problem */
export const FAILURES_UNTIL_WARNING = 3
