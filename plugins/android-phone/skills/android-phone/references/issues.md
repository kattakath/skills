# Android issue log

One row per issue that cost a session real time: **symptom / cause / fix / status**. Label each
claim **measured** (run and seen), **inferred** (reasoned from evidence) or **unknown**.

- **Add new issues here**, in the same shape, so the next session doesn't rediscover them.
- **Anything code can prevent goes to kattakath/nix-config** (`packages/android-phone.nix`,
  the Escrcpy module, `android-emu`); this log records it and names the change.
- **No device identifiers** (serial, mDNS name, IP address): this repo is public.

Versions when the 2026-12-23 rows were logged: scrcpy 5.0.1, Escrcpy 3.3.1, an Android 17
Samsung phone, an Android 15 emulator.

## Mirroring (scrcpy)

| # | Symptom | Cause | Fix | Status |
|---|---|---|---|---|
| M1 | No mirror window opens, or the mirror goes blank | The phone dozed, or its lock screen timed out | Wake the phone; mirror with `--keep-active` | **Measured** 2026-12-23. **Prevented:** `android-phone mirror` adds `--keep-active` by default (nix-config 0cc80941) |
| M2 | The mirror is black on the phone's PIN page; the phone itself is fine | **Inferred**: the PIN page is a secure surface, so the capture shows black | Unlock on the device itself | **Observed** on the Samsung, 2026-12-23 |
| M3 | scrcpy exits **139** (SIGSEGV) on the Samsung with `--video-codec=h265` plus audio | **Unknown**. h265 + audio crashed 2 of 2 runs; h265 + `--no-audio` ran (1 run); h264 + audio ran 4 of 4 | Use **h264** (the default) | **Measured**, cause open. The `coreutils-*.ips` crash reports from those runs are GNU `timeout` re-raising the child's signal, not scrcpy's own report; none from scrcpy was found. Upstream: see the note under this table |
| M4 | `--display-ime-policy is only supported on a secondary display`; plain mirroring exits 1 | scrcpy accepts the flag only with a virtual display (`--new-display`) | Leave it out of plain mirroring. Escrcpy stores it as a default but sends it only when it launches an app on a virtual display | **Measured**; Escrcpy behaviour read in its source |
| M5 | `scrcpy --start-app` finds no app, or several, yet exits **0** ("No app found", "No unique app") | scrcpy reports the lookup only in its log | **Prevented:** `android-phone app` resolves the package first and reads success from the device (a visible task of that package on a new display), never from scrcpy's exit code (nix-config 0e290e39) | **Measured** on pixel, scrcpy 5.0.1, 2026-12-23 |
| M6 | Several scrcpy starts at once fail or cross their connections | They collide on local port 27183 | **Prevented:** `android-phone app` (and its app listing) start scrcpy under one lock, held until the window is confirmed (nix-config 0e290e39) | **Measured** 2026-12-23 (three starts at once) |

**M3 upstream (searched 2026-12-23):** no Genymobile/scrcpy issue reports a client
segfault with h265 + audio. Related: 5.x turns **hardware decoding on by default**, which is
VideoToolbox on macOS. #7072 (h265 hardware decoding garbled, Windows) was fixed in 5.0.1.
PR #7168 (re-select the decoder on a new session, macOS VideoToolbox) is merged but not yet
released. **Inferred** suspect: h265 hardware decoding, not audio. One `--no-audio` run is
too few to clear audio. Tests that would settle it: h265 + audio with `--hwdec=disabled`;
h265 with `--audio-codec=aac`; scrcpy's own report in `~/Library/Logs/DiagnosticReports`.

## Escrcpy (GUI)

