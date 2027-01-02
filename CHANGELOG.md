# homebridge-pluggit

## 2.1.0 (unreleased)

- Search for the unit again if it is not reachable when Homebridge starts. Before, this needed a restart.
- Show "No Response" in Home until the unit is found, instead of old values
- Log a warning when the unit stops answering, and when it is back
- Stop waiting for a connection after 5 seconds, and connect again after a request without an answer
- Log which other Modbus devices were skipped when searching a network
- Refuse to search networks with more than 65,534 addresses
- Add a setting for the name of the plugin

## 2.0.0 (2027-01-02)

- New standalone package, renamed from `@busse/homebridge-pluggit`. See the README for switching.
- Needs Homebridge 2 and Node.js 22 or newer
- Add the built-in humidity sensor as the "House Humidity" accessory
- Outdoor T1 and exhaust T4 are now separate accessories and need to be assigned to a room again
- Handle failed reads when refreshing the fan speed
- Add the automatic/manual setting of the fan, and switches for week program, night mode and manual bypass
- Give the switches and sensors of the unit their names in Home
- Replace the switch for manual mode with one for automatic operation (demand mode), and add a setting to remove it. Scenes and automations that use the old switch need to be updated.
- Add optional switches for fireplace and summer mode
- Add an alarm sensor and the filter reset
- Log all changes made from Home
- Return to the previous automatic mode when manual mode is switched off. Before, the unit always changed to the week program.
- Enable manual mode when the fan speed is set, as the unit ignores it in other modes
- Show the fan speed as 25, 50, 75 and 100 % instead of 1-4 %. Scenes and automations that set the speed need to be updated.
- Keep the last speed while the fan is off, so that Home does not switch it on at 100 %
- Switch the fan on at its last speed, or at level 1 if that is unknown. Before, it could stay off after a restart.

# Earlier versions as `@busse/homebridge-pluggit`

## 1.2.13

### Patch Changes

- Updated dependencies [2a49ef5]
  - @busse/pluggit@2.0.9

## 1.2.12

### Patch Changes

- 7d0d4e6: add missing metadata
- Updated dependencies [7d0d4e6]
  - @busse/net-scan@1.0.5
  - @busse/pluggit@2.0.8

## 1.2.11

### Patch Changes

- 874fbb6: reorganize package locations in monorepo
- Updated dependencies [874fbb6]
  - @busse/pluggit@2.0.7

## 1.2.10

### Patch Changes

- b6fd0b2: add missing homebridge engine

## 1.2.9

### Patch Changes

- Updated dependencies [4edf12f]
  - @busse/pluggit@2.0.6

## 1.2.8

### Patch Changes

- 4102331: Allow Node.js v14
- Updated dependencies [4102331]
  - @busse/net-scan@1.0.4
  - @busse/pluggit@2.0.5

## 1.2.7

### Patch Changes

- c859f59: Fix dependencies

## 1.2.6

### Patch Changes

- 341c4c9: include config schema

## 1.2.5

### Patch Changes

- 6bed991: Upgrade deps
- Updated dependencies [6bed991]
  - @busse/net-scan@1.0.3
  - @busse/pluggit@2.0.4

## 1.2.4

### Patch Changes

- 65972ad: Fix package metadata
- Updated dependencies [65972ad]
  - @busse/pluggit@2.0.3

## 1.2.3

### Patch Changes

- 1edb409: Packages are now on Github
- Updated dependencies [1edb409]
  - @busse/net-scan@1.0.2
  - @busse/pluggit@2.0.2

## 1.2.2

### Patch Changes

- Updated dependencies [0336675]
  - @busse/pluggit@2.0.1

## 1.2.1

### Patch Changes

- c7f611b: add CHANGELOG.md to npm package

## 1.2.0

### Minor Changes

- c028520: Added filter maintenance service
- 5dd131f: Provide Away mode switch

### Patch Changes

- Updated dependencies [b2760cc]
  - @busse/pluggit@2.0.0

## 1.1.4

### Patch Changes

- Updated dependencies [24761fb]
  - @busse/net-scan@1.0.1

## 1.1.3

### Patch Changes

- 3514d07: Replace evilscan with @busse/net-scan
- Updated dependencies [f0b6f58]
- Updated dependencies [c4f6221]
  - @busse/net-scan@1.0.0
  - @busse/pluggit@1.1.1

## 1.1.2

### Patch Changes

- 1b6c645: fix license string

## 1.1.1

### Patch Changes

- c7a1b01: improve Plugin UI

## 1.1.0

### Minor Changes

- 1431c77: Support set/get manual mode

### Patch Changes

- Updated dependencies [1431c77]
- Updated dependencies [a2ab347]
  - @busse/pluggit@1.1.0

## 1.0.0

### Patch Changes

- ef799a5: first release
