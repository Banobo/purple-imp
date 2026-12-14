# Purple Imp

Blocks Twitch ads with uBlock Origin or a userscript. This is a maintained fork of [pixeltris/TwitchAdSolutions](https://github.com/pixeltris/TwitchAdSolutions) (`vaft`) with signed-out backup tokens, parallel backup probing, cached backup sessions, and early ad-break release.

I maintain this mainly for my own Firefox setup, so it stays lightweight and skips most of the bloat.

## Browser Support

| Browser | [uBlock Origin](#setup-ublock-origin) (`vaft-ublock-origin.js`) | [Userscript](#setup-userscript) (`vaft.user.js`) |
| --- | --- | --- |
| **Firefox** | Supported | Supported |
| **Brave** | Supported (MV2 uBO) | Supported |
| **Chrome** | Not supported (MV3 uBO Lite lacks `userResourcesLocation`) | Supported *(enable **Allow User Scripts**)* |
| **Edge / Vivaldi / Opera** | Use the userscript | Supported |
| **Safari** | Not supported | Untested / unreliable |

Pick **one** method below and disable any other Twitch-specific ad blockers first. Stacking them usually breaks the player.

## Setup: uBlock Origin

1. Open the **uBlock Origin Dashboard** (click the uBlock Origin icon, then the gears icon).
2. Go to **My filters**, paste this line, and click **Apply changes**:
   ```text
   twitch.tv##+js(twitch-videoad)
   ```

   ![Add twitch.tv##+js(twitch-videoad) to My filters](docs/ublock-my-filters.png)

3. Go to **Settings**, scroll to the bottom, check **I am an advanced user**, and click the **gears icon** next to it to open **Advanced settings**:

   ![Enable "I am an advanced user" and click the advanced settings gears icon](docs/ublock-advanced-settings.png)

4. Find `userResourcesLocation` at the bottom, replace `unset` with the URL below (if there is already a URL there, add a space and put this after it), then click **Apply changes**:
   ```text
   https://raw.githubusercontent.com/Banobo/purple-imp/master/vaft/vaft-ublock-origin.js
   ```

   ![Set userResourcesLocation to the Purple Imp vaft-ublock-origin.js URL](docs/ublock-user-resources-location.png)

5. Restart your browser (or toggle uBlock Origin off and back on) so it actually loads the script.

To remove it later, delete the line in **My filters** and set `userResourcesLocation` back to `unset`.

> [!NOTE]
> - If you don't want automatic updates from `master`, pin a specific commit permalink instead.
> - uBlock Origin occasionally stops applying custom scriptlets for no clear reason ([#200](https://github.com/pixeltris/TwitchAdSolutions/issues/200)). If that happens, switch to the **Userscript** setup below.

## Setup: Userscript

Install a userscript manager, then open [vaft.user.js](https://github.com/Banobo/purple-imp/raw/master/vaft/vaft.user.js). Your manager should prompt you to install it (it shows up as **Purple Imp (vaft)**).

Supported managers:
- [Violentmonkey](https://violentmonkey.github.io/)
- [Tampermonkey](https://www.tampermonkey.net/) *(on Chrome, turn on **Allow User Scripts** in extension details)*

*Greasemonkey is not supported.*

## Check That It Worked

Open your browser's developer console (`F12`) on a live Twitch stream and look for:

```text
[vaft] Worker fetch hooked
```

If that line isn't there, the script isn't running. When an ad break hits, you'll see a `Blocking ads (...)` banner in the top-left of the player. Sometimes it drops to 360p briefly or reloads the player once the break ends.

## Troubleshooting

- Freezing, buffering, or ads getting through? Check [issues.md](issues.md) or open an issue with your console log.
- Looking for other Twitch ad-blocking options (proxies, extensions, etc.)? Check [@zGato/ScrewTwitchAds](https://github.com/zGato/ScrewTwitchAds).
