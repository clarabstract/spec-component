#!/usr/bin/env node
// A component contract's review server: the review viewer's server (the
// review-viewer package) with spec-component's adapter (review-adapter.mjs).
//
//   node review-server.mjs <package folder> [--port n] [--name <name>] [--allow-host <name>.ts.net]... [--wake-command "<command line>"]
//   node review-server.mjs watch <package folder>
//   node review-server.mjs wait <package folder>
//   node review-server.mjs received <package folder>
//   node review-server.mjs reply <package folder> <id> (--text "..." | --file <path>)
//   node review-server.mjs outcome <package folder> (--note <key> | --on <reference> | --at <address> | --finding <id>) (--text "..." | --file <path>) [--status fixed|moot|logged|not-fixed] [--answers <sum>]
//   node review-server.mjs findings <package folder>
//   node review-server.mjs calibrate <package folder>
//   node review-server.mjs reviewer
//   node review-server.mjs revising <package folder> [--minutes n]
//   node review-server.mjs revised <package folder>
//   node review-server.mjs hub
//   node review-server.mjs restart
//
// The reviewer's answers and questions go in <package>/review/answers.yaml
// and questions.yaml. How the server behaves is in review-viewer's
// docs/server.md.

import { existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { runCli } from 'review-viewer/review-server.mjs';
import adapter from './review-adapter.mjs';

// The real path, so it also runs when started through a link to the
// skill's folder.
const startedAs = process.argv[1] && existsSync(process.argv[1]) ? realpathSync(process.argv[1]) : '';
if (startedAs && import.meta.url === pathToFileURL(startedAs).href) {
  runCli(process.argv, { adapter }).then((code) => { if (code !== null) process.exitCode = code; });
}
