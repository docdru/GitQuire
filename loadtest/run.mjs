import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { serverLogs, settings, stopFake, stopServer } from './lib/env.mjs';
import { scenarios } from './lib/scenarios.mjs';
import { evaluate } from './lib/verdict.mjs';

const { values } = parseArgs({
  options: {
    scenario: { type: 'string', multiple: true },
    hold: { type: 'string', default: process.env.LOADTEST_HOLD_SECONDS ?? '180' },
    repeats: { type: 'string', default: process.env.LOADTEST_REPEATS ?? '1' },
    quick: { type: 'boolean', default: false },
    levels: { type: 'string', default: process.env.LOADTEST_LEVELS?.trim() || undefined },
    out: { type: 'string', default: 'loadtest/results' },
    seed: { type: 'string', default: '1' },
  },
});

const names = values.scenario ?? Object.keys(scenarios);
const baseImage = process.env.LOADTEST_IMAGE_BASE?.trim() ?? '';
const baseEnvText = process.env.LOADTEST_SERVER_ENV_BASE?.trim() ?? '';
const baseEnv = baseEnvText === '' ? undefined : JSON.parse(baseEnvText);
const compare = baseImage !== '' || baseEnv !== undefined;

function imageId(image) {
  if (settings.target !== 'docker') return null;
  try {
    return execFileSync('docker', ['image', 'inspect', image, '--format', '{{.Id}}'], {
      encoding: 'utf8',
    }).trim();
  } catch {
    return null;
  }
}
const hold = Number(values.hold) * 1000;
const repeats = Number(values.repeats);

function machine() {
  const read = (cmd, args) => {
    try {
      return execFileSync(cmd, args, { encoding: 'utf8' }).trim();
    } catch {
      return null;
    }
  };
  let image = null;
  if (settings.target === 'docker')
    image = read('docker', ['image', 'inspect', settings.image, '--format', '{{.Id}}']);
  return {
    target: settings.target,
    limits: { cpus: settings.cpus, memory: settings.memory },
    serverEnv: settings.serverEnv,
    hostCpus: read('nproc', []),
    cpuModel: read('sh', ['-c', "grep -m1 'model name' /proc/cpuinfo | cut -d: -f2"]),
    hostMemory: read('sh', ['-c', "grep MemTotal /proc/meminfo | tr -s ' ' | cut -d' ' -f2"]),
    image,
    commit: process.env.GITHUB_SHA ?? read('git', ['rev-parse', 'HEAD']),
    runner: process.env.RUNNER_NAME ?? null,
  };
}

function show(name, result) {
  const verdict = evaluate(name, result);
  console.log(
    `[loadtest] ${name} ${JSON.stringify(result.level)} -> ${verdict.pass ? 'pass' : `fail: ${verdict.reasons.join('; ')}`}`,
  );
  const { timings, ...rest } = result;
  console.log(`[loadtest] result ${JSON.stringify({ ...rest, memoryCurve: undefined })}`);
  console.log(`[loadtest] timings ${JSON.stringify(timings)}`);
  return verdict;
}

mkdirSync(values.out, { recursive: true });
const startedAt = new Date().toISOString();

for (const name of names) {
  const scenario = scenarios[name];
  if (scenario === undefined) throw new Error(`unknown scenario ${name}`);
  const levels =
    values.levels === undefined ? scenario.levels(values.quick) : JSON.parse(values.levels);
  const runs = [];
  const baseRuns = [];
  const underTest = settings.image;
  const underTestEnv = settings.serverEnv;
  for (let repeat = 0; repeat < repeats; repeat++) {
    const base = compare && repeat % 2 === 0;
    settings.image = base && baseImage !== '' ? baseImage : underTest;
    settings.serverEnv = base && baseEnv !== undefined ? baseEnv : underTestEnv;
    const seed = Number(values.seed) + (compare ? Math.floor(repeat / 2) : repeat);
    const results = [];
    console.log(
      `[loadtest] ${name} repeat ${repeat + 1}/${repeats} image ${base ? 'base' : 'test'} levels ${JSON.stringify(levels)}`,
    );
    try {
      if (scenario.cumulative) {
        await scenario.runAll(levels, { hold, seed, sink: results });
        for (const result of results) show(name, result);
      } else {
        for (const level of levels) {
          const started = Date.now();
          console.log(`[loadtest] ${name} level ${JSON.stringify(level)}`);
          const result = await scenario.run(level, { hold, seed });
          result.wallMs = Date.now() - started;
          results.push(result);
          if (!show(name, result).pass) break;
        }
      }
    } catch (err) {
      console.error(`[loadtest] ${name} failed: ${err.stack ?? err}`);
      console.error(serverLogs(120));
      if (scenario.cumulative) for (const result of results) show(name, result);
      results.push({ error: String(err.message ?? err) });
      await stopServer();
      await stopFake();
    }
    (base ? baseRuns : runs).push(results);
  }
  settings.image = underTest;
  settings.serverEnv = underTestEnv;
  const write = (file, list, image, serverEnv) => {
    writeFileSync(
      file,
      `${JSON.stringify({ scenario: name, title: scenario.title, startedAt, machine: { ...machine(), image, serverEnv }, hold: values.hold, repeats: list.length, runs: list }, null, 2)}\n`,
    );
    console.log(`[loadtest] wrote ${file}`);
  };
  write(join(values.out, `${name}.json`), runs, imageId(underTest), underTestEnv);
  if (compare)
    write(
      join(values.out, `${name}-baseline.json`),
      baseRuns,
      imageId(baseImage === '' ? underTest : baseImage),
      baseEnv ?? underTestEnv,
    );
}
