# QuickMark V1 cleanup (partial implementation)

Static local-first image annotation with video-frame capture and AI Check (Content Credentials and metadata). No backend or model is included. No images or videos are uploaded for AI analysis. Importing an image from a user-provided URL necessarily downloads that image.

## Video
Choose a video locally, scrub or type m:ss.s, step 0.1 s, and import a frame after seeking completes. Confirm before replacing editor work. Video stays available for another capture until closed. Frame dimensions may be reduced to fit existing image limits. Video format support depends on the browser. No recording or video editing.

## Verification
Syntax/static checks only; no real-browser or physical-device testing performed. Review and test all editing, color picker redaction, import, autosave and export workflows before deployment. Do not merge to main until C2PA verification and browser regressions are addressed.

## Responsive desktop header correction
Desktop (560 px and wider) now gives icon-and-label buttons intrinsic width and spacing; narrow phones retain 44 px icon-only touch targets. This addresses the reported label overlap, but visual browser validation is still required.


## AI Check
Reads Content Credentials (C2PA) and metadata in the original imported file. It does not analyze the picture and cannot determine that an image is real, authentic or human-made.

Content Credentials are signed records of how a file was made or edited. "Verified" means the signature validated and the signer is on the bundled C2PA trust list; it reports what the signer declared, not independent proof. Untrusted, invalid and metadata-only findings are unverified.

Privacy: checking happens on the device; images are not uploaded. Importing by link downloads from that website. The metadata hint scan is bounded to the first 8 MB to limit memory use; a marker not found in that region is not proof that the file has no credentials.

Limits: copies, screenshots and restored sessions usually lose or lack the original data. Revocation and remote manifests are not checked. Verification needs HTTPS. Browser support on iOS and Android needs physical-device testing. Verifier: @contentauth/c2pa-web 0.17.3 in vendor/; refresh the trust lists periodically.

## Experimental local AI detector prototype

An isolated proof-of-concept page is available at `prototype/index.html`. It downloads the pinned Detectra v3 model only after the user chooses an image and starts analysis, verifies the published SHA-256, then runs inference in the browser. It does not upload the selected image. The model download is approximately 43.7 MB and may be cached by the browser. This page is experimental and is not linked from the production editor; its raw score is not a calibrated probability and must not be treated as an authenticity verdict.

## Future local AI detector evaluation

A browser-based visual AI detector is being evaluated separately from Content Credentials. No visual classifier or model download is currently included. The candidate, license, reported results, privacy requirements and release gates are documented in [AI detector evaluation](docs/AI_DETECTOR_EVALUATION.md). These are evaluation plans, not a claim that QuickMark can currently classify image pixels.

## Testing
`python3 tests/test_static.py` runs static checks only, including checks that C2PA metadata inspection uses a bounded read and does not copy the entire original file into memory. Mobile layout, clipboard, sharing, C2PA verification and keyboard behaviour still need real-browser and physical-device testing. This project does not include an AI-image classifier; Content Credentials and metadata are provenance clues, not image-content detection.
