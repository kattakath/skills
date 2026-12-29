---
name: android-phone
compatibility: "macOS. Requires the `android-phone` CLI (kattakath/nix-config packages/android-phone.nix), which wraps adb and scrcpy."
description: >-
  Operate a PHYSICAL Android device over ADB from this Mac — wired or wireless —
  using the fleet `android-phone` CLI (packages/android-phone.nix): pair, connect,
  disconnect, bootstrap USB→TCP/IP, mirror via scrcpy, and open one app in its own
  window (`android-phone app`). Use when the user asks to "connect my phone",
  "open WhatsApp from samsung in its own window", "open Clock on pixel", "show me
  one app from my phone", "list the apps on my phone", "pair my android", "adb over wifi", "wireless debugging",
  "mirror my phone screen", "scrcpy", "adb can't see my device", "Escrcpy can't
  find my phone", "Escrcpy auto discover not working", "QR pairing keeps spinning",
  or any ADB connectivity/diagnosis task. Also covers the traps of automating apps
  inside a Samsung "Secure Folder" ("look inside the Secure Folder", "the app in my
  secure folder", Knox work profile) — no UI tree, wrong-profile launches, black
  secure screens. For the virtual emulator (locking, PIN, fingerprint) use the
  sibling `android-emulator` skill; general app-UI driving is the plugin's `mobile-mcp` server.
---

# Android over ADB — the `android-phone` operator

Always reach for the **`android-phone`** wrapper (on PATH via Home Manager) instead of
raw `adb`/`scrcpy` invocations. It encodes several live-diagnosed adb footguns
(documented in `packages/android-phone.nix` in kattakath/nix-config) that raw adb
makes you re-learn every time. The wrapper resolves `adb` and `scrcpy` at run time:
- `adb` is the Android SDK's platform-tools copy, through `$ADB`, else `adb` on PATH.
- `scrcpy` comes from PATH.
- There is no Homebrew adb, because the `android-platform-tools` cask is gone. So don't
  `brew install` one.

## Command surface

| Command | What it does |
| --- | --- |
| `android-phone list` | Three labeled sections: USB, connected wireless, mDNS-discoverable (paired-connectable vs pairing-mode, each with the exact next command to run) |
| `android-phone pair <ip:port> [code]` | Pair with the code from *Settings → Wireless debugging → Pair device with pairing code* |
| `android-phone connect [ip:port\|name]` | Connect to an already-paired device; with no arg it auto-resolves the sole mDNS-advertised device (errors with a pick-list if >1) |
| `android-phone disconnect [ip:port]` | Drop one wireless connection, or all if omitted |
| `android-phone unpair [serial]` | Best-effort: disconnect + open the device's Wireless-debugging settings so the user can tap Forget |
| `android-phone tcpip [serial] [port]` | USB-connected device → TCP/IP mode (default 5555) + connect, **no** mirror — for `adb shell`/install workflows |
| `android-phone wireless [serial]` | USB device → wireless bootstrap **and** mirroring in one step (`scrcpy --tcpip`) |
| `android-phone mirror [serial] [-- scrcpy-args…]` | Start scrcpy; auto-picks the sole authorized device; pass-through args after `--` (e.g. `-- --stay-awake --turn-screen-off`). Adds `--keep-active` by default; `ANDROID_PHONE_KEEP_ACTIVE=0` leaves it out |
| `android-phone kdeconnect-grants [serial]` | Grant KDE Connect READ_LOGS and the overlay app-op, exempt it from battery optimisation, restart it, and verify all three (exit 1 if any is missing) |
| `android-phone app <device> <app> [-- scrcpy-args…]` | **The default way to open one app in its own window** (not raw scrcpy). Connects a named device first, then opens the app on a NEW virtual display. `<app>` is a package or a name: exact package, then exact name, then name prefix. Several or no matches list the candidates and exit 1. An open window for that app is brought forward, not doubled. Exit 0 only once the device shows the app on the new display. Log: `~/.local/state/android-phone/app-<device>-<pkg>.log` |
| `android-phone apps <device>` | List the device's launchable apps (name, package) |
| `android-phone resolve <name\|adb-id>` | Print the live adb id for a device name: `adb -s "$(android-phone resolve pixel)" shell …` |
| `android-phone doctor` | Tool paths, `adb mdns check`, then the full `list` — **run this first when anything misbehaves** |

**Device names, not ids.** Every `[serial]` above, and `disconnect`, also takes a NAME,
resolved at call time to the live adb id (`android-phone mirror samsung`). adb ids move:
a wireless port changes on reboot, and an emulator's port depends on start order.

- **`pixel` is built in:** the running emulator whose AVD is `pixel`, whatever its port.
- **Other names** come from a hand-placed private file, `~/.config/nix-config/android-devices`
  (`$ANDROID_PHONE_DEVICES` overrides the path). One line each: `<name> serial <ro.serialno>`
  or `<name> avd <avd-name>`. In the fleet, `samsung` is the phone. The file stays private,
  because a serial is a device identifier.
- **An unknown or disconnected name exits 1** and lists the known names. It never falls
  through to another device.
- **`connect <name>`:** a phone name connects that phone; `connect pixel` boots the emulator
  through `android-emu` if it is not running (never creates an AVD). Pairing and unlocking stay
  manual. **Untested:** connecting `samsung` from fully disconnected, and a cold boot of `pixel`
  through `connect` (checked only with a fake adb, or in part), and `app`'s lock-screen error.
- **For the emulator,** `connect pixel`, `app pixel <app>`, `apps pixel` and `resolve pixel`
  apply (`app pixel Clock` measured 2026-12-23). The phone-only commands (`pair`, `tcpip`,
  `wireless`, `unpair`, `kdeconnect-grants`) don't. `mirror pixel` resolves, but it hasn't been
  tried on the emulator.

## Driving an app by device name — mobile-mcp, on the MAIN display

Use the plugin's `mobile-mcp` server; write no per-app tap scripts. Measured 2026-12-23 with
`@mobilenext/mobile-mcp` 1.0.15 (`mobile_list_available_devices`):

| Fleet name | mobile-mcp device id |
| --- | --- |
| `pixel` (emulator) | `pixel`, the AVD name, not `emulator-5554` |
| `samsung` (phone) | its adb id: exactly what `android-phone resolve samsung` prints |

**mobile-mcp works on the main display only,** so it cannot drive an app that
`android-phone app` put on a virtual display. Read in its `lib/android.js`: screenshots use the
first internal display, taps are `input tap` with no display id, and the element tree is a default
`uiautomator dump`. Measured: with Clock open on a virtual display, `mobile_get_foreground_app`
still named another window's app, and `screencap -d <virtual display id>` failed (SurfaceFlinger
lists only the physical display). To drive an app with mobile-mcp, open it on the main screen
(`mobile_launch_app`, seen in `android-phone mirror`); use `app` for a window you only watch or
use by hand.

