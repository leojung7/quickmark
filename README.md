# QuickMark V1 cleanup (partial implementation)

Static local-first image annotation with video-frame capture and local AI metadata hints. No backend or model is included. No images or videos are uploaded for AI analysis. Importing an image from a user-provided URL necessarily downloads that image.

## AI Clues limitations
The current scanner only looks for unverified metadata text hints in the first 2 MB of the original imported blob. It does **not** implement structured IPTC parsing, C2PA signature verification, trusted certificate chains or the @contentauth/c2pa-web package. It cannot produce the result “Verified credential says AI was used.” Presence of a C2PA string is only an unverified clue. Absence of clues is not evidence of authenticity. On recovery, the original unedited file may be unavailable.

## Video
Choose a video locally, scrub or type m:ss.s, step 0.1 s, and import a frame after seeking completes. Confirm before replacing editor work. Video stays available for another capture until closed. Frame dimensions may be reduced to fit existing image limits. Video format support depends on the browser. No recording or video editing.

## Verification
Syntax/static checks only; no real-browser or physical-device testing performed. Review and test all editing, color picker redaction, import, autosave and export workflows before deployment. Do not merge to main until C2PA verification and browser regressions are addressed.

### Current evidence labels
- **Unverified AI clue**: IPTC DigitalSourceType or generator settings recorded in local metadata.
- **Editing recorded (unverified)**: software or editing-history metadata. This does not mean AI was used.
- **Possible C2PA credential**: container hint only; signature validity and issuer trust are **not** checked.
- **No clues found**: does not establish that the image is real or unedited.

The required `@contentauth/c2pa-web` self-hosted signature/trust verifier and bundled trust list are **not included**. No result is labeled verified. The app is explicitly titled **Metadata hints (unverified)** until trusted verification is implemented and tested.

CSP now includes `media-src blob:` for local video. The leftover `syncAiHighlight()` call was removed.

## Responsive desktop header correction
Desktop (560 px and wider) now gives icon-and-label buttons intrinsic width and spacing; narrow phones retain 44 px icon-only touch targets. This addresses the reported label overlap, but visual browser validation is still required.

## AI Clues verification (this replaces the earlier AI Clues notes)
C2PA signatures and trust are checked on the device with @contentauth/c2pa-web 0.17.3 (vendor/) against the C2PA trust lists from c2pa-org/conformance-public, fetched December 2026. Refresh those lists periodically. Certificate revocation is not checked online and remote manifests are not fetched. Metadata hints remain unverified.
