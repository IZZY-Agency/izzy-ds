# `adb devices` output

- `devices-none.stdout`: the real stdout of `adb devices` (platform-tools 37.0.1) with no device attached, captured on
  2026-12-08. The `* daemon not running; starting now…` lines go to stderr and are not in it.
- `devices-emulator.stdout`, `devices-two.stdout`, `devices-offline.stdout`: test inputs written in the format adb's
  own source prints for the short listing (`append_transport` in `packages/modules/adb/transport.cpp`:
  `<serial>\t<state>\n` per device after the header line, sorted by type then serial; states such as `device`,
  `offline`, `unauthorized`). The serials are examples, not devices.
