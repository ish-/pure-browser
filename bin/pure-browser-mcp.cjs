#!/usr/bin/env node
/*
 * stdio MCP server for agents, e.g.:
 *   claude mcp add pure-browser -- node /path/to/pure-browser/bin/pure-browser-mcp.cjs
 *
 * The server itself runs inside the browser (src/main/mcpServer.ts). This script
 * only pipes stdin and stdout to the browser's socket, so the browser must be
 * running when the agent starts it.
 *
 * Options:
 *   --user-data-dir=<dir>   the profile the browser was started with, if not the default
 *   --socket=<path>         the socket itself (the browser logs it at startup)
 */
'use strict';

const crypto = require('node:crypto');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const APP_NAME = 'pure-browser';
const SOCKET_PATH_MAX = 103;

function option(name) {
  const prefix = `--${name}=`;
  const arg = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : undefined;
}

/** Electron's app.getPath('userData') for this app. */
function defaultUserData() {
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', APP_NAME);
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), APP_NAME);
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), APP_NAME);
}

/** Same as agentSocketPath in src/main/mcpServer.ts: keep the two in step. */
function socketPath(userData) {
  const hash = crypto.createHash('sha256').update(userData).digest('hex').slice(0, 16);
  if (process.platform === 'win32') return `\\\\.\\pipe\\pure-browser-mcp-${hash}`;
  const inUserData = path.join(userData, 'mcp', 'agent.sock');
  if (Buffer.byteLength(inUserData) <= SOCKET_PATH_MAX) return inUserData;
  return path.join(os.tmpdir(), `pure-browser-mcp-${hash}.sock`);
}

const userDataArg = option('user-data-dir');
const target = option('socket') || socketPath(userDataArg ? path.resolve(userDataArg) : defaultUserData());

const socket = net.connect(target);
socket.on('connect', () => {
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
});
socket.on('error', (err) => {
  process.stderr.write(`pure-browser-mcp: cannot reach the browser at ${target} (${err.code || err.message}). Start pure-browser, then reconnect.\n`);
  process.exit(1);
});
socket.on('close', () => process.exit(0));
process.stdin.on('end', () => socket.end());
