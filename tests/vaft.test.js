#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

setTimeout(() => { console.error('TEST FAILED: timed out'); process.exit(1); }, 20000);

const vaftDir = path.join(__dirname, '..', 'vaft');
const uboPath = path.join(vaftDir, 'vaft-ublock-origin.js');
const userPath = path.join(vaftDir, 'vaft.user.js');

const uboSrc = fs.readFileSync(uboPath, 'utf8');
const userSrc = fs.readFileSync(userPath, 'utf8');

// 1. Verify uBO resource format (zero blank lines) & JS syntax of both files
assert(uboSrc.startsWith('twitch-videoad.js text/javascript\n'), 'Missing uBO resource header');
const uboTrimmed = uboSrc.replace(/\r?\n$/, '');
assert(!/\r?\n[ \t]*\r?\n/.test(uboTrimmed), 'Blank line found in vaft-ublock-origin.js (would truncate uBO resource)');
const uboBlocks = uboTrimmed.split(/\r?\n[ \t]*\r?\n/);
assert.strictEqual(uboBlocks.length, 1, 'Expected exactly 1 uBO resource block');
const uboJs = uboBlocks[0].replace(/^twitch-videoad\.js text\/javascript\r?\n/, '');
new vm.Script(uboJs, { filename: 'vaft-ublock-origin.js' });
new vm.Script(userSrc, { filename: 'vaft.user.js' });
console.log('[PASS] uBO blank-line check & JS syntax passed');

// 2. Load main-thread script in mock Twitch page & capture serialized worker blob
let capturedBlobText = null;
class FakeBlob { constructor(parts) { this.text = parts.join(''); } }
const blobMap = new Map();
let blobCounter = 0;
class FakeBaseWorker {
    constructor(url) {
        this.url = url;
        this.listeners = [];
        capturedBlobText = blobMap.get(url);
    }
    addEventListener(type, fn) { if (type === 'message') this.listeners.push(fn); }
    postMessage() {}
    terminate() {}
}

function makeMainCtx(hostname, pathname) {
    const ctx = {
        console: { log: () => {}, error: () => {} },
        URL: Object.assign(URL, {
            createObjectURL: (b) => { const u = 'blob:https://www.twitch.tv/' + (++blobCounter); blobMap.set(u, b.text); return u; },
            revokeObjectURL: (u) => blobMap.delete(u)
        }),
        Blob: FakeBlob,
        Worker: FakeBaseWorker,
        Response,
        Headers,
        AbortController,
        setTimeout,
        clearTimeout,
        Promise,
        Map,
        Set,
        Date,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        JSON,
        RegExp,
        Error,
        Uint8Array,
        atob,
        navigator: { userAgent: 'Mozilla/5.0 Firefox/135.0' },
        location: { pathname },
        localStorage: {
            _m: new Map(),
            getItem(k) { return this._m.get(k) ?? null; },
            setItem(k, v) { this._m.set(k, String(v)); },
            removeItem(k) { this._m.delete(k); },
            clear() { this._m.clear(); }
        },
        document: {
            location: { hostname, pathname },
            readyState: 'loading',
            addEventListener() {},
            querySelector() { return null; },
            getElementsByTagName() { return []; }
        },
        Document: { prototype: {} },
        frameElement: null,
        addEventListener() {},
        fetch: async () => new Response('', { status: 200 })
    };
    ctx.window = ctx;
    ctx.self = ctx;
    return ctx;
}

// Verify clip-page SPA behavior: clips.twitch.tv skips, www.twitch.tv/ch/clip/x hooks
const clipsHostCtx = makeMainCtx('clips.twitch.tv', '/SomeClip');
vm.runInNewContext(uboJs, clipsHostCtx);
assert.strictEqual(clipsHostCtx.twitchAdSolutionsVersion, undefined, 'clips.twitch.tv should be skipped');

const spaClipCtx = makeMainCtx('www.twitch.tv', '/fl0m/clip/SomeClip');
vm.runInNewContext(uboJs, spaClipCtx);
assert(spaClipCtx.twitchAdSolutionsVersion >= 28, 'www.twitch.tv clip path should install hooks for SPA nav');

const mainCtx = makeMainCtx('www.twitch.tv', '/fl0m');
vm.runInNewContext(uboJs, mainCtx);
new mainCtx.Worker('blob:https://www.twitch.tv/original-wasm-worker');
assert(capturedBlobText && capturedBlobText.includes('hookWorkerFetch'), 'Worker blob not captured');
console.log('[PASS] Main-thread load, SPA clip guard & worker blob serialization verified');

