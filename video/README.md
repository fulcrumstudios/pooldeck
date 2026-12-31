# PoolDeck launch edits

From this directory, run `npm ci` and `npm run render`. The default export creates two H.264 MP4s in `out/`, with AAC sound, visible captions and matching English SRT files.

| File | Length | Frame |
| --- | --- | --- |
| pooldeck-social-30s.mp4 | 30 seconds | 1080 × 1920 |
| pooldeck-explainer-1080p.mp4 | 60 seconds | 1920 × 1080 |

Use `npm run render:social` for just the vertical edit. Run `node scripts/launch.mjs --cover` to refresh the link preview in the parent app. For a widescreen or vertical cover, use `node scripts/launch.mjs --thumbnail` or `node scripts/launch.mjs --thumbnail --social`. The render uses the system Avenir Next or Arial font when installed. The original Remotion walkthrough is available through `npm run render:legacy` with its original media.

## Editing the timeline

The release renderer in [launch.mjs](scripts/launch.mjs) shares the opening question, trailer search, example and closing invitation across both cuts. The widescreen version inserts 30 seconds at the 13.35 second pause. The captions use that same offset.

[Launch assets](public/launch) include the generated Sound narration and original instrumental, the sample dashboard capture, and a silent, cropped and softened excerpt from the project's v5 Flow sequence. The close-ups use the Ultra 20× example profile. The Flow shot illustrates an example output. It does not show a live generation.

The input captions are in seconds. If you change the script or voice takes, adjust both timing lists and check the two renders. The dashboard crops assume a 1440 × 940 desktop capture.
