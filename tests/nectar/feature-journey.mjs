import assert from 'node:assert/strict';
import { runIsolated } from './isolated.mjs';

const [file, name] = process.argv.slice(2);
assert.match(file ?? '', /^[a-z][a-z0-9-]*$/);
assert.match(name ?? '', /^[a-zA-Z][a-zA-Z0-9]*$/);
await runIsolated(file, name, () => import(new URL(`./${file}.mjs`, import.meta.url)));