## The footguns the wrapper absorbs (don't fight them manually)

- **Pairing port ≠ connect port.** The ip:port on the *"Pair device with pairing
  code"* screen is only for `pair`; the main Wireless-debugging screen's ip:port is
  only for `connect`. They are unrelated ports advertised as distinct mDNS service
  types (`_adb-tls-pairing._tcp` vs `_adb-tls-connect._tcp`).
- **The connect port changes** on Wi-Fi reconnect or device reboot — never hardcode
  an ip:port; `connect` with no argument re-resolves from mDNS each time.
- **adb's private mDNS cache goes stale** (separate from macOS's mDNSResponder —
  `dns-sd -B` can see the phone while `adb mdns services` reports nothing). The
  wrapper already retries once through an adb server restart; if `list` still shows
  nothing, the honest causes are Wireless debugging off, a different Wi-Fi
  network, or a **sleeping phone** (ping well above LAN latency — it stops
  answering live mDNS queries), not a local mDNS block. `dns-sd` is no tiebreaker
  here: an answer in ~1 ms is mDNSResponder's cache, not proof the phone is up.
- **There is no scriptable unpair.** Pairing trust can only be revoked ON the
  device (*Wireless debugging → tap device → Forget*); `unpair` gets the user to
  that screen, nothing more. Don't hunt for an adb flag that doesn't exist.
- **One device can list twice** (ip:port serial + raw mDNS instance name = two
  transports, one phone). The wrapper dedupes for `mirror`; if you parse
  `adb devices -l` yourself, expect duplicates.
- **The adb server can be found stopped** and the phone dropped (cause unknown, C1):
  `android-phone connect` recovers it.
- **KDE Connect needs a battery-optimisation exemption** to keep running (C2); `kdeconnect-grants` sets it.

## Escrcpy (GUI) — its discovery is NOT adb's

Escrcpy's **Auto Discover** and **QR pairing** run their own mDNS browser inside the
app (the `bonjour-service` npm library in its renderer helper); only the final
pair/connect goes through adb. So `android-phone list` seeing the phone proves
nothing about Escrcpy, and no adb setting fixes its discovery.

Symptom: *"No connectable devices found…"*, or the QR spinner never progresses
after the phone scans, while `adb mdns services` lists the phone (even its
`ADBQR-…` pairing instance).

1. **Phone awake?** Unlocked, Wireless-debugging screen open. Check: `ping` at
   normal LAN latency, and `adb mdns services` lists `_adb-tls-connect`.
2. **A/B the launcher.** Quit Escrcpy, then start it from Bash:
   `nohup /Applications/Escrcpy.app/Contents/MacOS/Escrcpy >/dev/null 2>&1 & disown`.
   Ask the user to click Auto Discover once. Discovery now works but the Dock
   launch does not → the cause is macOS **Local Network privacy**: a terminal
   launch is attributed to the terminal's grant instead of the app's.
