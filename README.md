# homebridge-pluggit

[Homebridge](https://homebridge.io/) plugin for Pluggit AP190, AP310 and AP460 ventilation units. It talks to the unit directly over Modbus TCP in the local network.

It continues [`@busse/homebridge-pluggit`](https://github.com/bussedev/monorepo) by Philipp Busse, which has not been updated since 2022.

It is tested with an AP310. Support for the AP190 and AP460 comes from the original plugin and has not been tested in this version. Reports are welcome.

This is an independent project. It is not affiliated with, endorsed by or supported by Pluggit.

## Features

- Fan: 25, 50, 75 and 100 % are the speed levels `1`-`4` of the unit
- Automatic or manual operation of the fan. Apple Home only knows these two, so the fan also shows the week program as automatic. Changing from manual to automatic returns to the demand mode (needs a sensor in the unit) or the week program, whichever was used last.
- Switches for automatic operation (demand mode), away mode, week program, night mode and manual bypass
- Optional switches for fireplace mode and summer mode
- Alarm as a contact sensor, open while there is an alarm. The kind of alarm is in the Homebridge log.
- Supply (`T2`) and extract (`T3`) temperatures
- Filter change indication and reset. Apple Home may not show the reset, other HomeKit apps do.
- Separate accessories that can be placed in their own room:
  - Outdoor temperature (`T1`)
  - Exhaust temperature (`T4`)
  - House Humidity, if the unit has a humidity sensor

## Setup

Needs Homebridge 2 and Node.js 22, 24 or 26. Set the IP address of the unit, or a network to search for units:

```json
{
  "platforms": [{ "platform": "Pluggit", "address": "192.168.0.123" }]
}
```

Optional settings:

- `automaticSwitch`: `false` removes the switch for automatic operation (demand mode). Switching it off enables manual mode.
- `fireplaceMode`: `true` adds a switch that creates overpressure for a limited time.
- `summerMode`: `true` adds a switch that runs only the exhaust fan. This creates negative pressure: do not use it with a stove or an open fireplace, as it can draw combustion gases into the house.

Setting the fan speed changes the unit to manual mode. According to Pluggit, levels 0 and 4 go back to level 3 after a while.

## Switching from `@busse/homebridge-pluggit`

Remove the old plugin when you install this one: both use the platform name `Pluggit` and cannot run together. Keep the `Pluggit` block in `config.json`, including `_bridge` if there is one, so that the accessories keep their rooms, names and automations.

When coming from version 1.2.13 or older, `T1` and `T4` become new accessories and need to be assigned to a room again.

## Development

```sh
npm install
npm run lint
npm run typecheck
npm test
npm pack
```

The tests run against a simulated unit (`test/fake-unit.ts`). The registers are described in Pluggit's document "UVC controller Modbus TCP/IP" ([archived copy](https://web.archive.org/web/2020/https://www.pluggit.com/fileserver/files/1413/609560454939420/21_08_2015_pluggit_uvc_controller_modbus_tcp_ip.pdf)).

## License

MIT, see [LICENSE](LICENSE). Original work by Philipp Busse.
