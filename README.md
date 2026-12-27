# QuickMark V1 cleanup (partial implementation)

Static local-first image annotation with video-frame capture and local AI metadata hints. No backend or model is included. No images or videos are uploaded for AI analysis. Importing an image from a user-provided URL necessarily downloads that image.

## AI Clues limitations
The current scanner only looks for unverified metadata text hints in the first 2 MB of the original imported blob. It does **not** implement structured IPTC parsing, C2PA signature verification, trusted certificate chains or the @contentauth/c2pa-web package. It cannot produce the result “Verified credential says AI was used.” Presence of a C2PA string is only an unverified clue. Absence of clues is not evidence of authenticity. On recovery, the original unedited file may be unavailable.

## Video
Choose a video locally, scrub or type m:ss.s, step 0.1 s, and import a frame after seeking completes. Confirm before replacing editor work. Video stays available for another capture until closed. Frame dimensions may be reduced to fit existing image limits. Video format support depends on the browser. No recording or video editing.

## Verification
Syntax/static checks only; no real-browser or physical-device testing performed. Review and test all editing, color picker redaction, import, autosave and export workflows before deployment. Do not merge to main until C2PA verification and browser regressions are addressed.
