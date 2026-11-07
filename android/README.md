# Servana Counter for Android

A thin shell around the Counter web app (ADR-022): a full-screen WebView on `<server>/counter` that injects `window.ServanaCounterNative`, the contract in `src/lib/printing/bridge.ts`. The web app does all the work; the shell only talks to printers and keeps the device token in the Android Keystore.

## Build

Needs JDK 17 or later (Android Studio's bundled JBR works) and the Android SDK with platform 36.

```bash
cd android
./gradlew assembleDebug                                        # loads https://servana.jamalullail.id/counter (production)
./gradlew assembleDebug -Pservana.serverUrl=http://localhost:3000  # a local server, with `adb reverse tcp:3000 tcp:3000` (and tcp:3901 for the live socket)
./gradlew assembleRelease
./gradlew testDebugUnitTest
./gradlew assembleRelease -Pservana.sentryDsn=<dsn>            # native error reporting on
```

Prefer `localhost` with `adb reverse` for a local server: the page is then a secure context, like the HTTPS server in production. Over plain HTTP to any other host (`10.0.2.2`, a LAN address) browser features such as `crypto.randomUUID` are missing; Counter works around the ones it uses, but a secure context is what it is tested in.

To publish on Google Play, build the bundle signed with the upload key (Play App Signing keeps the app signing key). Keep the keystore and its passwords outside the repo:

```
./gradlew bundleRelease -Pservana.uploadStoreFile=/path/upload.jks -Pservana.uploadStorePassword=... -Pservana.uploadKeyAlias=... -Pservana.uploadKeyPassword=...
```

Without these properties the release build is unsigned. Raise `versionCode` in `app/build.gradle.kts` for every upload.

The build stops with instructions when the Epson SDK is missing. To build without Epson support, add `-Pservana.withoutEpson=true`; the app then does not offer the `epson` driver.

## Epson ePOS SDK

The Epson SDK is proprietary and is **not** in this repository. Its licence lets us ship it inside our app, but not publish it on its own (EULA sections 1 and 2.2), so every developer installs it locally:

1. Download **Epson ePOS SDK for Android** from Epson's developer download site (search "ePOS SDK for Android" on download.epson-biz.com) and accept the licence. The shell was built and tested with **Ver.2.37.1** (`ePOS_SDK_Android_v2.37.1.zip`, SHA-256 `8f7dc9879d95f348d7e8c8cdc7f680d1eb01b579c0f09d954986623a2683187f`).
2. Run `scripts/install-epson-sdk.sh ~/Downloads/ePOS_SDK_Android_v2.37.1.zip`.

The script copies `ePOS2.jar` and `EULA.en.txt` to `app/libs/` and `libepos2.so` for each ABI to `app/src/main/jniLibs/`. Both paths are gitignored. A copy of the SDK found inside an npm package or elsewhere has no licence attached and must not be used (docs/COUNTER_PRINTING.md).

A release build must ship Epson's EULA with the app (EULA 2.2): keep `EULA.en.txt` next to the jar and include it in the app's licence screen before the first store release.

## Adding a printer

Every printer is driven the same way (docs/COUNTER_PRINTING.md, "One driver interface"): `connect` opens it, `status()` reads it, `send(job)` prints one job (all copies, plus the drawer kick when asked) and waits for the SDK's confirmation, and `close()` releases it. A driver implements only those steps, in `printing/PrinterDriver.kt`. `printing/PrintRunner.kt` runs them in that order for every printer and turns the result into `printed`, `failed` or `uncertain`, so no driver repeats the rules. A new brand needs a `PrinterDriver`, its SDK errors mapped onto `ErrorCodes`, and an entry in `PrinterDrivers.create` and in `bridge.ts`.

## Drivers

| Driver | Library | Notes |
| --- | --- | --- |
| `escpos` | our code (`printing/escpos`) | LAN (TCP 9100), Bluetooth SPP, USB bulk. Waits for the `GS ( H` answer. A printer that gives none within 3 s returns `Written`, which prints as `printed` when the store accepts unconfirmed jobs (`acceptUnconfirmed`, ADR-027) and as `uncertain` (`unconfirmed`) otherwise. |
| `epson` | Epson ePOS SDK (local, see above) | Sends the web app's ESC/POS through `addCommand`; confirmed by `onPtrReceive`. |
| `sunmi` | `com.sunmi:printerx` (Apache-2.0) | Transaction mode, confirmed by `printTrans`. Only on Sunmi devices. |
| `star` | `com.starmicronics:stario10` 1.12.1 | Builds StarXpand commands from the layout blocks. Only on Android 8+. 1.13 and later need compileSdk 37. |
| `imin` | `com.github.iminsoftware:IminPrinterLibrary` (JitPack) | Transaction buffer, confirmed by `onPrintResult`. Only on iMin devices. **The library states no licence; confirm with iMin before shipping.** |

Items marked [A] in the code still need a check on a real printer.

## Bridge

`bridge/Shim.kt` defines `window.ServanaCounterNative` at document start, only on the Counter server's origin. Calls travel over `WebViewCompat.addWebMessageListener` (limited to that origin); WebView versions before 83 fall back to a `JavascriptInterface`. That interface reaches every frame, iframes of other origins included, and the WebView's URL only names the main frame, so an origin check cannot tell who called. Instead each Counter page load gets a random token (`LegacyCallGate`), evaluated into the main frame's shim only (at page start, and again with the same token when the page finishes, in case the first landed in the outgoing document); the shim sends it with every call, and a call without the current token gets no answer, whatever the method (secure storage, printing, drawer). `bridge/NativeBridge.kt` answers each call with JSON in the shape of `bridge.ts` and never rejects; one job at a time per printer.

`secureGet` / `secureSet` store values encrypted with an AES-GCM key held in the Android Keystore (`storage/SecureStore.kt`). The web app keeps the device token under `servana.counter.device`.

## Error reporting

`telemetry/Telemetry.kt` sends native crashes (Java and NDK, including the printer SDKs' native libraries), ANRs and unexpected driver or bridge exceptions to Sentry. It is off unless the build has `-Pservana.sentryDsn`. Events carry `service=counter`, the build type as environment, and `device_id` once the web app calls `ServanaCounterNative.setDeviceId(id)` after pairing. There is no default PII, screenshot, view hierarchy or session replay (the replay module is not a dependency), and no print payload, receipt text or bridge argument is ever attached: they contain customer names.