| # | Symptom | Cause | Fix | Status |
|---|---|---|---|---|
| E1 | Settings vanish at launch: `scrcpy.global` became `{}` | `seedStoreDefaults`: if a scope lacks a key that has an effective default, it REPLACES the whole scope with just the missing defaults | Quit Escrcpy, back up `config.json`, edit it, keep `"--display-ime-policy"` in every scope and `common.appCloseCode` set, relaunch, and compare. With both present, two relaunches kept everything. Permanent settings belong in nix-config's `escrcpyToolDirs` merge | **Measured** 2026-12-23. **Prevented:** nix-config's Escrcpy merge fills the app's absent common defaults, so a scope never lacks one (nix-config 1214f9ee) |
| E2 | Two mirrors per device after relaunching Escrcpy (autoMirror on) | Quitting Escrcpy leaves its scrcpy children running | After quitting, stop the leftover `escrcpy-scrcpy-dir/scrcpy` processes | **Measured** 2026-12-23 |
| E3 | A device's name and settings are gone in Escrcpy | Escrcpy keys them by adb id; an `ip:port` id goes stale when the port changes | Re-apply them under the new id; prefer the mDNS transport | **Measured** for `ip:port`. The mDNS name was the same before and after one reboot, so `android-phone connect` keeps the mDNS transport (nix-config 2a77fe86). Whether it survives re-pairing is **untested** |
| E4 | The Shortcuts tab's hotkey recorder saves Control+Option+Command+M as "MOD+Alt+µ", Control+Shift+M as "MOD+Shift+M" and Control+Command+M as "MOD+M" | **Inferred** from those results: it records the character typed, which Option changes, and folds Control and Command into one MOD | Use Option plus a function key: Option+F1, F2 and F3 recorded cleanly and work system-wide while Escrcpy runs. Running a Start Mirroring shortcut while that device's mirror is open starts a SECOND mirror | **Measured** 2026-12-23, Escrcpy 3.3.1; F2 still worked after an app restart. Shortcuts are not in `config.json`, so nix-config's merge does not cover them; the tab's import and export buttons are **untested** |

## Connection

| # | Symptom | Cause | Fix | Status |
|---|---|---|---|---|
| C1 | The phone dropped; the Mac's adb server was not running | **Unknown** | `android-phone connect` restarts it and reconnects | **Measured** once, 2026-12-23 |
| C2 | KDE Connect on the phone stops in the background | Android battery optimisation kills it | Exempt it from battery optimisation (added by hand, seen in the whitelist) | **Measured** 2026-12-23. **Prevented:** `android-phone kdeconnect-grants` sets and verifies the exemption (nix-config 0cc80941) |
| C3 | `android-phone connect <name>` says "not <name> (serial mismatch)", yet the phone is reachable (ping answers, its `_adb-tls-connect` mDNS service is advertised, the TCP port is open) | The phone revoked the pairing trust, so `adb connect` failed every time. The wrapper's `connect_named` (nix-config `packages/android-phone.nix`) ignores that failure, reads an empty `ro.serialno` and reports a mismatch | Re-pair: open **Pair device with pairing code** on the phone and run `android-phone pair <ip:port shown in that dialog>`. The `_adb-tls-pairing` mDNS service is advertised only while that dialog is open | **Measured** 2026-12-30 on the Samsung. **Prevented:** `connect_named` now reports revoked pairing trust on an empty serial (nix-config 96dbc75) |

## Device settings

| # | Symptom | Cause | Fix | Status |
|---|---|---|---|---|
| S1 | After `adb shell settings put global device_name <name>`, the device name changes but Bluetooth keeps the old one | **Unknown**: the setting alone does not reach Bluetooth | Open About (`am start -a android.settings.DEVICE_INFO_SETTINGS`), open the device-name box and confirm it, even when it already shows the new name; the emulator asks for a second OK. Check: `settings get secure bluetooth_name`, and the Name line in `dumpsys bluetooth_manager` | **Measured** 2026-12-23 on the Android 17 Samsung (Bluetooth off) and the Android 15 emulator (Bluetooth on); both Bluetooth names changed after the fix. Whether the hotspot name follows is **unknown** |

## Emulator

| # | Symptom | Cause | Fix | Status |
|---|---|---|---|---|
| A1 | "Is the emulator running?" said yes when it was not | A broad `pgrep -f 'qemu-system\|emulator.*-avd'` matched the checking shell's own command line | Check `adb devices` for an `emulator-*` row, or `android-phone resolve pixel` (exits 1 when it is not running) | **Inferred** 2026-12-23 |
