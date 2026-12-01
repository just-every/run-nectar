import { readFile } from 'node:fs/promises';
import { verificationPlan } from './verify-app.mjs';
import { isolatedJourneys } from '../tests/nectar/isolated-cases.mjs';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const [plan, flows, sanityFile, enterprise, nightly] = await Promise.all([
  verificationPlan(),
  read('tests/nectar/flows.mjs'),
  read('tests/nectar/journeys.json'),
  read('tests/nectar/enterprise-linking-verify.mjs'),
  read('.github/workflows/nightly-acceptance.yml'),
]);
const sanity = JSON.parse(sanityFile);
const coreCases = [...flows.matchAll(/^  await check\(/gm)].length;
const enterpriseCases = [...enterprise.matchAll(/^ +await run\('tests\//gm)].length;
// Count test invocations, including repeats across tiers. Unpack the runners
// whose commands select multiple named cases or launch independent scripts.
let count = [...nightly.matchAll(/^ +(?:- )?run: node tests\/\S+/gm)].length;
for (const { commands } of [...plan.push, ...plan.nightly]) {
  for (const command of commands) {
    const words = command.split(/\s+/);
    const env = {};
    while (/^[A-Z_]+=/.test(words[0])) {
      const [name, value] = words.shift().split('=');
      env[name] = value;
    }
    const [program, entry, ...args] = words;
    if (program === 'node' && entry === 'tests/nectar/sanity.mjs') {
      const selected = args.length ? args.map(name => sanity.find(journey => journey.name === name)) : sanity;
      for (const journey of selected) {
        if (!journey) throw Error(`Unknown sanity journey in ${command}`);
        count += journey.steps.length;
        if (journey.name === 'customerLanguageFlow') count++;
      }
    } else if ((program === 'node' && entry === 'tests/nectar/flows.mjs') ||
               (program === 'pnpm' && entry === 'run' && args[0] === 'test:flows')) {
      const shard = env.NECTAR_VERIFY_SHARD;
      const partitions = Number(env.NECTAR_VERIFY_SHARDS ?? 2);
      if (!args.includes('--core-only')) {
        count += isolatedJourneys.filter((_, index) => shard === undefined || index % partitions === Number(shard)).length;
        if (shard === undefined && isolatedJourneys.some(({ file }) => file === 'test-mode')) count++;
      }
      if (shard === undefined || Number(shard) === Number(env.NECTAR_VERIFY_CORE_SHARD ?? 0)) count += coreCases;
      if (program === 'pnpm' && shard !== '0') count += enterpriseCases;
    } else if ((program === 'node' && (entry.startsWith('tests/') || entry === 'scripts/verify-checkout.mjs')) ||
               (program === 'pnpm' && entry === 'run' && args[0]?.startsWith('test:'))) {
      count++;
    }
  }
}

if (!process.argv.includes('--count')) {
  const budget = JSON.parse(await read('test-budget.json'));
  if (count > budget.cap) throw Error(`Verify runs ${count} test cases, exceeding the cap of ${budget.cap}`);
  if (count !== budget.count) throw Error(`Verify runs ${count} test cases, but test-budget.json records ${budget.count}`);
}
console.log(`Verify test cases: ${count}`);
