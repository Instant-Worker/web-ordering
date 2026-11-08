# Servana Counter printing: driver guide

This guide is for the Android shell that hosts the Counter web app (ADR-022). The web side is in `src/lib/printing`, and the server side is described in `docs/COUNTER_API.md` under "Printing". Here you find how each printer SDK's results map onto the one contract in `bridge.ts` and `errors.ts`.

The codes and values below come from the SDK binaries (Maven Central, GitHub) and Epson's ESC/POS guide v10.13. The vendors' documentation sites could not be reached from the build environment. Entries marked **[A]** are assumptions that still have to be checked against official documentation or a real printer.

## The one rule

The shell answers every `print` call with exactly one outcome:

| Outcome | When | What the app does |
| --- | --- | --- |
| `printed` | The SDK confirmed the job finished (table below). | Done. `warnings` such as `paper_near_end` show as a notice. |
| `failed` | Nothing reached the printer: the status check before sending said no, the connection could not open, or the SDK refused the job before any byte went out. | Retries by itself, or once the printer is ready again (`errors.ts`). |
| `uncertain` | Anything else after bytes left the device: an error mid-job, a timeout, a lost connection, a missing callback. | Waits for the cashier: "sudah keluar" or "cetak ulang" (the copy says CETAK ULANG). |

The error code alone never decides the outcome. The same `paper_out` is `failed` when the status check found it before sending, and `uncertain` when it came back mid-job, because half a ticket may be on the paper. When in doubt, answer `uncertain`: a question to the cashier costs a tap, while a duplicate kitchen ticket costs a dish.

Every `print` call must:

1. Read the status first (`status()` does the same), and answer `failed` with the first problem if the printer is not ready.
2. Send all copies as one job and wait for the completion signal.
3. Time out on its own before the two-minute server lease runs out. 60 seconds is a sensible cap.

## Printers on one device (KSR-03)

The server knows stations, not printers (ADR-110). Which printer prints a station's job is the device's own setting, kept in the device's local storage under `servana.counter.print-setup` and never sent to the server. `src/lib/printing/local-setup.ts` holds the rules.

- A device may have up to six printers, for example the built-in Sunmi printer and a LAN printer in the kitchen. Each has a name, a driver and connection, an address, the paper width (58 or 80 mm), copies, whether it opens the cash drawer, and whether a job whose bytes were all written counts as printed (`acceptUnconfirmed`).
- Each printer serves some stations (or every station the device holds) and one or both kinds of paper: customer documents (`receipt`, `bill`, `table_qr`, `shift_report`) and kitchen paper (everything else).
- A job goes to the first printer that serves its station and its kind. A job without a station goes only to a printer that serves every station.
- When no printer serves a job, the spooler claims nothing, shows the alert `no_printer` ("Belum ada printer untuk station ini") and the job stays queued for this device. It prints as soon as a printer is set up. The setup screen also warns before that happens: it lists each station of this device that has no printer for a kind of paper.
- The spooler runs one job at a time per printer and lets two printers print side by side, so a kitchen printer without paper does not hold back the bar printer.
- A device with nothing saved prints on the built-in printer when the shell says it has one (Sunmi, iMin). Any other device starts with no printer and asks for one.
- "Cetak uji" prints the conformance sheet below on one printer. It claims no job on the server.
- Pairing the device again clears the setup, because another store's stations mean nothing here.

## Conformance sheet (KSR-10)

`src/lib/printing/conformance.ts` builds one sheet that goes through the same path as a ticket on every printer we support. The procedure, the expected result for each printer and the table of results are in `docs/qa/kesesuaian-printer.md`. The sheet's ESC/POS bytes are pinned by a hash in `tests/printer-conformance.test.ts`: when you change the sheet or the encoder, print the new sheet on the real printers again before you update the hash. The same test checks that the status codes in the tables below exist in `errors.ts`.

## One driver interface

