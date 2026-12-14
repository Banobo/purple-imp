#!/usr/bin/env node
// Strips blank lines from vaft-ublock-origin.js (uBO uses blank lines as resource
// separators) and syncs vaft.user.js from it.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const vaftDir = path.join(__dirname, '..', 'vaft');
const uboPath = path.join(vaftDir, 'vaft-ublock-origin.js');
const userPath = path.join(vaftDir, 'vaft.user.js');

const rawUbo = fs.readFileSync(uboPath, 'utf8');
const compactLines = rawUbo.split(/\r?\n/).filter((l) => l.trim() !== '');
if (compactLines[0] !== 'twitch-videoad.js text/javascript') {
    throw new Error('vaft-ublock-origin.js must start with "twitch-videoad.js text/javascript"');
}
const cleanUbo = compactLines.join('\n') + '\n';
const body = compactLines.slice(1).join('\n') + '\n';

new vm.Script(body, { filename: 'vaft-ublock-origin.js' });
fs.writeFileSync(uboPath, cleanUbo, 'utf8');

const existing = fs.existsSync(userPath) ? fs.readFileSync(userPath, 'utf8') : '';
const versionMatch = existing.match(/^\/\/ @version\s+(.+)$/m);
const version = process.argv[2] || (versionMatch ? versionMatch[1].trim() : '1.0.0');

const header = `// ==UserScript==
// @name         Purple Imp (vaft)
// @namespace    https://github.com/Banobo/purple-imp
// @version      ${version}
// @description  Lightweight Twitch ad blocker (vaft)
// @updateURL    https://github.com/Banobo/purple-imp/raw/master/vaft/vaft.user.js
// @downloadURL  https://github.com/Banobo/purple-imp/raw/master/vaft/vaft.user.js
// @author       Banobo (forked from pixeltris/TwitchAdSolutions)
// @match        *://*.twitch.tv/*
// @run-at       document-start
// @inject-into  page
// @grant        none
// ==/UserScript==
`;

const userSrc = header + body;
new vm.Script(userSrc, { filename: 'vaft.user.js' });
fs.writeFileSync(userPath, userSrc, 'utf8');
console.log(`Validated & synced vaft-ublock-origin.js (${compactLines.length} lines, 0 blank) -> vaft.user.js (v${version})`);
