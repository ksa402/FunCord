# Third-party parts

| Part | Used for | License |
| --- | --- | --- |
| [str0m](https://github.com/algesten/str0m) (changed copy in `native/vendor/str0m`; every change is marked `FunCord:`) | WebRTC | MIT, see `native/vendor/str0m/LICENSE-MIT.txt` |
| [Rubik](https://github.com/googlefonts/rubik) | The typeface | SIL OFL 1.1, see `native/ui/rubik-license.txt` |
| [GTCRN](https://github.com/Xiaobin-Rong/gtcrn), built as WebAssembly by [web-noise-suppressor](https://github.com/sapphi-red/web-noise-suppressor), with pffft | Noise isolation (`native/ui/gtcrn.wasm`) | MIT; pffft has a license like BSD. See `native/ui/gtcrn-license.txt` |
| [Tauri](https://tauri.app) and its updater | Window, installer, updates | MIT or Apache-2.0 |
| [WebRTC](https://webrtc.org) for Android, built by [webrtc-sdk](https://github.com/webrtc-sdk/android) | The phone's screen in the Android app | BSD-3-Clause |
| [AndroidX](https://developer.android.com/jetpack/androidx) and Kotlin | The Android app | Apache-2.0 |
| [Opus](https://opus-codec.org) through `unsafe-libopus` | Sound | BSD-3-Clause |

The other Rust packages are listed with their versions in `native/Cargo.lock`. H.264 is encoded and decoded by Windows and the graphics card, by the browser, or by the phone; no codec for it is shipped here.