// 3. Run the exact serialized worker blob in an isolated worker VM context
const workerMessages = [];
const workerListeners = [];
let mockFetchHandler = null;
const gqlCalls = [];

const workerCtx = {
    console: { log: () => {}, error: () => {} },
    URL,
    Response,
    Headers,
    AbortController,
    setTimeout,
    clearTimeout,
    Promise,
    Map,
    Set,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    JSON,
    RegExp,
    Error,
    Uint8Array,
    atob,
    XMLHttpRequest: class {
        open() {}
        overrideMimeType() {}
        send() { this.responseText = '/* fake twitch wasm worker */'; }
    },
    addEventListener(type, fn) { if (type === 'message') workerListeners.push(fn); },
    postMessage(msg) {
        workerMessages.push(msg);
        if (msg.key === 'FetchRequest') {
            gqlCalls.push(msg.value);
            const body = JSON.parse(msg.value.options.body);
            const pt = body.variables.playerType;
            const plat = body.variables.platform;
            const respBody = pt === 'embed'
                ? JSON.stringify({ streamPlaybackAccessToken: { signature: 'sig_' + pt, value: 'val_' + pt + '_' + plat } })
                : JSON.stringify({ data: { streamPlaybackAccessToken: { signature: 'sig_' + pt, value: 'val_' + pt + '_' + plat } } });
            const reply = {
                key: 'FetchResponse',
                value: { id: msg.value.id, status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, body: respBody }
            };
            setImmediate(() => workerListeners.forEach((fn) => fn({ data: reply })));
        }
    },
    fetch: async (url, opts) => mockFetchHandler(url, opts)
};
workerCtx.self = workerCtx;
vm.runInNewContext(capturedBlobText, workerCtx);

workerListeners.forEach((fn) => fn({ data: { key: 'UpdateAuthorizationHeader', value: 'OAuth SECRET_TOKEN' } }));
workerListeners.forEach((fn) => fn({ data: { key: 'UpdateClientIntegrityHeader', value: 'SECRET_INTEGRITY' } }));
workerListeners.forEach((fn) => fn({ data: { key: 'UpdateClientSession', value: 'SECRET_SESSION' } }));
workerListeners.forEach((fn) => fn({ data: { key: 'UpdateDeviceId', value: 'SIGNED_IN_DEVICE_ID' } }));
const testHash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
workerListeners.forEach((fn) => fn({ data: { key: 'UpdatePlaybackAccessTokenHash', value: testHash } }));

// 4. Unit tests on worker helpers
assert.deepEqual(workerCtx.parseBackupCandidate('site-IOS'), { playerType: 'site', platform: 'ios', hasPlatformSuffix: true });
assert.deepEqual(workerCtx.parseBackupCandidate('autoplay'), { playerType: 'autoplay', platform: 'android', hasPlatformSuffix: false });
assert.deepEqual(workerCtx.parseBackupCandidate('channel_home_live'), { playerType: 'channel_home_live', platform: 'web', hasPlatformSuffix: false });
assert.deepEqual(workerCtx.extractAccessToken({ streamPlaybackAccessToken: { signature: 's', value: 'v' } }), { signature: 's', value: 'v' });
assert.deepEqual(workerCtx.extractAccessToken({ data: { streamPlaybackAccessToken: { signature: 's2', value: 'v2' } } }), { signature: 's2', value: 'v2' });
console.log('[PASS] parseBackupCandidate & dual-shape extractAccessToken verified');

const masterM3u8 = (tag) => [
    '#EXTM3U',
    '#EXT-X-TWITCH-INFO:SERVER-TIME="1700000000.000"',
    '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",FRAME-RATE=60.000',
    `https://cdn.example/${tag}/1080p60.m3u8`,
    '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=640x360,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=30.000',
    `https://cdn.example/${tag}/360p30.m3u8`
].join('\n');

