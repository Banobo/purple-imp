# Issues with `vaft`

## The script isn't running

If you're using uBlock Origin, double-check the steps in [README.md](README.md). To make sure the script actually loaded, open DevTools Console (`F12`), refresh a live Twitch channel, and look for:

```text
[vaft] Worker fetch hooked
```

No line means nothing got injected. Check **My filters**, check `userResourcesLocation`, and restart the browser.

On Chrome with a Manifest V3 userscript manager (like Tampermonkey), you need user script permissions turned on:
- Open `chrome://extensions`
- Click **Details** on your userscript manager
- Enable **Allow User Scripts**

## Loading wheel or black screen during ads

If the top-left banner says `Blocking ads (stripping)` or `Blocking midroll ads (stripping)`, none of the backup streams came back clean yet, so `vaft` is stripping the ad segments until one clears up or the break ends. Check the console for `[vaft] No clean backup (stripping): ...` to see what each backup type returned.

When you first open a channel, Twitch gives every brand-new session a 15-30s preroll, so brief stripping at the start of a stream is normal until a backup session finishes its preroll.

## Mobile (`m.twitch.tv`)

`m.twitch.tv` isn't supported. Check [@zGato/ScrewTwitchAds](https://github.com/zGato/ScrewTwitchAds) for mobile options.

## Freezing, buffering, or audio desync

Swapping playlists mid-stream can occasionally stall the Twitch player. Pausing and unpausing usually unsticks it right away.

`vaft` also has a few built-in recovery knobs inside `declareOptions` if you're tweaking your own copy:
- `PlayerBufferingFix`: set to `false` to turn off automatic pause/play recovery.
- `PlayerBufferingDelay`, `PlayerBufferingSameStateCount`, `PlayerBufferingMinStallMs`: control how long a stall lasts before recovery kicks in.
- `PlayerBufferingMinRepeatDelay`: minimum gap between automatic pause/play attempts.
- `ReloadPlayerAfterAd` / `ReloadCooldownMs`: controls full player reloads after an ad break.
- `PreferLowQualityBackup`: set to `false` if dropping to 360p (`autoplay`) causes stalls when switching back to Source.
- `PostBreakWedgeCheckEnabled`: catches "audio playing, video frozen" after a break and triggers a pause/play.
