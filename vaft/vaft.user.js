// ==UserScript==
// @name         Purple Imp (vaft)
// @namespace    https://github.com/Banobo/purple-imp
// @version      1.0.0
// @description  Lightweight Twitch ad blocker (vaft)
// @updateURL    https://github.com/Banobo/purple-imp/raw/master/vaft/vaft.user.js
// @downloadURL  https://github.com/Banobo/purple-imp/raw/master/vaft/vaft.user.js
// @author       Banobo (forked from pixeltris/TwitchAdSolutions)
// @match        *://*.twitch.tv/*
// @run-at       document-start
// @inject-into  page
// @grant        none
// ==/UserScript==
(function() {
    'use strict';
    if (/(^|\.)twitch\.tv$/.test(document.location.hostname) === false) { return; }
    // Skip hidden nested iframes so multiple instances don't fight over the player
    let isNestedFrame = false;
    try { isNestedFrame = window.frameElement !== null; } catch { isNestedFrame = true; }
    if (isNestedFrame) {
        const host = document.location.hostname;
        const isEmbed = host === 'player.twitch.tv' || host === 'embed.twitch.tv' || document.location.pathname.startsWith('/embed/');
        if (!isEmbed) { return; }
    }
    // Only skip clips.twitch.tv at startup; clip paths on www.twitch.tv can SPA-navigate to live channels
    if (document.location.hostname === 'clips.twitch.tv') {
        return;
    }
    const ourTwitchAdSolutionsVersion = 28;
    if (typeof window.twitchAdSolutionsVersion !== 'undefined' && window.twitchAdSolutionsVersion >= ourTwitchAdSolutionsVersion) {
        console.log('[vaft] skipping: another script is already active (v' + window.twitchAdSolutionsVersion + ')');
        return;
    }
    window.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion;
    function declareOptions(scope) {
        scope.AdSignifiers = ['stitched-ad', 'EXT-X-CUE-OUT', 'twitch-stitched'];
        scope.AdSegmentURLPatterns = ['/adsquared/', '/_404/', '/processing'];
        scope.TwitchAdUrlRewriteRegex = /(X-TV-TWITCH-AD(?:-[A-Z]+)*-URLS?=")[^"]*(")/g;
        scope.UriAttributeRegex = /URI="([^"]+)"/;
        scope.ClientID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
        scope.PlaybackAccessTokenHash = 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9';
        // Probed in parallel; suffix (-IOS, -ANDROID, etc.) sets GQL platform + Usher player_type
        scope.BackupPlayerTypes = [
            'site',
            'site-IOS',
            'channel_home_live',
            'dashboard',
            'popout',
            'mobile_web',
            'embed'
        ];
        // Only tried if every source-tier backup fails or has ads
        scope.LowQualityBackupPlayerTypes = ['autoplay'];
        scope.PreferLowQualityBackup = true;
        scope.FallbackPlayerType = 'site';
        scope.ForceAccessTokenPlayerType = 'popout';
        // Keep backup tokens signed out so they don't inherit the account's midroll
        scope.BackupTokensSignedOut = true;
        scope.SignedOutDeviceID = null;
        scope.PinBackupPlayerType = true;
        scope.BackupPlayerTypeCooldownMs = 10000;
        scope.BackupSessionMaxAdAgeMs = 60000;
        scope.BackupFetchTimeoutMs = 5000;
        scope.LiveMarkerBreakEnd = true;
        scope.EarlyAdRelease = true;
        scope.AlignBackupSequence = true;
        scope.IsAdStrippingEnabled = true;
        scope.SkipPlayerReloadOnHevc = false;
        scope.ReloadPlayerAfterAd = true;
        scope.ReloadCooldownMs = 30000;
        scope.PlayerBufferingFix = true;
        scope.PlayerBufferingDelay = 600;
        scope.PlayerBufferingSameStateCount = 3;
        scope.PlayerBufferingMinStallMs = 4000;
        scope.PlayerBufferingDangerZone = 0.5;
        scope.PlayerBufferingMinRepeatDelay = 8000;
        scope.PostBreakWedgeCheckEnabled = true;
        scope.V2API = false;
        scope.StreamInfoMaxAgeMs = 30 * 60 * 1000;
        scope.StreamInfos = Object.create(null);
        scope.StreamInfosByUrl = Object.create(null);
        scope.AdSegmentCache = new Map();
        scope.GQLDeviceID = null;
        scope.ClientVersion = null;
        scope.ClientSession = null;
        scope.ClientIntegrityHeader = null;
        scope.AuthorizationHeader = undefined;
        scope.SimulatedAdsDepth = 0;
        scope.AllSegmentsAreAdSegments = false;
        scope.DebugAdTiming = true;
        scope.DebugVerbose = false;
    }
    let isActivelyStrippingAds = false;
    let localStorageHookFailed = false;
    let loggedMissingPlayer = false;
    let lastAutoReloadTime = 0;
    let postBreakWedgeTimer = null;
    const twitchWorkers = [];
    const workerStringConflicts = ['twitch', 'isVariantA'];
    const workerStringReinsert = ['isVariantA', 'besuper/', '${patch_url}'];
    function getCleanWorker(worker) {
        let root = null;
        let parent = null;
        let proto = worker;
        while (proto) {
            const str = proto.toString();
            if (workerStringConflicts.some((x) => str.includes(x))) {
                if (parent !== null) {
                    Object.setPrototypeOf(parent, Object.getPrototypeOf(proto));
                }
            } else {
                if (root === null) { root = proto; }
                parent = proto;
            }
            proto = Object.getPrototypeOf(proto);
        }
        return root;
    }
    function getWorkersForReinsert(worker) {
        const result = [];
        let proto = worker;
        while (proto) {
            const str = proto.toString();
            if (workerStringReinsert.some((x) => str.includes(x))) {
                result.push(proto);
            }
            proto = Object.getPrototypeOf(proto);
        }
        return result;
    }
    function reinsertWorkers(worker, reinsert) {
        let parent = worker;
        for (let i = 0; i < reinsert.length; i++) {
            Object.setPrototypeOf(reinsert[i], parent);
            parent = reinsert[i];
        }
        return parent;
    }
    function isValidWorker(worker) {
        if (worker == null) { return false; }
        const str = worker.toString();
        return !workerStringConflicts.some((x) => str.includes(x))
            || workerStringReinsert.some((x) => str.includes(x));
    }
    // Worker-side functions (serialized into the worker blob, so no outer closures)
    function workerLog(msg) {
        postMessage({ key: 'Log', value: msg });
    }
    function getWasmWorkerJs(twitchBlobUrl) {
        const req = new XMLHttpRequest();
        req.open('GET', twitchBlobUrl, false);
        req.overrideMimeType('text/javascript');
        req.send();
        return req.responseText;
    }
    function fetchTextWithTimeout(fetchFn, url, timeoutMs, readBody = true) {
        const controller = typeof AbortController !== 'undefined' && timeoutMs > 0 ? new AbortController() : null;
        return new Promise((resolve, reject) => {
            let timer = null;
            if (timeoutMs > 0) {
                timer = setTimeout(() => {
                    if (controller) { controller.abort(); }
                    reject(new Error('Fetch timed out'));
                }, timeoutMs);
            }
            const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };
            fetchFn(url, controller ? { signal: controller.signal } : undefined)
                .then((resp) => {
                    if (!readBody || resp.status !== 200) {
                        clear();
                        resolve({ status: resp.status, text: '' });
                        return;
                    }
                    return resp.text().then((text) => {
                        clear();
                        resolve({ status: resp.status, text });
                    });
                })
                .catch((err) => {
                    clear();
                    reject(err);
                });
        });
    }
    function parseAttributes(str) {
        if (str.startsWith('#')) {
            const colonIdx = str.indexOf(':');
            if (colonIdx !== -1) { str = str.substring(colonIdx + 1); }
        }
        return Object.fromEntries(
            str.split(/(?:^|,)((?:[^=]*)=(?:"[^"]*"|[^,]*))/)
                .filter(Boolean)
                .map((x) => {
                    const idx = x.indexOf('=');
                    const key = x.substring(0, idx);
                    const value = x.substring(idx + 1);
                    const num = value !== '' ? Number(value) : NaN;
                    let parsed = value;
                    if (!Number.isNaN(num)) {
                        parsed = num;
                    } else if (value.startsWith('"') && value.endsWith('"')) {
                        try { parsed = JSON.parse(value); } catch { parsed = value.slice(1, -1); }
                    }
                    return [key, parsed];
                })
        );
    }
    function parseBackupCandidate(candidate) {
        let playerType = candidate;
        let platform = candidate === 'autoplay' ? 'android' : 'web';
        let hasPlatformSuffix = false;
        const dash = candidate.lastIndexOf('-');
        if (dash > 0) {
            const suffix = candidate.slice(dash + 1).toLowerCase();
            if (suffix === 'ios' || suffix === 'android' || suffix === 'ps4' || suffix === 'ps5' || suffix === 'web') {
                playerType = candidate.slice(0, dash);
                platform = suffix;
                hasPlatformSuffix = true;
            }
        }
        return { playerType, platform, hasPlatformSuffix };
    }
    function extractAccessToken(payload) {
        if (!payload || typeof payload !== 'object') { return null; }
        const token = payload?.data?.streamPlaybackAccessToken || payload?.streamPlaybackAccessToken;
        if (token && token.signature && token.value) {
            return { signature: token.signature, value: token.value };
        }
        return null;
    }
    function hasAdTags(textStr) {
        if (typeof textStr !== 'string') { return false; }
        return AdSignifiers.some((s) => textStr.includes(s));
    }
    function getServerTimeFromM3u8(encodingsM3u8) {
        const re = V2API
            ? /#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="([^"]+)"/
            : /SERVER-TIME="([0-9.]+)"/;
        const match = encodingsM3u8.match(re);
        return match && match.length > 1 ? match[1] : null;
    }
    function replaceServerTimeInM3u8(encodingsM3u8, newServerTime) {
        if (!newServerTime) { return encodingsM3u8; }
        if (V2API) {
            return encodingsM3u8.replace(/(#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE=")[^"]+(")/, `$1${newServerTime}$2`);
        }
        return encodingsM3u8.replace(/(SERVER-TIME=")[0-9.]+"/, `SERVER-TIME="${newServerTime}"`);
    }
    // True when Twitch's live stream-source marker appears after the last ad with enough live segments behind it
    function getLiveMarkerAdOver(textStr, minTrailingLive) {
        if (typeof textStr !== 'string') {
            return { over: false, liveResumeMs: 0, trailingLive: 0 };
        }
        let lastAdStartMs = 0;
        const liveStarts = [];
        const lines = textStr.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line.includes('CLASS="twitch-stream-source"')) {
                if (line.includes('STREAM-SOURCE="live"')) {
                    const m = line.match(/START-DATE="([^"]+)"/);
                    const ms = m ? Date.parse(m[1]) : NaN;
                    if (Number.isFinite(ms)) { liveStarts.push(ms); }
                }
            } else if (line.includes('CLASS="twitch-stitched-ad"')) {
                const m = line.match(/START-DATE="([^"]+)"/);
                const ms = m ? Date.parse(m[1]) : NaN;
                if (Number.isFinite(ms) && ms > lastAdStartMs) { lastAdStartMs = ms; }
            }
        }
        let liveResumeMs = 0;
        for (let i = 0; i < liveStarts.length; i++) {
            if (lastAdStartMs > 0 && liveStarts[i] > lastAdStartMs && (liveResumeMs === 0 || liveStarts[i] < liveResumeMs)) {
                liveResumeMs = liveStarts[i];
            }
        }
        let trailingLive = 0;
        if (liveResumeMs > 0) {
            for (let i = lines.length - 1; i >= 0; i--) {
                if (!lines[i].startsWith('#EXTINF')) { continue; }
                if (!lines[i].includes(',live')) { break; }
                trailingLive++;
            }
        }
        return {
            over: liveResumeMs > 0 && trailingLive >= minTrailingLive,
            liveResumeMs,
            trailingLive
        };
    }
    // Drop the stale ad block at the front of the playlist and bump MEDIA-SEQUENCE to match
    function earlyReleasePlaylist(textStr, minLive) {
        if (typeof textStr !== 'string' || textStr.indexOf('#EXTINF') === -1) { return null; }
        const lines = textStr.split(/\r?\n/);
        const segs = [];
        const heldAdUrls = [];
        let blockStart = -1;
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            if (l.startsWith('#EXT-X-PROGRAM-DATE-TIME') || (l.startsWith('#EXT-X-DISCONTINUITY') && !l.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE'))) {
                if (blockStart === -1) { blockStart = i; }
            } else if (l.startsWith('#EXTINF')) {
                const isLive = l.includes(',live');
                segs.push({ start: blockStart === -1 ? i : blockStart, live: isLive, secs: parseFloat(l.slice(8)) || 0 });
                if (!isLive && i + 1 < lines.length) {
                    heldAdUrls.push(lines[i + 1].trim());
                }
                blockStart = -1;
            }
        }
        let firstTrailingLive = segs.length;
        while (firstTrailingLive > 0 && segs[firstTrailingLive - 1].live) { firstTrailingLive--; }
        const trailingLive = segs.length - firstTrailingLive;
        if (firstTrailingLive === 0 || trailingLive < minLive) { return null; }
        const seqMatch = textStr.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/);
        if (!seqMatch) { return null; }
        const dropped = firstTrailingLive;
        let droppedSecs = 0;
        for (let k = 0; k < dropped; k++) { droppedSecs += segs[k].secs; }
        const keepFrom = segs[firstTrailingLive].start;
        const firstSegLine = segs[0].start;
        const fromSeq = Number(seqMatch[1]);
        const toSeq = fromSeq + dropped;
        const out = [];
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            if (i < firstSegLine) {
                if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
                    out.push('#EXT-X-MEDIA-SEQUENCE:' + toSeq);
                    continue;
                }
                if (l.startsWith('#EXT-X-TWITCH-ELAPSED-SECS:')) {
                    const elapsed = parseFloat(l.slice(27));
                    out.push(Number.isFinite(elapsed) ? '#EXT-X-TWITCH-ELAPSED-SECS:' + Number((elapsed + droppedSecs).toFixed(3)) : l);
                    continue;
                }
                if (l.startsWith('#EXT-X-START:')) { continue; }
                if (l.startsWith('#EXT-X-DATERANGE') && /CLASS="twitch-(stitched-ad|ad-quartile|maf-ad)"/.test(l)) { continue; }
                if (l.startsWith('#EXT-X-DATERANGE') && l.includes('CLASS="twitch-stream-source"') && !l.includes('STREAM-SOURCE="live"')) { continue; }
                out.push(l);
            } else if (i < keepFrom) {
                if (l.startsWith('#EXT-X-DATERANGE') && l.includes('STREAM-SOURCE="live"')) {
                    out.push(l);
                }
            } else {
                if (l.startsWith('#EXT-X-DISCONTINUITY') || l.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE')) { continue; }
                out.push(l);
            }
        }
        return { text: out.join('\n'), dropped, trailingLive, fromSeq, toSeq, heldAdUrls };
    }
    function applyEarlyAdRelease(textStr, streamInfo, source) {
        const alreadyReleased = streamInfo.EarlyReleasedSources.has(source);
        if (!alreadyReleased && getLiveMarkerAdOver(textStr, 2).liveResumeMs === 0) {
            return textStr;
        }
        const rel = earlyReleasePlaylist(textStr, 2);
        if (!rel) { return textStr; }
        const now = Date.now();
        for (let i = 0; i < rel.heldAdUrls.length; i++) {
            AdSegmentCache.set(rel.heldAdUrls[i], now);
        }
        if (!alreadyReleased) {
            streamInfo.EarlyReleasedSources.add(source);
            if (DebugAdTiming) {
                workerLog(`[vaft] Early release (${source}): dropped ${rel.dropped} held segment(s), ${rel.trailingLive} live behind; seq ${rel.fromSeq} -> ${rel.toSeq}`);
            }
        }
        return rel.text;
    }
    // Match backup MEDIA-SEQUENCE to native via PROGRAM-DATE-TIME so the player doesn't drop segments as stale
    function computeSequenceOffset(nativeM3u8, backupM3u8) {
        const extractSeqAndPdts = (m3u8) => {
            const seqMatch = m3u8.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/);
            if (!seqMatch) { return null; }
            const seq = Number(seqMatch[1]);
            const entries = [];
            const lines = m3u8.split(/\r?\n/);
            let pendingPdt = NaN;
            let segIdx = 0;
            for (let i = 0; i < lines.length; i++) {
                const l = lines[i];
                if (l.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
                    pendingPdt = Date.parse(l.slice(25).trim());
                } else if (l.startsWith('#EXTINF')) {
                    if (Number.isFinite(pendingPdt)) {
                        entries.push({ seq: seq + segIdx, pdt: pendingPdt });
                    }
                    segIdx++;
                    pendingPdt = NaN;
                }
            }
            return { seq, entries };
        };
        const nat = extractSeqAndPdts(nativeM3u8);
        const bak = extractSeqAndPdts(backupM3u8);
        if (!nat || !bak || nat.entries.length === 0 || bak.entries.length === 0) { return null; }
        let bestDiff = 1500;
        let bestOffset = null;
        for (let i = bak.entries.length - 1; i >= 0; i--) {
            for (let j = nat.entries.length - 1; j >= 0; j--) {
                const diff = Math.abs(bak.entries[i].pdt - nat.entries[j].pdt);
                if (diff < bestDiff) {
                    bestDiff = diff;
                    bestOffset = nat.entries[j].seq - bak.entries[i].seq;
                    if (diff === 0) { return bestOffset; }
                }
            }
        }
        return bestOffset;
    }
    function shiftMediaSequence(m3u8, offset) {
        if (!offset) { return m3u8; }
        return m3u8.replace(/#EXT-X-MEDIA-SEQUENCE:(\d+)/, (_, n) => {
            const shifted = Number(n) + offset;
            return '#EXT-X-MEDIA-SEQUENCE:' + (shifted >= 0 ? shifted : Number(n));
        });
    }
    function pruneStreamInfos() {
        const now = Date.now();
        let newest = null;
        for (const ch in StreamInfos) {
            const s = StreamInfos[ch];
            if (s && s.LastSeenAt && (!newest || s.LastSeenAt >= newest.LastSeenAt)) {
                newest = s;
            }
        }
        for (const ch in StreamInfos) {
            const s = StreamInfos[ch];
            if (!s || !s.LastSeenAt || (s !== newest && (now - s.LastSeenAt) > StreamInfoMaxAgeMs)) {
                if (s && s.Urls) {
                    for (const u in s.Urls) { delete StreamInfosByUrl[u]; }
                }
                delete StreamInfos[ch];
            }
        }
    }
    function stripAdSegments(textStr, stripAllSegments, streamInfo) {
        let hasAdTagsOrStripped = false;
        let strippedSegment = false;
        let inCueOut = false;
        const lines = textStr.split(/\r?\n/);
        const newAdUrl = 'https://twitch.tv';
        const now = Date.now();
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            if (line.includes('EXT-X-CUE-OUT')) {
                inCueOut = true;
                hasAdTagsOrStripped = true;
            } else if (line.includes('EXT-X-CUE-IN')) {
                inCueOut = false;
            }
            if (line.includes('X-TV-TWITCH-AD')) {
                line = line.replaceAll(TwitchAdUrlRewriteRegex, `$1${newAdUrl}$2`);
            }
            if (line.includes('ADVERIFICATIONS=')) {
                line = line.replace(/([A-Z0-9-]*ADVERIFICATIONS=")[^"]*(")/g, '$1eyJWZXJpZmljYXRpb24iOltdfQ==$2');
            }
            lines[i] = line;
            if (i < lines.length - 1 && line.startsWith('#EXTINF')) {
                const segmentUrl = lines[i + 1].trim();
                const isAdByLabel = !line.includes(',live');
                const isAdByUrl = AdSegmentURLPatterns.some((p) => segmentUrl.includes(p));
                if (isAdByLabel || isAdByUrl || stripAllSegments || AllSegmentsAreAdSegments || inCueOut) {
                    if (!AdSegmentCache.has(segmentUrl)) {
                        streamInfo.NumStrippedAdSegments++;
                        streamInfo.AdTotalStrippedSegments++;
                    }
                    AdSegmentCache.set(segmentUrl, now);
                    hasAdTagsOrStripped = true;
                    strippedSegment = true;
                }
            } else if (line.startsWith('#EXT-X-PART:')) {
                const m = line.match(UriAttributeRegex);
                const partUri = m ? m[1] : '';
                if (partUri && (AdSegmentCache.has(partUri) || AdSegmentURLPatterns.some((p) => partUri.includes(p)))) {
                    AdSegmentCache.set(partUri, now);
                    lines[i] = '';
                    hasAdTagsOrStripped = true;
                    strippedSegment = true;
                }
            } else if (line.startsWith('#EXT-X-TWITCH-PREFETCH:') || line.startsWith('#EXT-X-PRELOAD-HINT:')) {
                const hintUrl = line.startsWith('#EXT-X-TWITCH-PREFETCH:')
                    ? line.substring(23).trim()
                    : ((line.match(UriAttributeRegex) || [])[1] || '');
                if (hintUrl && (AdSegmentCache.has(hintUrl) || AdSegmentURLPatterns.some((p) => hintUrl.includes(p)))) {
                    AdSegmentCache.set(hintUrl, now);
                    hasAdTagsOrStripped = true;
                }
            }
        }
        if (!hasAdTagsOrStripped && hasAdTags(textStr)) {
            hasAdTagsOrStripped = true;
        }
        if (hasAdTagsOrStripped) {
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].startsWith('#EXT-X-TWITCH-PREFETCH:') || lines[i].startsWith('#EXT-X-PRELOAD-HINT:')) {
                    lines[i] = '';
                }
            }
        }
        if (!strippedSegment) {
            streamInfo.NumStrippedAdSegments = 0;
        }
        streamInfo.IsStrippingAdSegments = strippedSegment;
        const cutoff = now - 120000;
        AdSegmentCache.forEach((value, key, map) => {
            if (value < cutoff) { map.delete(key); }
        });
        return lines.join('\n');
    }
    function getStreamUrlForResolution(encodingsM3u8, resolutionInfo) {
        const lines = encodingsM3u8.split(/\r?\n/);
        const [targetWidth, targetHeight] = resolutionInfo.Resolution.split('x').map(Number);
        let matchedUrl = null;
        let matchedFps = false;
        let closestUrl = null;
        let closestDiff = Infinity;
        for (let i = 0; i < lines.length - 1; i++) {
            if (lines[i].startsWith('#EXT-X-STREAM-INF') && lines[i + 1].includes('.m3u8')) {
                const attrs = parseAttributes(lines[i]);
                const res = attrs['RESOLUTION'];
                const fps = attrs['FRAME-RATE'];
                if (res) {
                    if (res == resolutionInfo.Resolution && (!matchedUrl || (!matchedFps && fps == resolutionInfo.FrameRate))) {
                        matchedUrl = lines[i + 1].trim();
                        matchedFps = fps == resolutionInfo.FrameRate;
                        if (matchedFps) { return matchedUrl; }
                    }
                    const [w, h] = res.split('x').map(Number);
                    const diff = Math.abs((w * h) - (targetWidth * targetHeight));
                    if (diff < closestDiff) {
                        closestUrl = lines[i + 1].trim();
                        closestDiff = diff;
                    }
                }
            }
        }
        return matchedUrl || closestUrl;
    }
    function getAccessToken(channelName, candidate, timeoutMs) {
        const { playerType, platform } = parseBackupCandidate(candidate);
        const body = {
            operationName: 'PlaybackAccessToken',
            variables: {
                isLive: true,
                login: channelName,
                isVod: false,
                vodID: '',
                playerType,
                platform
            },
            extensions: {
                persistedQuery: {
                    version: 1,
                    sha256Hash: PlaybackAccessTokenHash
                }
            }
        };
        return gqlRequest(body, BackupTokensSignedOut === true, timeoutMs);
    }
    function gqlRequest(body, signedOut = false, timeoutMs = BackupFetchTimeoutMs) {
        const genDeviceId = () => {
            const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
            let id = '';
            for (let i = 0; i < 32; i++) {
                id += chars.charAt(Math.floor(Math.random() * chars.length));
            }
            return id;
        };
        if (!GQLDeviceID) { GQLDeviceID = genDeviceId(); }
        let headers;
        if (signedOut) {
            if (!SignedOutDeviceID) { SignedOutDeviceID = genDeviceId(); }
            headers = {
                'Client-ID': ClientID,
                'X-Device-Id': SignedOutDeviceID,
                ...(ClientVersion && { 'Client-Version': ClientVersion })
            };
        } else {
            headers = {
                'Client-ID': ClientID,
                'X-Device-Id': GQLDeviceID,
                ...(AuthorizationHeader && { 'Authorization': AuthorizationHeader }),
                ...(ClientIntegrityHeader && { 'Client-Integrity': ClientIntegrityHeader }),
                ...(ClientVersion && { 'Client-Version': ClientVersion }),
                ...(ClientSession && { 'Client-Session-Id': ClientSession })
            };
        }
        return new Promise((resolve, reject) => {
            const requestId = String(++nextFetchRequestId);
            const fetchRequest = {
                id: requestId,
                url: 'https://gql.twitch.tv/gql',
                options: {
                    method: 'POST',
                    body: JSON.stringify(body),
                    headers,
                    ...(signedOut && { credentials: 'omit' })
                }
            };
            const timeoutId = setTimeout(() => {
                if (pendingFetchRequests.has(requestId)) {
                    pendingFetchRequests.delete(requestId);
                    reject(new Error('Fetch request timed out'));
                }
            }, Math.max(100, timeoutMs || 5000));
            pendingFetchRequests.set(requestId, { resolve, reject, timeoutId });
            postMessage({ key: 'FetchRequest', value: fetchRequest });
        });
    }
    function resetAdState(streamInfo, clearCarryOver = false) {
        streamInfo.IsShowingAd = false;
        streamInfo.IsMidroll = false;
        streamInfo.IsStrippingAdSegments = false;
        streamInfo.NumStrippedAdSegments = 0;
        streamInfo.AdStartTime = 0;
        streamInfo.AdStrippingStartTime = 0;
        streamInfo.AdTotalStrippedTimeMs = 0;
        streamInfo.AdTotalStrippedSegments = 0;
        streamInfo.ActiveBackupPlayerType = null;
        streamInfo.BackupSequenceOffset = null;
        streamInfo.BackupCooldownUntil = Object.create(null);
        streamInfo.BackupSessionAdSince = Object.create(null);
        if (clearCarryOver) {
            streamInfo.EarlyReleasedSources.clear();
            streamInfo.EarlyReleaseCarryOver = false;
        }
    }
    async function tryBackupPlayerType(streamInfo, currentResolution, candidate, candidateIndex, realFetch) {
        const probeStart = Date.now();
        const deadline = probeStart + (BackupFetchTimeoutMs || 5000);
        const remainingMs = () => deadline - Date.now();
        const parsed = parseBackupCandidate(candidate);
        let candidateFallback = null;
        let reason = 'unknown';
        for (let attempt = 0; attempt < 2; attempt++) {
            if (remainingMs() <= 0) { reason = 'timeout'; break; }
            let isFreshM3u8 = false;
            let encodingsM3u8 = streamInfo.BackupEncodingsM3U8Cache[candidate];
            if (!encodingsM3u8) {
                isFreshM3u8 = true;
                try {
                    const tokenResp = await getAccessToken(streamInfo.ChannelName, candidate, remainingMs());
                    if (tokenResp.status === 200) {
                        const token = extractAccessToken(await tokenResp.json());
                        if (!token) {
                            reason = 'no-token';
                        } else if (remainingMs() <= 0) {
                            reason = 'timeout';
                        } else {
                            const urlInfo = new URL('https://usher.ttvnw.net/api/' + (V2API ? 'v2/' : '') + 'channel/hls/' + streamInfo.ChannelName + '.m3u8' + streamInfo.UsherParams);
                            urlInfo.searchParams.set('sig', token.signature);
                            urlInfo.searchParams.set('token', token.value);
                            urlInfo.searchParams.set('p', String(Math.floor(Math.random() * 9999999)));
                            if (parsed.hasPlatformSuffix) {
                                urlInfo.searchParams.set('player_type', parsed.playerType);
                            }
                            const usherResp = await fetchTextWithTimeout(realFetch, urlInfo.href, remainingMs());
                            if (usherResp.status === 200) {
                                encodingsM3u8 = streamInfo.BackupEncodingsM3U8Cache[candidate] = usherResp.text;
                            } else {
                                reason = 'usher-' + usherResp.status;
                            }
                        }
                    } else {
                        reason = 'token-' + tokenResp.status;
                    }
                } catch {
                    reason = 'token-err';
                }
            }
            if (encodingsM3u8 && remainingMs() > 0) {
                try {
                    const streamUrl = getStreamUrlForResolution(encodingsM3u8, currentResolution);
                    if (streamUrl) {
                        const m3u8Resp = await fetchTextWithTimeout(realFetch, streamUrl, remainingMs());
                        if (m3u8Resp.status === 200) {
                            const m3u8Text = m3u8Resp.text;
                            if (m3u8Text) {
                                if (candidate === FallbackPlayerType) {
                                    candidateFallback = m3u8Text;
                                }
                                const backupHasAds = hasAdTags(m3u8Text)
                                    && !(EarlyAdRelease && IsAdStrippingEnabled && getLiveMarkerAdOver(m3u8Text, 2).over);
                                const isClean = !backupHasAds && (SimulatedAdsDepth === 0 || candidateIndex >= SimulatedAdsDepth - 1);
                                if (isClean) {
                                    delete streamInfo.BackupSessionAdSince[candidate];
                                    return {
                                        playerType: candidate,
                                        m3u8Text,
                                        isClean: true,
                                        fallback: candidateFallback,
                                        reason: 'clean',
                                        ms: Date.now() - probeStart
                                    };
                                }
                                reason = 'ads';
                                // Keep the cached session so its short preroll can finish instead of restarting on every poll
                                const adSince = streamInfo.BackupSessionAdSince[candidate] || (streamInfo.BackupSessionAdSince[candidate] = Date.now());
                                if ((Date.now() - adSince) < BackupSessionMaxAdAgeMs) {
                                    break;
                                }
                            } else {
                                reason = 'empty-m3u8';
                            }
                        } else {
                            reason = 'm3u8-' + m3u8Resp.status;
                        }
                    } else {
                        reason = 'no-res-url';
                    }
                } catch {
                    reason = 'm3u8-err';
                }
            }
            streamInfo.BackupEncodingsM3U8Cache[candidate] = null;
            delete streamInfo.BackupSessionAdSince[candidate];
            if (isFreshM3u8) { break; }
        }
        return { playerType: candidate, m3u8Text: null, isClean: false, fallback: candidateFallback, reason, ms: Date.now() - probeStart };
    }
    async function findBackupStream(streamInfo, currentResolution, realFetch, now) {
        const tier1 = [...BackupPlayerTypes];
        if (PinBackupPlayerType && streamInfo.PinnedBackupPlayerType) {
            const pinnedIdx = tier1.indexOf(streamInfo.PinnedBackupPlayerType);
            if (pinnedIdx > 0) {
                tier1.splice(pinnedIdx, 1);
                tier1.unshift(streamInfo.PinnedBackupPlayerType);
            }
        }
        const tier2 = PreferLowQualityBackup ? [...LowQualityBackupPlayerTypes] : [];
        const allTypes = [...tier1, ...tier2];
        let backupPlayerType = null;
        let backupM3u8 = null;
        let fallbackM3u8 = null;
        const probeSummaries = [];
        const useCooldown = SimulatedAdsDepth === 0 && BackupPlayerTypeCooldownMs > 0;
        const isEligible = (pt) => !useCooldown || now >= (streamInfo.BackupCooldownUntil[pt] || 0);
        const recordResult = (res) => {
            probeSummaries.push(`${res.playerType}=${res.reason}(${res.ms}ms)`);
            if (res.fallback && !fallbackM3u8) { fallbackM3u8 = res.fallback; }
            if (res.isClean && res.m3u8Text) {
                if (!backupM3u8) {
                    backupPlayerType = res.playerType;
                    backupM3u8 = res.m3u8Text;
                }
                delete streamInfo.BackupCooldownUntil[res.playerType];
            } else if (useCooldown && res.playerType !== FallbackPlayerType) {
                streamInfo.BackupCooldownUntil[res.playerType] = now + BackupPlayerTypeCooldownMs;
            }
        };
        // Return as soon as any probe in the batch comes back clean instead of waiting for the slowest one
        const probeFirstClean = (batch) => new Promise((resolve) => {
            if (batch.length === 0) { resolve(); return; }
            let remaining = batch.length;
            let settled = false;
            for (let i = 0; i < batch.length; i++) {
                const { pt, idx } = batch[i];
                tryBackupPlayerType(streamInfo, currentResolution, pt, idx, realFetch).then((res) => {
                    recordResult(res);
                    remaining--;
                    if (!settled && ((res.isClean && res.m3u8Text) || remaining === 0)) {
                        settled = true;
                        resolve();
                    }
                });
            }
        });
        // Try the active or pinned backup first before fanning out
        const fastType = streamInfo.ActiveBackupPlayerType || (PinBackupPlayerType ? streamInfo.PinnedBackupPlayerType : null);
        const fastIsTier1 = fastType && tier1.includes(fastType);
        const fastTried = new Set();
        if (fastType && (fastIsTier1 || tier1.every((pt) => !isEligible(pt))) && isEligible(fastType)) {
            fastTried.add(fastType);
            recordResult(await tryBackupPlayerType(streamInfo, currentResolution, fastType, allTypes.indexOf(fastType), realFetch));
        }
        if (!backupM3u8) {
            const batch1 = tier1
                .filter((pt) => !fastTried.has(pt) && isEligible(pt))
                .map((pt) => ({ pt, idx: allTypes.indexOf(pt) }));
            await probeFirstClean(batch1);
        }
        if (!backupM3u8 && tier2.length > 0) {
            const batch2 = tier2
                .filter((pt) => !fastTried.has(pt) && isEligible(pt))
                .map((pt) => ({ pt, idx: allTypes.indexOf(pt) }));
            await probeFirstClean(batch2);
        }
        if (DebugVerbose && probeSummaries.length > 0) {
            workerLog(`[vaft] probe: ${probeSummaries.join(', ')}`);
        } else if (DebugAdTiming && !backupM3u8 && probeSummaries.length > 0) {
            workerLog(`[vaft] No clean backup (stripping): ${probeSummaries.join(', ')}`);
        }
        if (!backupM3u8 && fallbackM3u8) {
            backupPlayerType = FallbackPlayerType;
            backupM3u8 = fallbackM3u8;
        }
        return { backupPlayerType, backupM3u8, isTier1: backupPlayerType ? tier1.includes(backupPlayerType) : false };
    }
    function finishAdBreak(streamInfo, now) {
        if (streamInfo.AdStrippingStartTime) {
            streamInfo.AdTotalStrippedTimeMs += now - streamInfo.AdStrippingStartTime;
            streamInfo.AdStrippingStartTime = 0;
        }
        if (DebugAdTiming && streamInfo.AdStartTime) {
            const totalSec = ((now - streamInfo.AdStartTime) / 1000).toFixed(1);
            const stripSec = (streamInfo.AdTotalStrippedTimeMs / 1000).toFixed(1);
            workerLog(`[vaft] Finished blocking ads (${totalSec}s total, ${stripSec}s stripping, ${streamInfo.AdTotalStrippedSegments} stripped segs, backup: ${streamInfo.ActiveBackupPlayerType || 'none'})`);
        } else {
            workerLog('[vaft] Finished blocking ads');
        }
        const wasLowQuality = LowQualityBackupPlayerTypes.includes(streamInfo.ActiveBackupPlayerType);
        const usedEarlyRelease = streamInfo.EarlyReleaseCarryOver;
        resetAdState(streamInfo, false);
        if (streamInfo.IsUsingModifiedM3U8 || wasLowQuality) {
            streamInfo.IsUsingModifiedM3U8 = false;
            postMessage({ key: 'ReloadPlayer', force: true });
        } else if (ReloadPlayerAfterAd && !usedEarlyRelease) {
            postMessage({ key: 'ReloadPlayer', force: false });
        } else {
            postMessage({ key: 'PauseResumePlayer' });
        }
        postMessage({ key: 'ScheduleWedgeCheck' });
    }
    async function processM3U8(url, textStr, realFetch) {
        const streamInfo = StreamInfosByUrl[url];
        if (!streamInfo) { return textStr; }
        const now = Date.now();
        streamInfo.LastSeenAt = now;
        const rawAdTags = hasAdTags(textStr) || SimulatedAdsDepth > 0;
        let haveAdTags = rawAdTags;
        if (rawAdTags && LiveMarkerBreakEnd && SimulatedAdsDepth === 0) {
            const adOver = getLiveMarkerAdOver(textStr, EarlyAdRelease ? 2 : 4);
            if (adOver.over) {
                haveAdTags = false;
                if (EarlyAdRelease) {
                    streamInfo.EarlyReleaseCarryOver = true;
                }
            }
        }
        if (!rawAdTags) {
            streamInfo.EarlyReleaseCarryOver = false;
            streamInfo.EarlyReleasedSources.clear();
        }
        if (haveAdTags) {
            streamInfo.IsMidroll = textStr.includes('"MIDROLL"') || textStr.includes('"midroll"');
            if (!streamInfo.IsShowingAd) {
                streamInfo.IsShowingAd = true;
                streamInfo.AdStartTime = now;
                streamInfo.AdStrippingStartTime = 0;
                streamInfo.AdTotalStrippedTimeMs = 0;
                streamInfo.AdTotalStrippedSegments = 0;
                streamInfo.BackupSequenceOffset = null;
                streamInfo.EarlyReleasedSources.clear();
                postMessage({
                    key: 'UpdateAdBlockBanner',
                    isMidroll: streamInfo.IsMidroll,
                    hasAds: true,
                    isStrippingAdSegments: false,
                    backupType: null,
                    adElapsedSec: 0
                });
            }
            // Fetch one preroll segment so Twitch advances the preroll state
            if (!streamInfo.IsMidroll) {
                const lines = textStr.split(/\r?\n/);
                for (let i = 0; i < lines.length - 1; i++) {
                    if (lines[i].startsWith('#EXTINF') && !lines[i].includes(',live')) {
                        const segUrl = lines[i + 1].trim();
                        if (!streamInfo.RequestedAds.has(segUrl)) {
                            if (streamInfo.RequestedAds.size >= 200) {
                                streamInfo.RequestedAds.delete(streamInfo.RequestedAds.values().next().value);
                            }
                            streamInfo.RequestedAds.add(segUrl);
                            realFetch(segUrl).then((r) => r.blob()).catch(() => {});
                            break;
                        }
                    }
                }
            }
            const currentResolution = streamInfo.Urls[url];
            if (!currentResolution) {
                workerLog('[vaft] Ads may leak: missing resolution info for ' + url);
                return textStr;
            }
            const isEnhancedCodec = currentResolution.Codecs.startsWith('hev')
                || currentResolution.Codecs.startsWith('hvc')
                || currentResolution.Codecs.startsWith('av0');
            if (isEnhancedCodec && !SkipPlayerReloadOnHevc && streamInfo.ModifiedM3U8 && !streamInfo.IsUsingModifiedM3U8) {
                streamInfo.IsUsingModifiedM3U8 = true;
                postMessage({ key: 'ReloadPlayer', force: true });
            }
            let { backupPlayerType, backupM3u8, isTier1 } = await findBackupStream(streamInfo, currentResolution, realFetch, now);
            if (backupM3u8) {
                if (streamInfo.ActiveBackupPlayerType !== backupPlayerType) {
                    streamInfo.ActiveBackupPlayerType = backupPlayerType;
                    streamInfo.BackupSequenceOffset = null;
                    if (PinBackupPlayerType && isTier1 && !hasAdTags(backupM3u8)) {
                        streamInfo.PinnedBackupPlayerType = backupPlayerType;
                    }
                    workerLog(`[vaft] Blocking${streamInfo.IsMidroll ? ' midroll ' : ' '}ads (${backupPlayerType}${BackupTokensSignedOut ? ', signed-out' : ''})`);
                }
                if (EarlyAdRelease) {
                    backupM3u8 = applyEarlyAdRelease(backupM3u8, streamInfo, backupPlayerType);
                }
                if (AlignBackupSequence) {
                    if (streamInfo.BackupSequenceOffset === null) {
                        streamInfo.BackupSequenceOffset = computeSequenceOffset(textStr, backupM3u8);
                    }
                    if (streamInfo.BackupSequenceOffset) {
                        backupM3u8 = shiftMediaSequence(backupM3u8, streamInfo.BackupSequenceOffset);
                    }
                }
                textStr = backupM3u8;
            } else if (EarlyAdRelease) {
                textStr = applyEarlyAdRelease(textStr, streamInfo, 'main');
            }
            const stripEnhanced = isEnhancedCodec && Boolean(streamInfo.ModifiedM3U8);
            if (IsAdStrippingEnabled || stripEnhanced) {
                textStr = stripAdSegments(textStr, stripEnhanced, streamInfo);
            }
            if (streamInfo.IsStrippingAdSegments) {
                if (!streamInfo.AdStrippingStartTime) {
                    streamInfo.AdStrippingStartTime = Date.now();
                }
            } else if (streamInfo.AdStrippingStartTime) {
                streamInfo.AdTotalStrippedTimeMs += Date.now() - streamInfo.AdStrippingStartTime;
                streamInfo.AdStrippingStartTime = 0;
            }
        } else {
            if (EarlyAdRelease && streamInfo.EarlyReleaseCarryOver && rawAdTags) {
                textStr = applyEarlyAdRelease(textStr, streamInfo, 'main');
            }
            if (streamInfo.IsShowingAd) {
                finishAdBreak(streamInfo, now);
            }
        }
        postMessage({
            key: 'UpdateAdBlockBanner',
            isMidroll: streamInfo.IsMidroll,
            hasAds: streamInfo.IsShowingAd,
            isStrippingAdSegments: streamInfo.IsStrippingAdSegments,
            backupType: streamInfo.ActiveBackupPlayerType,
            adElapsedSec: streamInfo.IsShowingAd && streamInfo.AdStartTime ? Math.floor((Date.now() - streamInfo.AdStartTime) / 1000) : 0
        });
        return textStr;
    }
    function hookWorkerFetch() {
        workerLog('[vaft] Worker fetch hooked (v28)');
        const realFetch = fetch;
        const loggedErrors = new Set();
        const logOnce = (tag, err) => {
            const msg = tag + ': ' + (err && err.message ? err.message : String(err));
            if (!loggedErrors.has(msg)) {
                loggedErrors.add(msg);
                workerLog('[vaft] ' + msg);
            }
        };
        const blankMp4Base64 = 'AAAAKGZ0eXBtcDQyAAAAAWlzb21tcDQyZGFzaGF2YzFpc282aGxzZgAABEltb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAYagAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAABqHRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAURtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAALuAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAADvbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAACzc3RibAAAAGdzdHNkAAAAAAAAAAEAAABXbXA0YQAAAAAAAAABAAAAAAAAAAAAAgAQAAAAALuAAAAAAAAzZXNkcwAAAAADgICAIgABAASAgIAUQBUAAAAAAAAAAAAAAAWAgIACEZAGgICAAQIAAAAQc3R0cwAAAAAAAAAAAAAAEHN0c2MAAAAAAAAAAAAAABRzdHN6AAAAAAAAAAAAAAAAAAAAEHN0Y28AAAAAAAAAAAAAAeV0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAoAAAAFoAAAAAAGBbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAA9CQAAAAABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABLG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAOxzdGJsAAAAoHN0c2QAAAAAAAAAAQAAAJBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAoABaABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAOmF2Y0MBTUAe/+EAI2dNQB6WUoFAX/LgLUBAQFAAAD6AAA6mDgAAHoQAA9CW7y4KAQAEaOuPIAAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAASG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAC4AAAAAAoAAAAAAACB0cmV4AAAAAAAAAAIAAAABAACCNQAAAAACQAAA';
        const blankMp4Bytes = Uint8Array.from(atob(blankMp4Base64), (c) => c.charCodeAt(0));
        fetch = async function(url, options) {
            if (typeof url === 'string') {
                url = url.trimEnd();
                if (AdSegmentCache.has(url)) {
                    return new Response(blankMp4Bytes, {
                        status: 200,
                        headers: { 'Content-Type': 'video/mp4' }
                    });
                }
                if (url.endsWith('m3u8')) {
                    const response = await realFetch(url, options);
                    if (response.status === 200) {
                        const rawText = await response.text();
                        let output = rawText;
                        try {
                            output = await processM3U8(url, rawText, realFetch);
                        } catch (err) {
                            logOnce('Playlist processing error (passing through)', err);
                        }
                        return new Response(output, {
                            status: 200,
                            headers: { 'Content-Type': response.headers.get('Content-Type') || 'application/vnd.apple.mpegurl' }
                        });
                    }
                    return response;
                } else if (url.includes('/channel/hls/') && !url.includes('picture-by-picture')) {
                    const parsedUrl = new URL(url);
                    const channelMatch = parsedUrl.pathname.match(/([^\/]+)(?=\.\w+$)/);
                    if (!channelMatch) {
                        return realFetch.apply(this, arguments);
                    }
                    V2API = url.includes('/api/v2/');
                    const channelName = channelMatch[0];
                    if (ForceAccessTokenPlayerType) {
                        parsedUrl.searchParams.delete('parent_domains');
                        url = parsedUrl.toString();
                    }
                    const response = await realFetch(url, options);
                    if (response.status === 200) {
                        const encodingsM3u8 = await response.text();
                        let output = encodingsM3u8;
                        try {
                            const serverTime = getServerTimeFromM3u8(encodingsM3u8);
                            pruneStreamInfos();
                            let streamInfo = StreamInfos[channelName];
                            if (streamInfo != null && streamInfo.EncodingsM3U8 != null) {
                                const probeMatch = streamInfo.EncodingsM3U8.match(/^https:.*\.m3u8$/m);
                                let isDead = !probeMatch;
                                if (!isDead) {
                                    try {
                                        isDead = (await fetchTextWithTimeout(realFetch, probeMatch[0], 4000, false)).status !== 200;
                                    } catch {
                                        isDead = true;
                                    }
                                }
                                if (isDead) {
                                    for (const oldUrl of Object.keys(streamInfo.Urls)) {
                                        delete StreamInfosByUrl[oldUrl];
                                    }
                                    streamInfo = null;
                                }
                            }
                            if (streamInfo == null || streamInfo.EncodingsM3U8 == null) {
                                StreamInfos[channelName] = streamInfo = {
                                    ChannelName: channelName,
                                    LastSeenAt: Date.now(),
                                    IsShowingAd: false,
                                    EncodingsM3U8: encodingsM3u8,
                                    ModifiedM3U8: null,
                                    IsUsingModifiedM3U8: false,
                                    UsherParams: (new URL(url)).search,
                                    RequestedAds: new Set(),
                                    Urls: Object.create(null),
                                    ResolutionList: [],
                                    BackupEncodingsM3U8Cache: Object.create(null),
                                    BackupCooldownUntil: Object.create(null),
                                    BackupSessionAdSince: Object.create(null),
                                    ActiveBackupPlayerType: null,
                                    PinnedBackupPlayerType: null,
                                    BackupSequenceOffset: null,
                                    EarlyReleasedSources: new Set(),
                                    EarlyReleaseCarryOver: false,
                                    IsMidroll: false,
                                    IsStrippingAdSegments: false,
                                    NumStrippedAdSegments: 0,
                                    AdStartTime: 0,
                                    AdStrippingStartTime: 0,
                                    AdTotalStrippedTimeMs: 0,
                                    AdTotalStrippedSegments: 0
                                };
                                const lines = encodingsM3u8.split(/\r?\n/);
                                for (let i = 0; i < lines.length - 1; i++) {
                                    if (lines[i].startsWith('#EXT-X-STREAM-INF') && lines[i + 1].includes('.m3u8')) {
                                        const attrs = parseAttributes(lines[i]);
                                        const resolution = attrs['RESOLUTION'];
                                        const variantUrl = lines[i + 1].trim();
                                        if (resolution) {
                                            const info = {
                                                Resolution: resolution,
                                                FrameRate: attrs['FRAME-RATE'],
                                                Codecs: attrs['CODECS'] || '',
                                                Url: variantUrl
                                            };
                                            streamInfo.Urls[variantUrl] = info;
                                            streamInfo.ResolutionList.push(info);
                                        }
                                        StreamInfosByUrl[variantUrl] = streamInfo;
                                    }
                                }
                                const avcList = streamInfo.ResolutionList.filter((e) => e.Codecs.startsWith('avc'));
                                const hasEnhanced = streamInfo.ResolutionList.some((e) => e.Codecs.startsWith('hev') || e.Codecs.startsWith('hvc') || e.Codecs.startsWith('av0'));
                                if (avcList.length > 0 && hasEnhanced && !SkipPlayerReloadOnHevc) {
                                    for (let i = 0; i < lines.length - 1; i++) {
                                        if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
                                            const attrs = parseAttributes(lines[i]);
                                            const codecs = attrs['CODECS'] || '';
                                            const oldRes = attrs['RESOLUTION'];
                                            if ((codecs.startsWith('hev') || codecs.startsWith('hvc') || codecs.startsWith('av0')) && oldRes) {
                                                const [tw, th] = oldRes.split('x').map(Number);
                                                const best = [...avcList].sort((a, b) => {
                                                    const [wa, ha] = a.Resolution.split('x').map(Number);
                                                    const [wb, hb] = b.Resolution.split('x').map(Number);
                                                    return Math.abs((wa * ha) - (tw * th)) - Math.abs((wb * hb) - (tw * th));
                                                })[0];
                                                lines[i] = lines[i].replace(/CODECS="[^"]+"/, `CODECS="${best.Codecs}"`);
                                                lines[i + 1] = best.Url + ' '.repeat(i + 1);
                                            }
                                        }
                                    }
                                    streamInfo.ModifiedM3U8 = lines.join('\n');
                                }
                            } else if (!streamInfo.IsUsingModifiedM3U8) {
                                streamInfo.LastSeenAt = Date.now();
                                resetAdState(streamInfo, true);
                            }
                            output = replaceServerTimeInM3u8(streamInfo.IsUsingModifiedM3U8 ? streamInfo.ModifiedM3U8 : streamInfo.EncodingsM3U8, serverTime);
                        } catch (err) {
                            logOnce('Master playlist error (passing through)', err);
                        }
                        return new Response(output, {
                            status: 200,
                            headers: { 'Content-Type': response.headers.get('Content-Type') || 'application/vnd.apple.mpegurl' }
                        });
                    }
                    return response;
                }
            }
            return realFetch.apply(this, arguments);
        };
    }
    // Main thread: worker hook, fetch relay, banner, and player recovery
    function hookWindowWorker() {
        const reinsert = getWorkersForReinsert(window.Worker);
        const newWorker = class Worker extends getCleanWorker(window.Worker) {
            constructor(twitchBlobUrl, options) {
                const blobUrlStr = String(twitchBlobUrl);
                let isTwitchWorker = false;
                try { isTwitchWorker = new URL(blobUrlStr).origin.endsWith('.twitch.tv'); } catch {}
                if (!isTwitchWorker) {
                    super(twitchBlobUrl, options);
                    return;
                }
                const newBlobStr = `
                    const pendingFetchRequests = new Map();
                    let nextFetchRequestId = 0;
                    ${workerLog.toString()}
                    ${getWasmWorkerJs.toString()}
                    ${fetchTextWithTimeout.toString()}
                    ${parseAttributes.toString()}
                    ${parseBackupCandidate.toString()}
                    ${extractAccessToken.toString()}
                    ${hasAdTags.toString()}
                    ${getServerTimeFromM3u8.toString()}
                    ${replaceServerTimeInM3u8.toString()}
                    ${getLiveMarkerAdOver.toString()}
                    ${earlyReleasePlaylist.toString()}
                    ${applyEarlyAdRelease.toString()}
                    ${computeSequenceOffset.toString()}
                    ${shiftMediaSequence.toString()}
                    ${pruneStreamInfos.toString()}
                    ${stripAdSegments.toString()}
                    ${getStreamUrlForResolution.toString()}
                    ${getAccessToken.toString()}
                    ${gqlRequest.toString()}
                    ${resetAdState.toString()}
                    ${tryBackupPlayerType.toString()}
                    ${findBackupStream.toString()}
                    ${finishAdBreak.toString()}
                    ${processM3U8.toString()}
                    ${hookWorkerFetch.toString()}
                    ${declareOptions.toString()}
                    const workerString = getWasmWorkerJs(${JSON.stringify(blobUrlStr)});
                    declareOptions(self);
                    GQLDeviceID = ${JSON.stringify(GQLDeviceID ?? null)};
                    AuthorizationHeader = ${AuthorizationHeader !== undefined ? JSON.stringify(AuthorizationHeader) : 'undefined'};
                    ClientIntegrityHeader = ${JSON.stringify(ClientIntegrityHeader ?? null)};
                    ClientVersion = ${JSON.stringify(ClientVersion ?? null)};
                    ClientSession = ${JSON.stringify(ClientSession ?? null)};
                    ClientID = ${JSON.stringify(ClientID)};
                    PlaybackAccessTokenHash = ${JSON.stringify(PlaybackAccessTokenHash)};
                    self.addEventListener('message', function(e) {
                        if (!e.data || typeof e.data !== 'object') { return; }
                        switch (e.data.key) {
                            case 'UpdateClientVersion': ClientVersion = e.data.value; break;
                            case 'UpdateClientSession': ClientSession = e.data.value; break;
                            case 'UpdateClientId': ClientID = e.data.value; break;
                            case 'UpdateDeviceId': GQLDeviceID = e.data.value; break;
                            case 'UpdateClientIntegrityHeader': ClientIntegrityHeader = e.data.value; break;
                            case 'UpdateAuthorizationHeader': AuthorizationHeader = e.data.value; break;
                            case 'UpdatePlaybackAccessTokenHash': PlaybackAccessTokenHash = e.data.value; break;
                            case 'SimulateAds':
                                SimulatedAdsDepth = e.data.value;
                                workerLog('[vaft] SimulatedAdsDepth: ' + SimulatedAdsDepth);
                                break;
                            case 'AllSegmentsAreAdSegments':
                                AllSegmentsAreAdSegments = !AllSegmentsAreAdSegments;
                                workerLog('[vaft] AllSegmentsAreAdSegments: ' + AllSegmentsAreAdSegments);
                                break;
                            case 'ToggleAdDebug':
                                DebugVerbose = !DebugVerbose;
                                workerLog('[vaft] DebugVerbose: ' + DebugVerbose);
                                break;
                            case 'FetchResponse': {
                                const res = e.data.value;
                                if (res && pendingFetchRequests.has(res.id)) {
                                    const { resolve, reject, timeoutId } = pendingFetchRequests.get(res.id);
                                    clearTimeout(timeoutId);
                                    pendingFetchRequests.delete(res.id);
                                    if (res.error) {
                                        reject(new Error(res.error));
                                    } else {
                                        resolve(new Response(res.body, {
                                            status: res.status,
                                            statusText: res.statusText,
                                            headers: res.headers
                                        }));
                                    }
                                }
                                break;
                            }
                        }
                    });
                    hookWorkerFetch();
                    eval(workerString);
                `;
                const createdBlobUrl = URL.createObjectURL(new Blob([newBlobStr]));
                super(createdBlobUrl, options);
                this._adblockBlobUrl = createdBlobUrl;
                twitchWorkers.push(this);
                this.addEventListener('message', async (e) => {
                    if (!e.data || typeof e.data !== 'object') { return; }
                    if (e.data.key === 'Log') {
                        console.log(e.data.value);
                    } else if (e.data.key === 'UpdateAdBlockBanner') {
                        updateAdblockBanner(e.data);
                    } else if (e.data.key === 'PauseResumePlayer') {
                        doTwitchPlayerTask(true, false, false);
                    } else if (e.data.key === 'ReloadPlayer') {
                        doTwitchPlayerTask(false, true, Boolean(e.data.force));
                    } else if (e.data.key === 'ScheduleWedgeCheck') {
                        schedulePostBreakWedgeCheck();
                    } else if (e.data.key === 'FetchRequest') {
                        const responseData = await handleWorkerFetchRequest(e.data.value);
                        this.postMessage({ key: 'FetchResponse', value: responseData });
                    }
                });
            }
            terminate() {
                const idx = twitchWorkers.indexOf(this);
                if (idx !== -1) { twitchWorkers.splice(idx, 1); }
                if (this._adblockBlobUrl) {
                    URL.revokeObjectURL(this._adblockBlobUrl);
                    this._adblockBlobUrl = null;
                }
                return super.terminate();
            }
        };
        let workerInstance = reinsertWorkers(newWorker, reinsert);
        Object.defineProperty(window, 'Worker', {
            get() { return workerInstance; },
            set(value) {
                if (isValidWorker(value)) {
                    workerInstance = value;
                } else {
                    console.log('[vaft] Attempt to set twitch worker denied');
                }
            }
        });
    }
    function schedulePostBreakWedgeCheck() {
        if (!PostBreakWedgeCheckEnabled) { return; }
        if (postBreakWedgeTimer) { clearTimeout(postBreakWedgeTimer); }
        postBreakWedgeTimer = setTimeout(() => {
            postBreakWedgeTimer = null;
            if (isActivelyStrippingAds) { return; }
            const video = document.querySelector('.video-player video');
            if (!video || video.paused || video.ended || typeof video.getVideoPlaybackQuality !== 'function') { return; }
            const t0 = video.currentTime;
            const f0 = video.getVideoPlaybackQuality().totalVideoFrames;
            setTimeout(() => {
                if (isActivelyStrippingAds || !video.isConnected || video.paused || video.ended) { return; }
                const t1 = video.currentTime;
                const f1 = video.getVideoPlaybackQuality().totalVideoFrames;
                if ((t1 - t0) > 0.5 && f1 === f0) {
                    console.log('[vaft] Post-break video wedge detected (audio advancing, 0 new frames); recovering player');
                    doTwitchPlayerTask(true, false, false);
                }
            }, 1500);
        }, 3000);
    }
    let playerForMonitoringBuffering = null;
    let monitoredPath = null;
    const playerBufferState = {
        channelName: null,
        hasStreamStarted: false,
        position: 0,
        bufferedPosition: 0,
        bufferDuration: 0,
        numSame: 0,
        stallSince: 0,
        lastFixTime: 0,
        isLive: true
    };
    function monitorPlayerBuffering() {
        if (monitoredPath !== location.pathname) {
            monitoredPath = location.pathname;
            playerForMonitoringBuffering = null;
            playerBufferState.numSame = 0;
            playerBufferState.stallSince = 0;
            playerBufferState.hasStreamStarted = false;
        }
        if (playerForMonitoringBuffering) {
            try {
                const { player, state } = playerForMonitoringBuffering;
                if (!player.core) {
                    playerForMonitoringBuffering = null;
                } else if (
                    state.props?.content?.type === 'live'
                    && !player.isPaused()
                    && !player.getHTMLVideoElement()?.ended
                    && playerBufferState.lastFixTime <= Date.now() - PlayerBufferingMinRepeatDelay
                    && !isActivelyStrippingAds
                ) {
                    const m3u8Url = player.core?.state?.path;
                    if (m3u8Url && m3u8Url.startsWith('http')) {
                        const fileName = new URL(m3u8Url).pathname.split('/').pop();
                        if (fileName?.endsWith('.m3u8')) {
                            const ch = fileName.slice(0, -5);
                            if (playerBufferState.channelName !== ch) {
                                playerBufferState.channelName = ch;
                                playerBufferState.hasStreamStarted = false;
                                playerBufferState.numSame = 0;
                                playerBufferState.stallSince = 0;
                            }
                        }
                    }
                    if (player.getState() === 'Playing') {
                        playerBufferState.hasStreamStarted = true;
                    }
                    const position = player.core?.state?.position;
                    const bufferedPosition = player.core?.state?.bufferedPosition;
                    const bufferDuration = player.getBufferDuration();
                    if (position !== undefined && bufferedPosition !== undefined) {
                        const isStalled = playerBufferState.hasStreamStarted
                            && (playerBufferState.position === position || bufferDuration < PlayerBufferingDangerZone)
                            && playerBufferState.bufferedPosition === bufferedPosition
                            && playerBufferState.bufferDuration >= bufferDuration
                            && (position !== 0 || bufferedPosition !== 0 || bufferDuration !== 0);
                        if (isStalled) {
                            const now = Date.now();
                            if (!playerBufferState.stallSince) { playerBufferState.stallSince = now; }
                            playerBufferState.numSame++;
                            if (playerBufferState.numSame >= PlayerBufferingSameStateCount && (now - playerBufferState.stallSince) >= PlayerBufferingMinStallMs) {
                                console.log(`[vaft] Buffering fix: pos=${position} bufPos=${bufferedPosition} bufDur=${bufferDuration}`);
                                doTwitchPlayerTask(true, false, false);
                                playerBufferState.lastFixTime = now;
                                playerBufferState.numSame = 0;
                                playerBufferState.stallSince = 0;
                            }
                        } else {
                            playerBufferState.numSame = 0;
                            playerBufferState.stallSince = 0;
                        }
                        playerBufferState.position = position;
                        playerBufferState.bufferedPosition = bufferedPosition;
                        playerBufferState.bufferDuration = bufferDuration;
                    } else {
                        playerBufferState.numSame = 0;
                        playerBufferState.stallSince = 0;
                    }
                }
            } catch (err) {
                console.error('[vaft] buffering monitor error:', err);
                playerForMonitoringBuffering = null;
            }
        }
        if (!playerForMonitoringBuffering && document.querySelector('.video-player')) {
            const found = getPlayerAndState();
            if (found && found.player && found.state) {
                playerForMonitoringBuffering = found;
            }
        }
        const isLive = playerForMonitoringBuffering?.state?.props?.content?.type === 'live';
        if (playerBufferState.isLive && !isLive) {
            updateAdblockBanner({ hasAds: false });
        }
        playerBufferState.isLive = isLive;
        setTimeout(monitorPlayerBuffering, PlayerBufferingDelay);
    }
    function updateAdblockBanner(data) {
        const playerRootDiv = document.querySelector('.video-player');
        if (!playerRootDiv) { return; }
        let adBlockDiv = playerRootDiv.querySelector('.adblock-overlay');
        if (!adBlockDiv) {
            adBlockDiv = document.createElement('div');
            adBlockDiv.className = 'adblock-overlay';
            adBlockDiv.innerHTML = '<div class="player-adblock-notice" style="color: white; background-color: rgba(0, 0, 0, 0.8); position: absolute; top: 0px; left: 0px; padding: 5px; z-index: 20;"><p></p></div>';
            adBlockDiv.style.display = 'none';
            playerRootDiv.appendChild(adBlockDiv);
        }
        const p = adBlockDiv.querySelector('p');
        if (!p) { return; }
        isActivelyStrippingAds = Boolean(data.isStrippingAdSegments);
        const modeLabel = data.isStrippingAdSegments
            ? ' (stripping)'
            : (data.backupType ? ` (${data.backupType})` : '');
        const elapsedLabel = data.adElapsedSec > 0 ? ` [${data.adElapsedSec}s]` : '';
        p.textContent = 'Blocking' + (data.isMidroll ? ' midroll' : '') + ' ads' + modeLabel + elapsedLabel;
        adBlockDiv.style.display = data.hasAds && playerBufferState.isLive ? 'block' : 'none';
    }
    function getPlayerAndState() {
        function findReactNode(root, constraint) {
            if (root.stateNode && constraint(root.stateNode)) { return root.stateNode; }
            let node = root.child;
            while (node) {
                const res = findReactNode(node, constraint);
                if (res) { return res; }
                node = node.sibling;
            }
            return null;
        }
        function findReactRootNode() {
            const rootNode = document.querySelector('#root');
            if (!rootNode) { return null; }
            if (rootNode._reactRootContainer?._internalRoot?.current) {
                return rootNode._reactRootContainer._internalRoot.current;
            }
            const containerName = Object.keys(rootNode).find((x) => x.startsWith('__reactContainer'));
            return containerName ? rootNode[containerName] : null;
        }
        const reactRootNode = findReactRootNode();
        if (!reactRootNode) { return null; }
        let player = findReactNode(reactRootNode, (node) => node.setPlayerActive && node.props?.mediaPlayerInstance);
        player = player?.props?.mediaPlayerInstance || null;
        if (player?.playerInstance) { player = player.playerInstance; }
        const state = findReactNode(reactRootNode, (node) => node.setSrc && node.setInitialPlaybackSettings);
        return { player, state };
    }
    function doTwitchPlayerTask(isPausePlay, isReload, forceReload = false) {
        const found = getPlayerAndState();
        if (!found || !found.player || !found.state) {
            if (!loggedMissingPlayer) {
                loggedMissingPlayer = true;
                console.warn('[vaft] Could not find Twitch player (Twitch UI may have changed)');
            }
            return;
        }
        const { player, state: playerState } = found;
        if (player.isPaused() || player.core?.paused) { return; }
        const now = Date.now();
        playerBufferState.lastFixTime = now;
        playerBufferState.numSame = 0;
        playerBufferState.stallSince = 0;
        if (isReload && !forceReload && (now - lastAutoReloadTime) < ReloadCooldownMs) {
            isReload = false;
            isPausePlay = true;
        }
        if (isPausePlay) {
            player.pause();
            Promise.resolve(player.play()).catch(() => {});
            return;
        }
        if (isReload) {
            lastAutoReloadTime = now;
            const lsKeys = ['video-quality', 'video-muted', 'volume'];
            const saved = {};
            try {
                for (const k of lsKeys) { saved[k] = localStorage.getItem(k); }
                if (localStorageHookFailed && player?.core?.state) {
                    localStorage.setItem('video-muted', JSON.stringify({ default: player.core.state.muted }));
                    localStorage.setItem('volume', player.core.state.volume);
                    if (player.core.state.quality?.group) {
                        localStorage.setItem('video-quality', JSON.stringify({ default: player.core.state.quality.group }));
                    }
                }
            } catch {}
            console.log('[vaft] Reloading Twitch player');
            playerState.setSrc({ isNewMediaPlayerInstance: true, refreshAccessToken: true });
            Promise.resolve(player.play()).catch(() => {});
            if (localStorageHookFailed && Object.values(saved).some(Boolean)) {
                setTimeout(() => {
                    try {
                        for (const k of lsKeys) {
                            if (saved[k]) { localStorage.setItem(k, saved[k]); }
                        }
                    } catch {}
                }, 3000);
            }
        }
    }
    window.reloadTwitchPlayer = () => doTwitchPlayerTask(false, true, true);
    function postTwitchWorkerMessage(key, value) {
        twitchWorkers.forEach((worker) => worker.postMessage({ key, value }));
    }
    async function handleWorkerFetchRequest(fetchRequest) {
        try {
            const response = await window.realFetch(fetchRequest.url, fetchRequest.options);
            const body = await response.text();
            return {
                id: fetchRequest.id,
                status: response.status,
                statusText: response.statusText,
                headers: Object.fromEntries(response.headers.entries()),
                body
            };
        } catch (error) {
            return { id: fetchRequest.id, error: error.message };
        }
    }
    function getHeaderValue(headers, name) {
        if (!headers) { return undefined; }
        if (headers instanceof Headers) { return headers.get(name) ?? undefined; }
        const lower = name.toLowerCase();
        if (Array.isArray(headers)) {
            const entry = headers.find(([k]) => typeof k === 'string' && k.toLowerCase() === lower);
            return entry ? entry[1] : undefined;
        }
        if (typeof headers === 'object') {
            if (name in headers) { return headers[name]; }
            const key = Object.keys(headers).find((k) => k.toLowerCase() === lower);
            return key !== undefined ? headers[key] : undefined;
        }
        return undefined;
    }
    function hookFetch() {
        const realFetch = window.fetch;
        window.realFetch = realFetch;
        window.fetch = function(url, init, ...args) {
            if (typeof url === 'string' && url.includes('gql.twitch.tv/gql') && init) {
                if (init.headers) {
                    const deviceId = getHeaderValue(init.headers, 'X-Device-Id') ?? getHeaderValue(init.headers, 'Device-ID');
                    if (typeof deviceId === 'string' && GQLDeviceID !== deviceId) {
                        GQLDeviceID = deviceId;
                        postTwitchWorkerMessage('UpdateDeviceId', GQLDeviceID);
                    }
                    const clientVersion = getHeaderValue(init.headers, 'Client-Version');
                    if (typeof clientVersion === 'string' && clientVersion !== ClientVersion) {
                        postTwitchWorkerMessage('UpdateClientVersion', ClientVersion = clientVersion);
                    }
                    const clientSession = getHeaderValue(init.headers, 'Client-Session-Id');
                    if (typeof clientSession === 'string' && clientSession !== ClientSession) {
                        postTwitchWorkerMessage('UpdateClientSession', ClientSession = clientSession);
                    }
                    const clientIntegrity = getHeaderValue(init.headers, 'Client-Integrity');
                    if (typeof clientIntegrity === 'string' && clientIntegrity !== ClientIntegrityHeader) {
                        postTwitchWorkerMessage('UpdateClientIntegrityHeader', ClientIntegrityHeader = clientIntegrity);
                    }
                    const authorization = getHeaderValue(init.headers, 'Authorization');
                    if (typeof authorization === 'string' && authorization !== AuthorizationHeader) {
                        postTwitchWorkerMessage('UpdateAuthorizationHeader', AuthorizationHeader = authorization);
                    }
                }
                if (typeof init.body === 'string' && init.body.includes('PlaybackAccessToken') && init.body.includes('picture-by-picture')) {
                    return Promise.resolve(new Response('', { status: 400 }));
                }
                if (typeof init.body === 'string' && init.body.includes('PlaybackAccessToken')) {
                    const clientId = init.headers && getHeaderValue(init.headers, 'Client-ID');
                    if (typeof clientId === 'string' && clientId && clientId !== ClientID) {
                        postTwitchWorkerMessage('UpdateClientId', ClientID = clientId);
                    }
                    try {
                        let replacedPlayerType = '';
                        const newBody = JSON.parse(init.body);
                        const items = Array.isArray(newBody) ? newBody : [newBody];
                        for (let i = 0; i < items.length; i++) {
                            const hash = items[i]?.operationName === 'PlaybackAccessToken' && items[i]?.extensions?.persistedQuery?.sha256Hash;
                            if (typeof hash === 'string' && hash && hash !== PlaybackAccessTokenHash) {
                                PlaybackAccessTokenHash = hash;
                                postTwitchWorkerMessage('UpdatePlaybackAccessTokenHash', hash);
                            }
                            if (ForceAccessTokenPlayerType && items[i]?.variables?.playerType && items[i].variables.playerType !== ForceAccessTokenPlayerType) {
                                replacedPlayerType = items[i].variables.playerType;
                                items[i].variables.playerType = ForceAccessTokenPlayerType;
                            }
                        }
                        if (replacedPlayerType) {
                            console.log(`[vaft] Replaced '${replacedPlayerType}' player type with '${ForceAccessTokenPlayerType}'`);
                            init = { ...init, body: JSON.stringify(newBody) };
                            return realFetch.call(this, url, init, ...args);
                        }
                    } catch {}
                }
            }
            return realFetch.apply(this, arguments);
        };
    }
    function onContentLoaded() {
        try { Object.defineProperty(document, 'visibilityState', { get() { return 'visible'; } }); } catch {}
        const hidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')?.get;
        const webkitHidden = Object.getOwnPropertyDescriptor(Document.prototype, 'webkitHidden')?.get;
        try { Object.defineProperty(document, 'hidden', { get() { return false; } }); } catch {}
        let wasVideoPlaying = true;
        const visibilityChange = (e) => {
            const isChrome = typeof chrome !== 'undefined';
            const videos = document.getElementsByTagName('video');
            if (videos.length > 0) {
                if ((hidden && hidden.apply(document) === true) || (webkitHidden && webkitHidden.apply(document) === true)) {
                    wasVideoPlaying = !videos[0].paused && !videos[0].ended;
                } else {
                    if (!playerBufferState.hasStreamStarted) { playerBufferState.hasStreamStarted = true; }
                    if (isChrome && wasVideoPlaying && !videos[0].ended && videos[0].paused && videos[0].muted) {
                        Promise.resolve(videos[0].play()).catch(() => {});
                    }
                }
            }
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
        };
        document.addEventListener('visibilitychange', visibilityChange, true);
        document.addEventListener('webkitvisibilitychange', visibilityChange, true);
        document.addEventListener('mozvisibilitychange', visibilityChange, true);
        try {
            const prop = /Firefox/.test(navigator.userAgent) ? 'mozHidden' : 'webkitHidden';
            Object.defineProperty(document, prop, { get() { return false; } });
        } catch {}
        try {
            const keysToCache = ['video-quality', 'video-muted', 'volume', 'lowLatencyModeEnabled', 'persistenceEnabled'];
            const cachedValues = new Map();
            for (const k of keysToCache) { cachedValues.set(k, localStorage.getItem(k)); }
            const realSetItem = localStorage.setItem;
            localStorage.setItem = function(key, value) {
                if (cachedValues.has(key)) { cachedValues.set(key, String(value)); }
                realSetItem.apply(this, arguments);
            };
            const realGetItem = localStorage.getItem;
            localStorage.getItem = function(key) {
                return cachedValues.has(key) ? cachedValues.get(key) : realGetItem.apply(this, arguments);
            };
            const realRemoveItem = localStorage.removeItem;
            localStorage.removeItem = function(key) {
                if (cachedValues.has(key)) { cachedValues.set(key, null); }
                realRemoveItem.apply(this, arguments);
            };
            const realClear = localStorage.clear;
            localStorage.clear = function() {
                for (const key of cachedValues.keys()) { cachedValues.set(key, null); }
                realClear.apply(this, arguments);
            };
            if (!localStorage.getItem.toString().includes('cachedValues')) {
                localStorageHookFailed = true;
            }
        } catch {
            localStorageHookFailed = true;
        }
    }
    declareOptions(window);
    hookWindowWorker();
    hookFetch();
    if (PlayerBufferingFix) { monitorPlayerBuffering(); }
    if (document.readyState === 'complete' || document.readyState === 'loaded' || document.readyState === 'interactive') {
        onContentLoaded();
    } else {
        window.addEventListener('DOMContentLoaded', onContentLoaded);
    }
    window.simulateAds = (depth) => {
        if (depth === undefined || depth < 0) {
            console.log('[vaft] Ad depth parameter required (0 = off, 1+ = simulate depth)');
            return;
        }
        postTwitchWorkerMessage('SimulateAds', depth);
    };
    window.allSegmentsAreAdSegments = () => postTwitchWorkerMessage('AllSegmentsAreAdSegments');
    window.toggleAdDebug = () => postTwitchWorkerMessage('ToggleAdDebug');
})();