Every printer is driven the same way: connect, read the status, send, close. A driver implements only those four steps for its SDK. The shell's shared `PrintRunner` turns them into `print`, `status` and `openDrawer`, so the one rule above is written once and a new printer is one new class.

```kotlin
interface PrinterDriver {
    val name: String                 // "escpos", "sunmi", "epson", "star", "imin"
    val connections: List<String>    // as DRIVER_CONNECTIONS in bridge.ts
    suspend fun hasBuiltinPrinter(): Boolean = false
    suspend fun discover(connection: String, timeoutMs: Long): List<DiscoveredPrinter>

    /** Opens the printer. Throws PrinterException(code) when it cannot; nothing has been sent yet. */
    suspend fun connect(target: PrinterTarget): PrinterSession
}

interface PrinterSession {
    /** Reads the printer's status now. */
    suspend fun status(): PrinterStatus

    /**
     * Sends one job (every copy, and the drawer kick when asked) and waits for the SDK's completion signal.
     * Returns Confirmed when the printer confirmed it, NotSent when the SDK refused it before any byte went
     * out, Written when every byte was written and flushed but this printer has no way to confirm (plain
     * ESC/POS without a GS ( H answer), Unconfirmed otherwise. Throwing counts as Unconfirmed.
     */
    suspend fun send(job: PrintJob): SendResult

    /** Releases the connection. Called once, always, even after a failure. Never throws. */
    suspend fun close()
}

data class PrintJob(val copies: Int, val escpos: ByteArray, val blocks: List<Block>, val openDrawer: Boolean, val acceptUnconfirmed: Boolean)

sealed class SendResult {
    data class Confirmed(val warnings: List<String> = emptyList()) : SendResult()
    data class NotSent(val code: String, val detail: String) : SendResult()
    data class Written(val warnings: List<String> = emptyList()) : SendResult()
    data class Unconfirmed(val code: String, val detail: String) : SendResult()
}
```

`PrintRunner` does the rest, the same way for every driver:

| Step | Result |
| --- | --- |
| `connect` throws | `failed` with its code |
| `status()` has a blocking problem | `failed` with that problem; nothing is sent |
| `send` returns `Confirmed` | `printed`, with the warnings |
| `send` returns `NotSent` | `failed` |
| `send` returns `Written` and the request has `acceptUnconfirmed: true` | `printed`, with the warnings |
| `send` returns `Written` and `acceptUnconfirmed` is false | `uncertain` with code `unconfirmed` |
| `send` returns `Unconfirmed`, throws, or passes `PRINT_TIMEOUT_MS` (60 s) | `uncertain` |
| Always | `close()` in a `finally` |

`status` is `connect`, `status()`, `close()`. It answers `{ ready, problems, detail? }`; `detail` carries the words of a failed connect or status read (for a bad LAN address, the address and an example), and the Counter screen shows it under the alert. Shells before `detail` leave it out. `openDrawer` is a `send` with an empty job and `openDrawer = true`. Connections are not kept open between jobs: each print opens and closes its own, so a printer turned off between jobs gives a clean `failed` rather than a stale socket. A driver may keep the SDK's service bound (Sunmi, iMin) as long as `connect` and `close` still mean the same thing to the runner.

Adding a printer: write a `PrinterDriver`, map its SDK errors to codes in `errors.ts` (sections below), add it to `PrinterDrivers.create`, and add its value to `PRINTER_DRIVERS` and `DRIVER_CONNECTIONS` in `bridge.ts`. Nothing on the server or in the Counter screens changes.

The shim defines `window.ServanaCounterNative` at document start, then dispatches the window event `servana-native-ready`.

`setDeviceId(id | null)` is optional. Shells with native crash reporting use it to tag crashes with the paired device's id. The app calls it after pairing, and again once it knows the device after a restart, with `null` while it shows the pairing screen. The app checks the method exists first, so older shells keep working.

## Layout blocks

`PrintJob.escpos` is the whole ticket; drivers that send ESC/POS bytes need nothing else. Drivers that build their own commands from `blocks` (Star) must handle every block type in `src/lib/printing/layout.ts`:

| Block | Meaning |
| --- | --- |
| `text` | `size` is `small` (Font B: 42 characters on 58 mm, 64 on 80 mm), `normal`, `tall` (double height) or `large` (double width and height). |
| `rule`, `feed`, `cut`, `qr` | As before. |
| `image` | A one-colour bitmap from the receipt template (ADR-026): `width` dots (a multiple of 8, at most 384), `height` rows, `data` Base64 of rows packed 8 dots a byte, most significant bit first, 1 = black. Print it centred; ESC/POS sends it as `GS v 0` in bands of 128 rows. A driver that cannot print images leaves the block out rather than failing the job. |

## Completion signals

| Driver | Confirms "printed" | Note |
| --- | --- | --- |
| `epson` | `onPtrReceive` with `CODE_SUCCESS` (0) | `sendData` returns at once. The result arrives in the callback. |
| `sunmi` | Transaction mode: `lineApi().enableTransMode(true)`, then `printTrans`, which calls `onResult` with 0 | Line mode prints as the data arrives and never confirms, so do not use it. printerx drops the service's `onRaiseException`, so a missing callback within the timeout means `uncertain`. |
| `star` | `printAsync` returns normally | It fails with `PrintingTimeout` if the printer does not confirm. [A] Where the spooler is supported, `getSpoolJobStatusAsync` gives `PrintSucceeded`. |
| `imin` | `commitPrinterBuffer` callback `onPrintResult` with 1 (SDK 2.0: 1 is success, 0 is failure) | `PrinterHelper` swallows `RemoteException`, so only the callback counts. |
| `escpos` | `GS ( H` fn 48: send `1D 28 48 06 00 30 30 d1 d2 d3 d4` after the job. The printer answers `37 22 d1 d2 d3 d4 00` once everything before it has printed. | Supported on Epson TM models, unknown on Xprinter, Rongta and others. Probe at setup: when no answer comes within 3 s, the printer has no confirmation and `send` returns `Written` once every byte is written and flushed. The printer setting "Anggap tercetak begitu terkirim" (`acceptUnconfirmed`, ADR-027, on by default for ESC/POS) turns that into `printed`; without it the job is `uncertain` and waits for the cashier. The status read before sending still stops a job for a printer without paper or with its cover open. |

## Status before printing

| Driver | Call |
| --- | --- |
| `epson` | `Printer.getStatus()` → `PrinterStatusInfo`. Live changes come from `startMonitor()` and `onPtrStatusChange`. |
| `sunmi` | `printer.queryApi().getStatus()` → `Status` |
| `star` | `getStatusAsync()` → `StarPrinterStatus`. `PrinterDelegate` sends paper and cover events. |
| `imin` | `getPrinterStatus()`. The broadcast `com.imin.printerservice.PRITER_STATUS_CHANGE` also reports changes. |
| `escpos` | `DLE EOT 1..4` (real-time, answered ahead of queued data), where the printer can talk back (TCP, Bluetooth SPP, USB bulk in) |

## Mapping to `errors.ts`

### Epson ePOS2

**Exceptions thrown by `connect`.** These map to `failed`, and in the rare case of a throw from `sendData`, to `uncertain`.

| Exception | Code |
| --- | --- |
| `ERR_CONNECT` (2) | `printer_offline` |
| `ERR_TIMEOUT` (3) | `timeout` |
| `ERR_NOT_FOUND` (7) | `not_found` |
| `ERR_IN_USE` (8), `ERR_PROCESSING` (6) | `busy` |
| `ERR_MEMORY` (4) | `memory` |
| `ERR_PARAM` (1), `ERR_ILLEGAL` (5), `ERR_TYPE_INVALID` (9) | `invalid_job` |
| `ERR_UNSUPPORTED` (15) | `unsupported` |
| `ERR_DISCONNECT` (10) | `disconnected` |
| `ERR_FAILURE` (255) | `unknown` |