3. **Fix (human gate, GUI only):** System Settings → Privacy & Security → Local
   Network → Escrcpy **OFF, then ON** (switch on any `Electron`/`Escrcpy Helper` row
   too), then relaunch from the Dock. Check: Auto Discover finds the phone.
4. "Devices were discovered but connection failed" after discovery works just
   means **not paired yet**: pair with the QR code, then Auto Discover connects.

Why it recurs: Escrcpy ships **adhoc-signed** (`codesign -dv` → `Identifier=Electron`,
`Signature=adhoc`), and the Local Network grant is tied to that signature. Every
reinstall or cask upgrade produces a new one, while Settings still shows the old
toggle as **ON** — so "it's already allowed" is not evidence (measured 2026-10-25).
The grant cannot be scripted, so expect to repeat step 3 after each Escrcpy update.

Escrcpy and scrcpy traps, logged in `references/issues.md` (measured 2026-12-23):

- **Settings wiped at launch:** a scope missing a defaulted key is REPLACED by the defaults
  (E1). Quit first, back up `config.json`, and keep `"--display-ime-policy"` in every scope.
- **`--display-ime-policy` breaks plain mirroring** (exit 1): it needs a virtual display (M4).
- **Quitting leaves mirrors running**, so a relaunch doubles them (E2).
- **Settings follow the adb id;** an `ip:port` id goes stale when the port moves (E3).
- **No window or a blank mirror:** wake the phone (`mirror` already adds `--keep-active`; M1). A black PIN
  page needs an unlock on the device (M2).
- **h265 + audio exits 139 on the Samsung:** use h264 (M3).

## Issue log — record every new Android issue

`references/issues.md` is the one log: **symptom / cause / fix / status**, labelled
measured, inferred or unknown, with no device serial, mDNS name or IP. Add a row for any new
Android issue. Anything code can prevent goes to kattakath/nix-config as a change; the row
names it.

## Samsung Secure Folder — a second Android user, driven blind

A Secure Folder is a separate Android user (Knox), and every app inside it is a second
copy of the main-profile app with its own accounts and data. Measured on a Galaxy S24
Ultra, 2026-10-25:

| Trap | What happens | Do instead |
| --- | --- | --- |
| **No UI tree** | `mobile_list_elements_on_screen` returns only the status bar for Secure-Folder apps; `adb shell` cannot reach the user (permission denied) | Screenshots + coordinate taps; multiply by the scale the screenshot reports |
| **Wrong-profile launch** | `mobile_launch_app <package>` opens the **main-profile** copy | `mobile_launch_app com.samsung.knox.securefolder` (folder must be unlocked by the human), tap the folder's 🔍, type the app name, tap the single result |
| **Taps mid-animation** | The folder opens with a zoom; a tap during it lands on a different icon (it opened Settings and botim) | Take a second screenshot until the layout is stable before tapping |
| **Lost flow on return** | Relaunching the folder restarts the activity, so a one-time email verification has to start over | Return with `APP_SWITCH` (Recents) and tap the card |
| **Black screenshots** | Samsung-account screens set FLAG_SECURE and capture as solid black; the folder's notifications read "Content hidden" | Verify server-side (the account's web dashboard, the inbox), or ask the human to read the screen |
| **Background stalls** | A WhatsApp cloud backup sat at 3% while backgrounded, then ran 3%→100% in about a minute in the foreground | Keep long uploads in the foreground |

Typing works through adb input on the focused field: `adb shell input keycombination 113 29`
(select all) then `input keyevent 67` clears it. adb cannot type emoji, so set them with
`mobile_clipboard` and paste with `input keyevent 279`.

**Contacts are per profile, and uploads take all of them.** A social app's "upload contacts"
sends every contact on that profile, from every signed-in Google account. Before turning
uploads on, remove any account whose contacts must stay out (Settings → Manage accounts →
the account → Remove account; the data stays in that Google account). Samsung's *Merge
duplicate contacts* only links cards on the device. Google Contacts keeps them separate
until you merge them at contacts.google.com (*Select* → *Merge*).

**Samsung Pass inside a Secure Folder has no sync.** Changing the Samsung account ID warns
that unsynced Pass data is deleted, and the folder's Pass settings offer no "Account and
syncing". Use *Export data to phone* (`.spass`, needs the human's biometric) first, or
accept the loss. Passkeys usually do not survive an export.

## Routing to neighbors

- **Driving app UIs** (tap/type/screenshot inside apps): use the `mobile-mcp`
  server *after* this skill gets the device connected, on the main display (see Driving an
  app by device name).
- **Virtual emulator**: boot it with `android-emu` (no name boots `pixel`), `android-phone
  connect pixel`, or the "Android Emulator" Spotlight app (see Device names for what applies). Unlocking and fingerprint enrollment there are the
  sibling `android-emulator` skill.
- **Modifying the tooling itself**: that's a kattakath/nix-config session
  (`packages/android-phone.nix`), rebuilt via `darwin-rebuild switch`.
