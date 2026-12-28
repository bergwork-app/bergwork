#!/usr/bin/env node
/** Fills runtime/<app>/ from the local cache or the runtime store (see scripts/runtime-files.mjs). */
import { ensureRuntime } from './runtime-files.mjs';

const apps = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const ready = await ensureRuntime({ apps: apps.length ? apps : undefined });
console.log(`[office-runtime] ready: ${ready.join(', ') || 'none'}`);