**`onPtrReceive` codes after sending.**

- `uncertain` unless noted otherwise:
  - `CODE_ERR_EMPTY` (7) → `paper_out`
  - `CODE_ERR_COVER_OPEN` (4) → `cover_open`
  - `CODE_ERR_CUTTER` (5) → `cutter_error`
  - `CODE_ERR_MECHANICAL` (6), `CODE_ERR_PAPER_JAM` (25) → `mechanical_error`
  - `CODE_ERR_AUTORECOVER` (3) → `auto_recover_error`, or `overheated` when `getAutoRecoverError` reports `HEAD_OVERHEAT`, `MOTOR_OVERHEAT` or `BATTERY_OVERHEAT`
  - `CODE_ERR_UNRECOVERABLE` (8) → `unrecoverable_error`
  - `CODE_ERR_WAIT_REMOVAL` (32) → `wait_removal`. The job may still print once the paper is taken, so never retry it.
  - `CODE_ERR_TIMEOUT` (1) → `timeout`
  - `CODE_ERR_DISCONNECT` (36) → `disconnected`
  - `CODE_ERR_SYSTEM` (9), `CODE_ERR_PORT` (10) → `bad_response`
  - `CODE_ERR_FAILURE` (255) → `unknown`
- `failed`:
  - `CODE_ERR_DEVICE_BUSY` (33), `CODE_ERR_IN_USE` (34), `CODE_ERR_TOO_MANY_REQUESTS` (16) → `busy`
  - `CODE_ERR_CONNECT` (35) → `printer_offline` [A]
  - `CODE_ERR_BATTERY_LOW` (15) → `battery_low` [A]
- `PrinterStatusInfo.getPaper()` `PAPER_NEAR_END` (1) is the `paper_near_end` warning.

### Sunmi printerx (`Status`)

| Status | Code |
| --- | --- |
| `READY` (0) | ready |
| `OFFLINE` (-1), `COMM` (-2) | `printer_offline` |
| `ERR_PAPER_OUT` (-1000) | `paper_out` |
| `ERR_PAPER_JAM` (-1001), `ERR_STEP` (-1080) | `mechanical_error` |
| `ERR_PAPER_MISMATCH` (-1002) | `invalid_job` |
| `ERR_PRINTER_HOT` (-1010), `ERR_MOTOR_HOT` (-1011) | `overheated` |
| `ERR_COVER` (-1020), `ERR_COVER_INCOMPLETE` (-1021) | `cover_open` |
| `ERR_CUTTER` (-1030) | `cutter_error` |
| `UNKNOWN` (-3) | `unknown` |

`SdkException` "Not found print service" maps to `not_found`, and "Print service disconnected" to `service_disconnected`. printerx has no paper-near-end state.

For the older `IWoyouService`, `updatePrinterState()` returns:

| Value | Code |
| --- | --- |
| 1 | ready |
| 2 | `busy` |
| 3 | `printer_offline` |
| 4 | `paper_out` |
| 5 | `overheated` |
| 6 | `cover_open` |
| 7 | `cutter_error` |
| 505 | `not_found` |
| 507 | `unrecoverable_error` |

### Star StarXpand (`stario10`)

| Result | Code | Outcome |
| --- | --- | --- |
| `StarIO10NotFoundException` | `not_found` | `failed` from `open`, `uncertain` from `print` |
| `StarIO10CommunicationException` | `printer_offline` / `disconnected` | `failed` from `open`, `uncertain` from `print` |
| `StarIO10InUseException` | `busy` | `failed` |
| `StarIO10IllegalHostDeviceStateException` | `bluetooth_off` (Bluetooth, USB or network off on the device) | `failed` |
| `StarIO10UnsupportedModelException` | `unsupported` | `failed` |
| `StarIO10ArgumentException`, `StarIO10InvalidOperationException` | `invalid_job` | `failed` |
| `StarIO10BadResponseException` | `bad_response` | `uncertain` |
| `StarIO10UnprintableException` with `PrinterHoldingPaper` (1001) | `wait_removal` | `uncertain` |
| `StarIO10UnprintableException` with `PrintingTimeout` (1002) | `timeout` | `uncertain` |
| `StarIO10UnprintableException` with `DeviceHasError` (1000) | from `getStatus()`: `paperEmpty` → `paper_out`, `coverOpen` / `printUnitOpen` → `cover_open`, `cutterError` → `cutter_error`, `paperJamError` → `mechanical_error`, `printHeadOverTemperature` → `overheated`, `unrecoverableError` / `voltageError` → `unrecoverable_error` | `uncertain` |
| `StarIO10UnknownException` | `unknown` | `uncertain` |

