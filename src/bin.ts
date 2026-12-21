#!/usr/bin/env node
import { run } from './cli.js';

run(process.argv.slice(2)).then((code) => {
  // -1 means a long-running mode (mcp, mock-server): leave the process alone.
  if (code >= 0) process.exitCode = code;
});
