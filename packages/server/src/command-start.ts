import { readFileSync } from 'node:fs';
import { isMainThread } from 'node:worker_threads';

// Node can preload this module in workers too. Only the command owns the startup pipe.
if (isMainThread && readFileSync(0, 'utf8') !== '1') process.exit(1);

// Forks inherit execArgv from the calling thread, so remove the gate on every thread.
const preload = process.execArgv.indexOf(`--import=${import.meta.url}`);
if (preload !== -1) process.execArgv.splice(preload, 1);