`paperNearEmpty` is the `paper_near_end` warning.

### iMin (`getPrinterStatus`)

| Value | Code |
| --- | --- |
| 0 | ready |
| -1 | `not_found` |
| 1 | `printer_offline` |
| 2 | `unsupported` |
| 3 | `cover_open` |
| 4 | `cutter_error` |
| 5 | `overheated` |
| 6 | `invalid_job` |
| 7 | `paper_out` |
| 8 | ready, with the `paper_near_end` warning |
| 99 | `unknown` |

### Generic ESC/POS (`DLE EOT`)

| Reply | Code |
| --- | --- |
| n=1, bit 3 | `printer_offline` |
| n=2, bit 2 | `cover_open` |
| n=2, bit 5 | `paper_out` |
| n=3, bit 3 | `cutter_error` |
| n=3, bit 2 | `mechanical_error` |
| n=3, bit 5 | `unrecoverable_error` |
| n=3, bit 6 | `auto_recover_error` |
| n=4, bits 5–6 (`0x60`) | `paper_out` |
| n=4, bits 2–3 (`0x0C`) | the `paper_near_end` warning |

A byte counts as a `DLE EOT` reply only when its fixed bits match: bits 1 and 4 set, bits 0 and 7 clear (`b & 0x93 == 0x12`) [A]. The ASCII digits `2` and `6` of a `GS ( H` answer match too, so the shell discards input waiting before the first `DLE EOT` and skips any `GS ( H` answer (`37 22` id `00`) among the replies.

What a raw socket or Bluetooth SPP failure means:

| Failure | Result |
| --- | --- |
| LAN address is not what Studio accepts: an IPv4 address (each part 0–255) or a host name of proper labels, with an optional port 1–65535 (`src/server/printing/rules.ts`, the same rules as `TcpTransport.parse`) | `failed` `invalid_address`, not retried; nothing is sent. `status()` reports it too, with the address and an example in `detail` |
| `connect()` fails | `failed` `printer_offline` (Bluetooth off: `bluetooth_off`; permission missing: `permission_denied`) |
| A write fails after any byte went out | `uncertain` `disconnected` |
| No `GS ( H` answer | `uncertain` `timeout` |
| Closing an SPP socket right after the write | Some Android stacks drop the end of the data [A]. Wait for the `GS ( H` answer, or drain, before closing. |

## SDK files and licences

| Driver | Package | Licence |
| --- | --- | --- |
| `sunmi` | `com.sunmi:printerx:1.0.20` on Maven Central | Apache-2.0, per its POM. |
| `star` | `com.starmicronics:stario10:1.12.1` on Maven Central (1.13 and later need compileSdk 37). StarXpand needs Android 8, so the driver is offered from Android 8 only. | The Star licence allows distributing it only inside our app in object code (II.2). It forbids redistributing it on its own and forbids decompiling it (I.2). |
| `imin` | `com.github.iminsoftware:IminPrinterLibrary` on JitPack | Licence not stated. |
| `escpos` | Our own code over sockets; no SDK | — |
| `epson` | ePOS SDK for Android (`ePOS2.jar`, `libepos2.so` per ABI) | Epson EULA. Download the official zip from Epson and keep its EULA with the files. A copy found inside an npm package has no EULA and must not be shipped. |
