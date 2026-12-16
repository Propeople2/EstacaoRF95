---
license: apache-2.0
tags:
  - audio-classification
  - audio-tagging
  - yamnet
  - onnx
---

# yamnet-onnx

Verbatim mirror of [zeropointnine/yamnet-onnx](https://huggingface.co/zeropointnine/yamnet-onnx),
a tf2onnx conversion of Google's official
[YAMNet](https://www.kaggle.com/models/google/yamnet/tensorFlow2/yamnet/1) (AudioSet, 521 classes).

Re-hosted so it resolves through the uri/rei HF-cache / `HF_HUB_OFFLINE=1` path
(`mic_capture` [music_gate.model]).

- `yamnet.onnx` — MobileNetV1 backbone, ~3.7 M params, 16 kHz native.
  - input  `waveform`  f32 `[-1]`      — raw mono waveform, dynamic length (mel frontend internal)
  - output `output_0`  f32 `[-1, 521]` — per-frame AudioSet class scores (Speech=0, Singing=27, Music=132)
  - output `output_1`  f32 `[-1, 1024]` — embeddings (unused)
  - output `output_2`  f32 `[-1, 64]`  — log-mel spectrogram (unused)

License: Apache-2.0 (upstream Google YAMNet).
