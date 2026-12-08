# `adb devices` output

- `devices-none.stdout`: the real stdout of `adb devices` (platform-tools 37.0.1) with no device attached, captured on
  2026-12-08. The `* daemon not running; starting now…` lines go to stderr and are not in it.
- `devices-server-started.stderr`: the real stderr of `adb devices` (platform-tools 37.0.1, captured on
  2026-12-08 with no adb server running), which started the server. Its two lines are printed by
  `__adb_check_server_version` in `client/adb_client.cpp` (`* daemon not running; starting now at <socket>` and
  `* daemon started successfully`); its stdout was byte-for-byte `devices-none.stdout`.
- `devices-emulator.stdout`, `devices-two.stdout`, `devices-offline.stdout`, `devices-physical.stdout` (one USB device
  online): test inputs written in the format adb's own source prints for the short listing (`append_transport` in `packages/modules/adb/transport.cpp`:
  `<serial>\t<state>\n` per device after the header line, sorted by type then serial; states such as `device`,
  `offline`, `unauthorized`). The serials are examples, not devices.
