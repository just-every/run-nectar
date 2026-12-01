import { readFile } from 'node:fs/promises';
import { verificationPlan } from './verify-app.mjs';
import { isolatedJourneys } from '../tests/nectar/isolated-cases.mjs';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const [plan, flows, sanityFile, locale, enterprise, nightly, budgetFile] = await Promise.all([
  verificationPlan(),
  read('tests/nectar/flows.mjs'),
  read('tests/nectar/journeys.json'),
  read('tests/nectar/customer-language.mjs'),
  read('tests/nectar/enterprise-linking-verify.mjs'),
  read('.github/workflows/nightly-acceptance.yml'),
  read('test-budget.json'),
]);
const sanity = JSON.parse(sanityFile);
const coreCases = [...flows.matchAll(/^  await check\(/gm)].length;
const enterpriseCases = [...enterprise.matchAll(/^ +(?:await run\('tests\/|runVerification\('NECTAR_TEST_CHECKOUT=1 node tests\/)/gm)].length;
// The localization check builds and starts a fresh Worker for each French case.
const localeCases = [...locale.matchAll(/^ +journey\('/gm)].length;
const checks = new Set([
  'node scripts/contract-docs.mjs check',
  'node node_modules/@runeditrun/rer/edition-authoring/cli.mjs check',
  'pnpm run check',
  'pnpm run typecheck',
  'pnpm run build --site',
]);

function countSanity(args) {
  const [mode, ...selection] = args;
  if (mode === '--clause' && selection.length === 2) return 1;
  const names = mode === '--journey' && selection.length === 1 ? selection : args;
  if (names.some(name => !sanity.some(journey => journey.name === name))) {
    throw Error(`Unknown sanity journey: ${args.join(' ')}`);
  }
  const selected = names.length ? sanity.filter(journey => names.includes(journey.name)) : sanity;
  return selected.reduce((count, journey) => count + journey.steps.length + (journey.name === 'customerLanguageFlow' ? localeCases : 0), 0);
}

function countFlows(env, args) {
  const mode = args[0];
  if (args.length > 1 || (mode && !['--core-only', '--audit-only'].includes(mode))) {
    throw Error(`Unknown flows arguments: ${args.join(' ')}`);
  }
  const shard = env.NECTAR_VERIFY_SHARD;
  const partitions = Number(env.NECTAR_VERIFY_SHARDS ?? 2);
  const coreShard = Number(env.NECTAR_VERIFY_CORE_SHARD ?? 0);
  if (!Number.isInteger(partitions) || partitions < 1 || partitions > isolatedJourneys.length ||
      !Number.isInteger(coreShard) || coreShard < 0 || coreShard >= partitions ||
      (shard !== undefined && (!/^(0|[1-9][0-9]*)$/.test(shard) || Number(shard) >= partitions))) {
    throw Error('Invalid verification shard selection');
  }
  let count = 0;
  if (!mode) {
    count += isolatedJourneys.filter((_, index) => shard === undefined || index % partitions === Number(shard)).length;
    if (shard === undefined && isolatedJourneys.some(({ file }) => file === 'test-mode')) count++;
  }
  if (shard === undefined || Number(shard) === coreShard) {
    // Audit-only runs business setup, the billing audit and the automation audit.
    count += mode === '--audit-only' ? 3 : coreCases;
  }
  return count;
}

// The plan uses simple commands. Require an explicit rule for new runners or
// shell syntax so Verify cannot silently ignore another scheduled test.
function countCommand(command) {
  if (checks.has(command)) return 0;
  if (!/^[\w./:= -]+$/.test(command)) throw Error(`Unsupported Verify command: ${command}`);
  const words = command.trim().split(/ +/);
  const env = {};
  while (/^[A-Z_]+=/.test(words[0])) {
    const [name, value] = words.shift().split('=');
    env[name] = value;
  }
  const [program, entry, ...args] = words;
  if (program === 'node') {
    if (entry === 'tests/nectar/sanity.mjs') return countSanity(args);
    if (entry === 'tests/nectar/flows.mjs') return countFlows(env, args);
    if (entry?.startsWith('tests/') || entry === 'scripts/verify-checkout.mjs') return 1;
  }
  if (program === 'pnpm' && entry === 'run' && args.length === 1) {
    if (args[0] === 'test:flows') return countFlows(env, []) + (env.NECTAR_VERIFY_SHARD === '0' ? 0 : enterpriseCases);
    if (['test:runtime', 'test:journey'].includes(args[0])) return 1;
  }
  throw Error(`Uncounted Verify command: ${command}`);
}

const stripeCommands = [...nightly.matchAll(/^ +(?:- )?run: (node tests\/[^\r\n]+)$/gm)].map(match => match[1]);
const commands = [...plan.push, ...plan.nightly].flatMap(shard => shard.commands).concat(stripeCommands);
const count = commands.reduce((total, command) => total + countCommand(command), 0);
const mode = process.argv.slice(2);
if (mode.length && (mode.length !== 1 || mode[0] !== '--count')) throw Error('Usage: test-budget.mjs [--count]');
if (!mode.length) {
  const budget = JSON.parse(budgetFile);
  if (!Number.isSafeInteger(budget.cap) || budget.cap < 1) throw Error('Invalid Verify test cap');
  if (count > budget.cap) throw Error(`Verify runs ${count} test cases, exceeding the cap of ${budget.cap}`);
  if (count !== budget.count) throw Error(`Verify runs ${count} test cases, but test-budget.json records ${budget.count}`);
}
console.log(`Verify test cases: ${count}`);