const adMidrollM3u8 = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:2',
    '#EXT-X-MEDIA-SEQUENCE:500',
    '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2026-12-13T01:00:00.000Z",DURATION=30.0,X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-URL="https://ads.example/click",X-TV-TWITCH-AD-ADVERIFICATIONS="secretbase64"',
    '#EXT-X-PROGRAM-DATE-TIME:2026-12-13T01:00:00.000Z',
    '#EXTINF:2.000,Amazon|999',
    'https://cdn.example/ad_seg_1.ts',
    '#EXT-X-PROGRAM-DATE-TIME:2026-12-13T01:00:02.000Z',
    '#EXTINF:2.000,Amazon|999',
    'https://cdn.example/ad_seg_2.ts',
    '#EXT-X-TWITCH-PREFETCH:https://cdn.example/adsquared/pref.ts'
].join('\n');

const cleanSiteIosM3u8 = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:2',
    '#EXT-X-MEDIA-SEQUENCE:40',
    '#EXT-X-PROGRAM-DATE-TIME:2026-12-13T01:00:00.000Z',
    '#EXTINF:2.000,live',
    'https://cdn.example/site_ios/live_40.ts',
    '#EXT-X-PROGRAM-DATE-TIME:2026-12-13T01:00:02.000Z',
    '#EXTINF:2.000,live',
    'https://cdn.example/site_ios/live_41.ts'
].join('\n');

const heldPostAdM3u8 = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:2',
    '#EXT-X-MEDIA-SEQUENCE:515',
    '#EXT-X-TWITCH-ELAPSED-SECS:100.000',
    '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2026-12-13T01:00:00.000Z",DURATION=30.0',
    '#EXT-X-DATERANGE:ID="src-ad",CLASS="twitch-stream-source",START-DATE="2026-12-13T01:00:00.000Z",STREAM-SOURCE="ad"',
    '#EXT-X-PROGRAM-DATE-TIME:2026-12-13T01:00:26.000Z',
    '#EXTINF:2.000,Amazon|999',
    'https://cdn.example/held_ad_1.ts',
    '#EXT-X-PROGRAM-DATE-TIME:2026-12-13T01:00:28.000Z',
    '#EXTINF:2.000,Amazon|999',
    'https://cdn.example/held_ad_2.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXT-X-DATERANGE:ID="src-live",CLASS="twitch-stream-source",START-DATE="2026-12-13T01:00:30.000Z",STREAM-SOURCE="live"',
    '#EXT-X-PROGRAM-DATE-TIME:2026-12-13T01:00:30.000Z',
    '#EXTINF:2.000,live',
    'https://cdn.example/live_after_1.ts',
    '#EXT-X-PROGRAM-DATE-TIME:2026-12-13T01:00:32.000Z',
    '#EXTINF:2.000,live',
    'https://cdn.example/live_after_2.ts'
].join('\n');

