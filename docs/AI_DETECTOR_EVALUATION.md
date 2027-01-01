# Current model: Sieve w5810 (MIT)

Replaces Detectra v1, which missed a Gemini image. Figures published by the Sieve author are not independently validated. The notes below describe the earlier candidate.

# QuickMark local AI detector evaluation

Status: **enabled in QuickMark for personal use; accuracy not independently validated**

This document records the first browser-runnable model candidate and the checks QuickMark must pass before offering an AI-content assessment to users. It does not change the current AI Check UI or enable model downloads.

## Candidate: Detectra v3 (ViT-S/16, 384 px, fp16 ONNX)

- Model repository: https://huggingface.co/TensorFold/detectra-v1
- Source implementation and evaluation harness: https://github.com/ashhart/Detectra
- Model format: ONNX, intended for ONNX Runtime Web (WebGPU with WASM fallback).
- Model file: `model.onnx`, reported size 43.7 MB.
- Model SHA-256 published by the model author: `1414b9aafaa01a644ed706224973f09b53a1388282104409862df9893b1b962b`.
- Model card license: MIT. The source project and stated base model are also MIT-licensed.
- Preprocessing described by the model card: resize shortest edge to 440 px, center-crop to 384 px, convert to [0,1], then ImageNet-normalize.
- Input tensor: float32, shape 1×3×384×384. Output: one logit.

The published ONNX checksum must be verified against the exact pinned file before any use. Do not load a mutable `main` URL in production; pin a commit/revision and checksum.

## What the publisher reports (not independently verified by QuickMark)

The model card reports 97.0% balanced accuracy on its WildRF test set, 96.9% on a resized/JPEG-mangled version, and 99.4% balanced accuracy on a modern-generator evaluation set. It reports difficult-real true-negative rates including 99.7% for paintings (n=1,200), 100% for hand-drawn anime (n=250), 97.6% for memes (n=250), and 100% for webpage screenshots (n=60).

These are publisher-reported results measured through the publisher's own browser extension pipeline. They are useful for selecting a candidate, not proof that QuickMark will achieve the same performance. The 60-image screenshot sample is especially too small to justify a strong universal claim.

## Prototype implementation caveat

The browser prototype now follows the reference operation order: resize the shortest edge to 440 px, then take a centered 384 px crop, then normalize to ImageNet mean/std. It uses the browser's Canvas 2D resampling implementation rather than the original extension's OffscreenCanvas/PIL training path, so pixel interpolation and color handling may still differ by browser. Before collecting accuracy results or comparing scores across browsers, validate preprocessing with fixed test images and tensor/output comparisons against the reference implementation.

## Why this is only a candidate

Independent research has found substantial performance drops when detectors are tested on real-world data, unseen generator families, image degradation, and changed preprocessing. A detector can also learn shortcuts associated with resizing, compression, image dimensions, or dataset construction. High benchmark accuracy must not be presented as a guarantee about an individual image.

The Community Forensics research supports using broad generator diversity during training, but also describes unseen-generator generalization as a central difficulty. No image detector can establish that a depicted event happened, that a photograph is truthful, or who created an image.

## QuickMark integration requirements

1. **Keep provenance separate.** C2PA verification and editable metadata remain a separate result from visual-model inference. Never combine them into one score.
2. **Analyze the original import.** Pass the original imported bytes to the detector, not the editor's normalized PNG, resized canvas, or exported annotation.
3. **Local-only inference.** Download a pinned public model once, verify SHA-256 before use, cache it locally, and perform inference on-device. Do not upload image bytes, thumbnails, crops, telemetry, or filenames.
4. **No user setup.** No API key, endpoint, account, GPU setting, command line, or model selection. Choose WebGPU when supported and fall back to WASM; if neither works, explain that visual analysis is unavailable.
5. **Honest first-run UX.** Clearly state the model download size before the one-time download. Show download progress, allow cancellation, avoid downloading on page load, and never trigger a paid service.
6. **Resource limits.** Limit input bytes and decoded dimensions, serialize inference, release bitmaps/tensors, handle cancellation and stale sessions, and avoid blocking annotation or autosave.
7. **No probability claims until calibrated.** The model's raw logit is not a probability. Any displayed confidence must be calibrated on a QuickMark evaluation set and described as an estimate, not certainty. Prefer cautious result labels such as “AI signals detected”, “inconclusive”, and “no strong AI signals detected”.
8. **Do not claim “real”.** A low AI score does not prove that an image is human-made, authentic, unedited, or truthful.

## Required QuickMark evaluation before release

Create a labeled, documented test set that is independent of the model publisher's training and calibration material. Record source, license, generator family (where known), capture date, transformations, and label confidence. Deduplicate using file hashes and perceptual similarity before splitting.

Evaluate the exact QuickMark browser pipeline, not only Python inference:

- Real camera photographs from multiple phones and cameras.
- Real screenshots, scans, paintings, drawings, memes, CGI, game captures, and heavily edited photographs.
- AI images from multiple current generator families, with at least some generator families excluded from calibration.
- Re-encoded JPEG/WebP, messaging-app copies, resizing, screenshots, crops, rotations, and moderate image edits.
- Both desktop and mobile browsers, including iOS Safari and Android Chrome.
- WebGPU and WASM fallback, model download interruption/retry, checksum mismatch, cache eviction, low-memory devices, and repeated image replacement.

Report confusion matrices, sensitivity, specificity, balanced accuracy, false-positive rate, per-category results, calibration error, and confidence intervals. Select thresholds to control false positives on real images; do not optimize only overall accuracy. Keep an untouched final holdout set.

## Initial go/no-go gates

Do not expose the detector as a general user feature until all are true:

- Exact model checksum and license are verified and recorded.
- The model runs in QuickMark's own browser pipeline on desktop, iOS Safari, and Android Chrome, with a documented fallback or clear unsupported state.
- The independent holdout results meet pre-registered false-positive and recall requirements across the real-image categories.
- Download, memory, latency, privacy, and cancellation tests pass.
- The UI explains uncertainty and never labels an image “real” based only on a detector result.

## Video scope

Do not infer video authenticity from a few sampled frames. If visual detection is later added to QuickMark's existing local frame picker, report each sampled frame separately with its timestamp and clearly state that the rest of the video was not analyzed. A whole-video detector would require a separate model and evaluation plan.
