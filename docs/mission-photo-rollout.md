# Mission video and field photo release

No database migration, environment-variable change, or infrastructure change is required.

## Public video

Home places the shared documentary section between the existing hero and Community Impact. Get involved places it between the story and action cards. The facade loads no third-party assets before interaction; clicking creates the privacy-enhanced YouTube iframe. A direct YouTube link remains available. Only the iframe sends an origin referrer; the staff site's existing referrer policy and origin protections remain intact. Public frame CSP allows only `https://www.youtube-nocookie.com`.

The disclosure describes illustrative/AI footage conditionally because the video's provenance has not been confirmed by its owner. Confirm that wording with the content owner.

## Field compatibility and storage

New captures are JPEGs capped at 200 KiB, targeting 100–200 KiB by reducing quality and then dimensions. Simple images can be smaller. Existing queued images, sizes and upload offsets are never recompressed. New thumbnails persist as data URLs; legacy thumbnail Blobs are still supported, with a preview regenerated from the local original if needed.

Uploads use 256 KiB chunks instead of 64 KiB. Old clients remain compatible. New compressed photos fit one request and, with S3 storage, one final-object write rather than temporary chunk writes/downloads/assembly/deletion. Conditional temporary-object writes protect concurrent offset collisions. Reports and photos have separate synchronization runs; a slow photo cannot hold up a later report. Upload status reports confirmed bytes, stays below 100% until storage is confirmed, and identifies slow uploads separately from connection failures.

A failed response leaves the local original intact. Retry asks the server for its authoritative offset. If storage succeeded but the database update failed, both status and duplicate-upload requests repair that update before confirming completion. Only confirmed completion releases the original; the thumbnail remains. Consent and authorization checks are unchanged.

The service worker cache moves to v14. Existing IndexedDB version 2 and records remain intact. Reopen the installed field app online to obtain the update; do not clear site storage or uninstall while records/photos are queued. Rolling back application code remains compatible with queued JPEG bytes and offsets, though old clients will use smaller chunks again.

## Verification

Run `npm ci`, `npx playwright install chromium webkit`, then `npm test`. Browser regressions cover desktop/mobile placement, click/keyboard activation, CSP, no early YouTube requests, compression size, persistent thumbnails, lost acknowledgements, byte offsets, accurate percentages and independent report synchronization. Storage tests cover duplicate and concurrent chunks and recovery after failed database confirmation. Existing authentication, offline, consent, donation and public inquiry regressions remain included.

After the existing main-branch deployment workflow completes, verify both `/health` endpoints and hostname boundaries. On both public pages, click the player and confirm advancing playback time, then inspect at phone and desktop widths. On staff, verify `/app/photo.js` is available and `/app/sw.js` uses v14.

Physical follow-up: reopen the installed app on an iPhone and Android device, capture a high-detail photo with the required consent, save offline, reconnect, and submit another report while the photo uploads. Verify the thumbnail survives reopening, pending originals remain after an interrupted upload, and the final staff photo appears after confirmation. Automated WebKit covers browser behavior but does not replace physical camera/cellular testing.
