# QuickMark

QuickMark is a local-first, mobile-friendly image annotation tool for iOS, Android, and desktop. It supports image import, drawing and text annotations, redaction, crop/rotate/resize, color sampling, local autosave, PNG export, and local video-frame capture.

## Current status

- The production editor is published through GitHub Pages.
- **Quick Check** inspects Content Credentials (C2PA) and limited metadata clues. It reports provenance claims and validation status; it does not analyze image pixels or determine whether a picture depicts a real event.
- **Visual AI Detection** is an optional visual AI detector integrated directly below Quick Check. The model is downloaded only after the user chooses **Download model**. Analysis runs locally in the browser; imported image bytes are not sent to the model host or inference service.
- Visual AI Detection gives an estimate, not proof. Its accuracy has not been independently validated. The engine is hosted in vendor/ort; the model is stored in models/ (Sieve, MIT) and loaded on request and checked by SHA-256.
- The standalone prototype page has been retired. The production editor is the only user-facing detector experience.

## Privacy and data handling

Editing, autosave, C2PA inspection, metadata inspection, and Visual AI Detection inference run in the browser. QuickMark does not upload imported image or video content for these checks. Opening an image from a URL necessarily downloads that image from the website the user supplied. Visual AI Detection downloads a pinned model from Hugging Face and ONNX Runtime Web from jsDelivr only after the user explicitly requests the model. The model is SHA-256 verified before use and may be cached by the browser. Model caching is subject to browser storage policies.

## Quick Check: Content Credentials and metadata

Content Credentials are signed records about a file's creation or editing history. A **Verified** result means the signature validated and the signer is on QuickMark's bundled C2PA trust list. It reports what the signer declared; it is not independent proof that the depicted scene is true.

Invalid, untrusted, and metadata-only findings are shown as unverified. Revocation and remote-manifest checks are disabled. The metadata marker scan is limited to the first 8 MB to reduce memory use; not finding a marker in that region does not prove the file has no credentials. Trust lists should be refreshed periodically.

## Visual AI Detection: visual AI detector

Visual AI Detection uses the pinned Sieve w5810 ONNX model and ONNX Runtime Web. It attempts WebGPU first and falls back to WebAssembly (CPU). The model file is approximately 43.7 MB. Users download it once on demand; subsequent use may be served from browser cache.

The displayed value is a sigmoid-transformed model output. It has not been calibrated on an independent QuickMark evaluation set, and a value near the midpoint is inconclusive. Publisher-reported benchmark results are not QuickMark results. Do not use Visual AI Detection to decide whether an individual image is genuine, whether a person did something, or whether an event occurred.

See [AI detector evaluation](docs/AI_DETECTOR_EVALUATION.md) for the candidate model, evaluation requirements, and release gates.

## Video

Choose a video locally, scrub or enter a timestamp, and import a frame after seeking completes. The original video stays available for another capture until closed. The selected frame is edited as an image; QuickMark does not record or edit the video and does not authenticate the entire video. Format support depends on the browser.

## Testing and release readiness

Run the repository checks with:

```sh
python tests/test_static.py
node --check app.js
node --check clues.js
node --check detector.js
```

These are static and syntax checks, not browser tests. Before treating QuickMark as fully validated, test annotation, redaction and export, color-picker exclusion of redacted pixels, import and replacement confirmation, autosave and recovery, clipboard and sharing, keyboard behavior, C2PA verification, and Visual AI Detection model setup/inference in current desktop browsers, iOS Safari, and Android Chrome.

Visual AI Detection must still pass its documented model-license, checksum, preprocessing parity, privacy, memory, cancellation, latency, false-positive, and independent holdout evaluation gates before its output can be treated as a reliable authenticity signal.