(async () => {
    // 5. Stalled-body timeout test: headers resolve immediately, body stalls forever -> must timeout cleanly!
    const stallStart = Date.now();
    let stalledTimedOut = false;
    try {
        await workerCtx.fetchTextWithTimeout(
            async () => ({ status: 200, text: () => new Promise(() => {}) }),
            'https://cdn.example/stalled.m3u8',
            80
        );
    } catch {
        stalledTimedOut = true;
    }
    assert(stalledTimedOut, 'fetchTextWithTimeout must reject when response body stalls');
    assert((Date.now() - stallStart) < 500, 'Stalled body should abort promptly at deadline');
    console.log('[PASS] fetchTextWithTimeout aborts stalled response bodies within deadline');

    let phase = 'midroll_site_ios_clean';
    mockFetchHandler = async (url) => {
        if (url.includes('/channel/hls/fl0m.m3u8')) {
            const u = new URL(url);
            const tok = u.searchParams.get('token') || 'main';
            if (tok === 'main') return new Response(masterM3u8('main'), { status: 200 });
            if (tok === 'val_site_ios') {
                assert.strictEqual(u.searchParams.get('player_type'), 'site', 'site-IOS must set usher player_type=site');
            }
            if (tok === 'val_autoplay_android') {
                return new Response([
                    '#EXTM3U',
                    '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=640x360,CODECS="avc1.4D401F,mp4a.40.2",FRAME-RATE=30.000',
                    'https://cdn.example/val_autoplay_android/360p30.m3u8'
                ].join('\n'), { status: 200 });
            }
            return new Response(masterM3u8(tok), { status: 200 });
        }
        if (url === 'https://cdn.example/main/1080p60.m3u8') {
            if (phase === 'held_post_ad') return new Response(heldPostAdM3u8, { status: 200 });
            return new Response(adMidrollM3u8, { status: 200 });
        }
        if (url === 'https://cdn.example/val_site_ios/1080p60.m3u8' && phase === 'midroll_site_ios_clean') {
            return new Response(cleanSiteIosM3u8, { status: 200 });
        }
        if (url === 'https://cdn.example/val_autoplay_android/360p30.m3u8' && phase === 'midroll_only_autoplay_clean') {
            return new Response(cleanSiteIosM3u8.replace(/site_ios/g, 'autoplay'), { status: 200 });
        }
        return new Response(adMidrollM3u8, { status: 200 });
    };

    const masterResp = await workerCtx.fetch('https://usher.ttvnw.net/api/channel/hls/fl0m.m3u8?allow_source=true');
    assert.strictEqual(masterResp.status, 200);

    // Poll 1: Tier 1 parallel probe wins with site-IOS, sequence aligned 40 -> 500, all GQL calls signed-out
    const poll1 = await (await workerCtx.fetch('https://cdn.example/main/1080p60.m3u8')).text();
    assert(poll1.includes('site_ios/live_40.ts'), 'Should serve clean site-IOS backup');
    assert(poll1.includes('#EXT-X-MEDIA-SEQUENCE:500'), 'Should align backup MEDIA-SEQUENCE 40 -> 500');
    assert(!gqlCalls.some((c) => JSON.parse(c.options.body).variables.playerType === 'autoplay'), 'Should NOT probe autoplay when Tier 1 succeeded');
    for (const c of gqlCalls) {
        assert.strictEqual(c.options.credentials, 'omit', 'Backup GQL must omit credentials');
        assert.strictEqual(c.options.headers.Authorization, undefined, 'Backup GQL must omit Authorization');
        assert.strictEqual(c.options.headers['Client-Integrity'], undefined, 'Backup GQL must omit Client-Integrity');
        assert.strictEqual(c.options.headers['Client-Session-Id'], undefined, 'Backup GQL must omit Client-Session-Id');
        assert.notStrictEqual(c.options.headers['X-Device-Id'], 'SIGNED_IN_DEVICE_ID', 'Backup GQL must use separate device ID');
        assert.strictEqual(JSON.parse(c.options.body).extensions.persistedQuery.sha256Hash, testHash, 'Backup GQL should use updated sha256Hash');
    }
    console.log('[PASS] Signed-out backup GQL, Tier 1 parallel probe, and AlignBackupSequence verified');

    // Poll 2: Tier 2 autoplay fallback when all Tier 1 carry ads
    workerCtx.StreamInfos.fl0m.BackupCooldownUntil = Object.create(null);
    workerCtx.StreamInfos.fl0m.BackupEncodingsM3U8Cache = Object.create(null);
    phase = 'midroll_only_autoplay_clean';
    const poll2 = await (await workerCtx.fetch('https://cdn.example/main/1080p60.m3u8')).text();
    assert(poll2.includes('autoplay/live_40.ts'), 'Should fall back to Tier 2 autoplay');
    console.log('[PASS] Tier 2 autoplay fallback verified');

    // Poll 3: All backups have ads -> steady fallback on site (no flip-flop), cached session reused (0 GQL), then clears when preroll ends
    workerCtx.StreamInfos.fl0m.BackupCooldownUntil = Object.create(null);
    workerCtx.StreamInfos.fl0m.BackupEncodingsM3U8Cache = Object.create(null);
    workerCtx.StreamInfos.fl0m.BackupSessionAdSince = Object.create(null);
    phase = 'all_ads';
    const poll3a = await (await workerCtx.fetch('https://cdn.example/main/1080p60.m3u8')).text();
    const gqlCountAfter3a = gqlCalls.length;
    await (await workerCtx.fetch('https://cdn.example/main/1080p60.m3u8')).text();
    assert.strictEqual(workerCtx.StreamInfos.fl0m.ActiveBackupPlayerType, 'site', 'Fallback should stay on site');
    assert.strictEqual(gqlCalls.length - gqlCountAfter3a, 0, 'Cached site session should be reused without a new GQL token');
    assert(!poll3a.includes('ads.example/click'), 'Ad tracking URL should be rewritten');
    assert(poll3a.includes('eyJWZXJpZmljYXRpb24iOltdfQ=='), 'ADVERIFICATIONS should be neutralized');
    assert(!poll3a.includes('#EXT-X-TWITCH-PREFETCH:'), 'Prefetch hints should be stripped during ads');
    const blankSeg = await workerCtx.fetch('https://cdn.example/ad_seg_1.ts');
    assert.strictEqual(blankSeg.headers.get('Content-Type'), 'video/mp4', 'Stripped ad segment should return blank mp4');
    // Simulate cached site session's preroll ending after 60s expiry -> refreshes token cleanly
    workerCtx.StreamInfos.fl0m.BackupSessionAdSince.site = Date.now() - 61000;
    const gqlBeforeExpiry = gqlCalls.length;
    await (await workerCtx.fetch('https://cdn.example/main/1080p60.m3u8')).text();
    assert.strictEqual(gqlCalls.length - gqlBeforeExpiry, 1, 'Expired ad-laden backup session should refresh its token');
    console.log('[PASS] Cached backup session reuse (0 GQL), expiry refresh, steady fallback & stripping verified');

    // Poll 4: First-clean parallel race ignores a 1500ms hanging probe
    workerCtx.StreamInfos.fl0m.BackupCooldownUntil = Object.create(null);
    workerCtx.StreamInfos.fl0m.BackupEncodingsM3U8Cache = Object.create(null);
    workerCtx.StreamInfos.fl0m.ActiveBackupPlayerType = null;
    workerCtx.StreamInfos.fl0m.PinnedBackupPlayerType = null;
    phase = 'midroll_site_ios_clean';
    const prevHandler = mockFetchHandler;
    mockFetchHandler = async (url, opts) => {
        if (url.includes('val_embed')) { await new Promise((r) => setTimeout(r, 1500)); }
        return prevHandler(url, opts);
    };
    const raceStart = Date.now();
    const pollRace = await (await workerCtx.fetch('https://cdn.example/main/1080p60.m3u8')).text();
    const raceMs = Date.now() - raceStart;
    mockFetchHandler = prevHandler;
    assert(pollRace.includes('site_ios/live_40.ts'), 'Fast clean site-IOS should win race');
    assert(raceMs < 500, 'Parallel race waited too long: ' + raceMs + 'ms');
    console.log('[PASS] Parallel first-clean race returned in ' + raceMs + 'ms');

    // Poll 5: LiveMarkerBreakEnd + EarlyAdRelease + ScheduleWedgeCheck
    phase = 'held_post_ad';
    const poll5 = await (await workerCtx.fetch('https://cdn.example/main/1080p60.m3u8')).text();
    assert(poll5.includes('#EXT-X-MEDIA-SEQUENCE:517'), 'EarlyAdRelease should bump seq 515 -> 517');
    assert(poll5.includes('#EXT-X-TWITCH-ELAPSED-SECS:104'), 'EarlyAdRelease should bump elapsed 100 -> 104');
    assert(!poll5.includes('held_ad_1.ts'), 'EarlyAdRelease should drop held ad segments');
    assert(poll5.includes('live_after_1.ts') && poll5.includes('live_after_2.ts'), 'EarlyAdRelease should keep trailing live segments');
    assert.strictEqual(workerCtx.StreamInfos.fl0m.IsShowingAd, false, 'LiveMarkerBreakEnd should end ad break early');
    assert(workerMessages.some((m) => m.key === 'ScheduleWedgeCheck'), 'Should schedule post-break wedge check');
    console.log('[PASS] LiveMarkerBreakEnd + EarlyAdRelease + ScheduleWedgeCheck verified');

    // Poll 6: Fail-open test: if processM3U8 throws, fetch must still return the untouched playlist (200)
    workerCtx.StreamInfosByUrl['https://cdn.example/broken/1080p60.m3u8'] = { Urls: null, EarlyReleasedSources: null };
    mockFetchHandler = async () => new Response(adMidrollM3u8, { status: 200 });
    const failOpenResp = await workerCtx.fetch('https://cdn.example/broken/1080p60.m3u8');
    assert.strictEqual(failOpenResp.status, 200, 'Fail-open should still return 200');
    assert.strictEqual(await failOpenResp.text(), adMidrollM3u8, 'Fail-open should pass original playlist through untouched');
    assert(workerMessages.some((m) => m.key === 'Log' && m.value.includes('Playlist processing error (passing through)')), 'Should log pass-through error once');
    console.log('[PASS] Fail-open pass-through on playlist error verified');

    console.log('\nALL TESTS PASSED!');
    process.exit(0);
})().catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
});
