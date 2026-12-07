# Native voice DSP

Noise reduction for the mobile apps' native voice, built from the same sources as the desktop/web
app's (`@sapphi-red/web-noise-suppressor` 0.4.0), so every platform sounds the same. C only, no
platform code: the Android app builds it through `client/android/app/src/main/cpp`; iOS or another
framework can build the same files.

| Engine | Mode | Source | Licence |
|---|---|---|---|
| RNNoise | Standard | `rnnoise/` — shiguredo/rnnoise tag `2022.1.0`, the version `@shiguredo/rnnoise-wasm` 2022.2.0 builds | BSD-3 (`rnnoise/COPYING`) |
| GTCRN | Strong | `gtcrn/` — sapphi-red/gtcrn-wasm tag `v0.0.3` pipeline output | MIT (`gtcrn/LICENSE-*`), pffft BSD-like (`gtcrn/pffft/LICENSE.txt`) |

## Regenerating GTCRN

`gtcrn/generated/` is produced, not written: the official streaming model `gtcrn_simple.onnx`, its GRUs
rewritten by `rewrite_gru.py`, compiled to C by onnx2c, weights baked in. To regenerate (needs `uv`,
`cmake`, `protoc`, a C compiler):

```sh
git clone --branch v0.0.3 --depth 1 --recurse-submodules --shallow-submodules https://github.com/sapphi-red/gtcrn-wasm
cd gtcrn-wasm/build
sed -n '1,/# 4. emcc/p' build-wasm.sh | sed '$d' > build-c-only.sh && bash build-c-only.sh
```

The script ends by checking the generated C against onnxruntime running the original model
(2026-12-07: 20 chained frames, worst abs diff 2.7e-7). Then copy `out/gtcrn_part{0,1,2}.c`,
`out/gtcrn_glue.c` and `out/gtcrn_gru_weights.c` to `gtcrn/generated/`, and `gtcrn_dsp.c`,
`gtcrn_gru.c` to `gtcrn/`. Each part is compiled with `-Dentry=entry_p<n>`.

`gtcrn/compat/emscripten.h` makes `EMSCRIPTEN_KEEPALIVE` a no-op, so `gtcrn_dsp.c` is used unchanged.
