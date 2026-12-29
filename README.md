# QuickMark

QuickMark is a local-first, mobile-friendly image annotation tool for iOS, Android, and desktop. It supports image import, drawing and text annotations, redaction, crop/rotate/resize, color sampling, local autosave, and PNG export. It also provides local video-frame capture.

## Current status

- The production editor is published through GitHub Pages.
- The production editor includes a separate **AI Check** for Content Credentials (C2PA) and limited metadata clues. It does not analyze image pixels and cannot determine whether a picture is truthful, authentic, or human-made.
- An isolated visual AI detector prototype is available at `prototype/index.html`. It downloads a pinned model only after the user selects an image and starts analysis. The model is not bundled with the site and the selected image is processed locally.
- The prototype score is uncalibrated and experimental. It is not a production feature or an authenticity verdict.
- GitHub Actions static and syntax checks pass. Real-browser and physical-device testing is still outstanding.

## Privacy and data handling

Editing, autosave, C2PA inspection, and prototype inference run in the browser. QuickMark does not upload imported image or video content for these checks. Opening an image from a URL necessarily downloads that image from the website the user supplied. The visual detector prototype downloads its model from Hugging Face and its ONNX Runtime Web code from jsDelivr after the user explicitly starts analysis.

## Content Credentials and metadata

Content Credentials are signed records about a file's creation or editing history. A **Verified** result means the signature validated and the signer is on QuickMark's bundled C2PA trust list. It reports what the signer declared; it is not independent proof that the depicted scene is true.

Invalid, untrusted, and metadata-only findings are shown as unverified. Revocation and remote-manifest checks are disabled. The metadata marker scan is limited to the first 8 MB to reduce memory use; not finding a marker in that region does not prove the file has no credentials. Trust lists should be refreshed periodically.

## Video

Choose a video locally, scrub or enter a timestamp, and import a frame after seeking completes. The original video stays available for another capture until closed. The selected frame is edited as an image; QuickMark does not record or edit the video and does not authenticate the entire video. Format support depends on the browser.

## Experimental visual detector

The prototype uses a pinned Detectra v3 ONNX model, verifies its published SHA-256 before use, and runs inference on-device with WebGPU or a WASM fallback. The first model download is approximately 43.7 MB and may be cached by the browser. An internet connection is required for the model and ONNX Runtime Web files.

The score is a raw model output transformed with a sigmoid; it has not been calibrated on an independent QuickMark evaluation set. Publisher-reported benchmark results are not QuickMark results. Do not use this prototype to decide whether an individual image is genuine or whether an event occurred.

See [AI detector evaluation](docs/AI_DETECTOR_EVALUATION.md) for the candidate, evaluation requirements, and release gates.

## Testing and release readiness

Run the repository checks with:

```sh
python tests/test_static.py
node --check app.js
node --check clues.js
node --check prototype/prototype.js
```

These are static and syntax checks, not browser tests. Before treating QuickMark as production-ready, test annotation, redaction and export, color-picker exclusion of redacted pixels, import and replacement confirmation, autosave and recovery, clipboard and sharing, keyboard behavior, and C2PA verification in current desktop browsers, iOS Safari, and Android Chrome.

The visual detector must separately pass its documented model-license, checksum, preprocessing, privacy, memory, cancellation, latency, false-positive, and independent holdout evaluation gates before it is integrated into the production editor.
