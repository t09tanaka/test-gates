import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  cleanup,
  GATE_SOURCE,
  gateEntry,
  project,
  report,
  repoRoot,
  SPEC_SOURCE,
  testGates,
  validProject,
  write,
} from './helpers';

afterAll(cleanup);

const violationsOf = (stderr: string) =>
  stderr
    .split('\n')
    .filter((line) => line.startsWith('  - '))
    .map((line) => line.slice(4));

describe('test-gates (general)', () => {
  it('prints the version of package.json', () => {
    const { version } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    expect(testGates(['--version'])).toEqual({ status: 0, stdout: `${version}\n`, stderr: '' });
  });

  it('prints help that lists every command', () => {
    const result = testGates(['--help']);
    expect(result.status).toBe(0);
    for (const command of ['check', 'mutation', 'mutation-result', 'selfcheck', 'lcov', 'doctor']) {
      expect(result.stdout).toMatch(new RegExp(`^  ${command}\\b`, 'm'));
    }
    // The tracefile can come from settings.lcov.file, so the option is shown as optional.
    expect(result.stdout).toContain('  lcov [--file <lcov.info>]  ');
  });

  it.each([
    [[], 'test-gates: no command given'],
    [['frobnicate'], 'test-gates: unknown command: frobnicate'],
    [['check', '--bogus'], 'test-gates: unknown argument for check: --bogus'],
  ])('exits 2 with usage for %j', (args, message) => {
    const result = testGates(args);
    expect(result.status).toBe(2);
    expect(result.stderr.split('\n')[0]).toBe(message);
    expect(result.stderr).toContain('Usage: test-gates <command>');
  });

  it('exits 2 when test-gates.json is missing', () => {
    const dir = project({ 'README.md': 'x' });
    const result = testGates(['check', '--dir', dir]);
    expect(result).toEqual({
      status: 2,
      stdout: '',
      stderr: `test-gates: test-gates.json not found in ${dir}\n`,
    });
  });

  it('exits 2 when test-gates.json is not valid JSON', () => {
    const dir = project({ 'test-gates.json': '{ "gates": [' });
    const result = testGates(['check'], { cwd: dir });
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/^test-gates: test-gates\.json is not valid JSON: /);
  });

  it.each(['check', 'mutation-result', 'selfcheck', 'lcov', 'mutation'])(
    'exits 2 from %s when a setting is misspelled',
    (command) => {
      const dir = validProject({}, { settings: { specSuffix: '.spec.ts' } });
      const result = testGates([command, '--dir', dir]);
      expect(result.status).toBe(2);
      expect(result.stderr).toBe(
        'test-gates: test-gates.json: settings: unknown key "specSuffix"\n'
      );
    }
  );
});

describe('test-gates check', () => {
  it('passes a valid project', () => {
    const dir = validProject(
      { 'src/admin.guard.ts': '@Injectable()\nexport class AdminGuard {}\n' },
      { candidates: [{ path: 'src/admin.guard.ts', decides: 'admin role', blocker: 'decorators' }] }
    );
    expect(testGates(['check', '--dir', dir])).toEqual({
      status: 0,
      stdout: 'test-gates check: OK (1 gate(s), 1 candidate(s))\n',
      stderr: '',
    });
  });

  it('uses the current directory by default', () => {
    expect(testGates(['check'], { cwd: validProject() }).status).toBe(0);
  });

  it('reports every violation at once, as file:line: reason, and exits 1', () => {
    const dir = project({
      'test-gates.json': {
        gates: [
          gateEntry,
          { path: 'src/guard.ts', decides: 'd', impact: 'i' },
          { path: 'src/nospec.ts', decides: 'd', impact: 'i' },
          { path: 'src/missing.ts', decides: 'd', impact: 'i' },
          { path: 'src/View.tsx', decides: 'd', impact: 'i' },
          { path: 'src/age.spec.ts', decides: 'd', impact: 'i' },
          { path: '../outside.ts', decides: 'd', impact: 'i' },
          { path: 'src/style.css', decides: 'd', impact: 'i' },
          { path: 'src/noimpact.ts', decides: 'd' },
          gateEntry,
        ],
        candidates: [
          { path: 'src/guard.ts', decides: 'd', blocker: 'b' },
          { path: 'src/gone.ts', decides: 'd', blocker: 'b' },
        ],
      },
      'src/age.ts':
        'export const isAdult = (age: number) => age >= 18; // Stryker disable next-line all\n',
      'src/age.spec.ts': [
        "import { isAdult } from './age';",
        "jest.mock('./age');",
        '/* istanbul ignore next */',
        "it.skip('x', () => {});",
        "describe.only('y', () => {});",
        "xit('z', () => {});",
        "it.todo('later');",
      ].join('\n'),
      'src/guard.ts': [
        "import { Injectable } from '@nestjs/common';",
        "import { PrismaClient } from '@prisma/client';",
        '',
        '@Injectable()',
        'export class Guard {',
        '  /* c8 ignore next */',
        '}',
      ].join('\n'),
      'src/guard.spec.ts': "it('x', () => {});\n",
      'src/nospec.ts': 'export const a = 1;\n',
      'src/noimpact.ts': 'export const a = 1;\n',
      'src/noimpact.test.ts': "it('x', () => {});\n",
      'src/View.tsx': 'export const View = () => null;\n',
      'src/View.spec.tsx': "it('x', () => {});\n",
      'src/style.css': '',
    });
    const result = testGates(['check', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.split('\n')[0]).toBe('test-gates check: 21 violation(s)');
    expect(violationsOf(result.stderr)).toEqual([
      'test-gates.json: src/noimpact.ts: "impact" is missing in gates',
      'test-gates.json: src/age.ts: listed twice in gates',
      'test-gates.json: src/guard.ts: listed in both gates and candidates',
      'src/age.ts:1: Stryker comment (disable / restore). Allow an equivalent mutant in test-gates.json (equivalentMutants) instead',
      'src/age.spec.ts:2: mocks the module under test ("./age")',
      'src/age.spec.ts:3: coverage ignore directive',
      'src/age.spec.ts:4: .skip / .only / .todo (a skipped or focused test)',
      'src/age.spec.ts:5: .skip / .only / .todo (a skipped or focused test)',
      'src/age.spec.ts:6: xit / xtest / xdescribe / fit / fdescribe (a skipped or focused test)',
      'src/age.spec.ts:7: .skip / .only / .todo (a skipped or focused test)',
      'src/guard.ts:1: runtime import of "@nestjs/common" (NestJS runtime (DI, decorators))',
      'src/guard.ts:2: runtime use of PrismaClient from "@prisma/client" (connects to the database)',
      'src/guard.ts:4: decorator found (not a pure module). Move the file to candidates',
      'src/guard.ts:6: coverage ignore directive',
      'src/nospec.ts: spec not found (looked for src/nospec.spec.ts, src/nospec.test.ts; the check is case-sensitive)',
      'src/missing.ts: file not found (the check is case-sensitive)',
      'src/View.tsx: a gate must be one of .ts / .mts / .cts / .js / .mjs / .cjs (settings.gateExtensions)',
      'src/age.spec.ts: a spec cannot be a gate',
      'test-gates.json: ../outside.ts: write the path relative to the subproject, with "/" and without ".."',
      'src/style.css: a gate must be one of .ts / .mts / .cts / .js / .mjs / .cjs (settings.gateExtensions)',
      'test-gates.json: src/gone.ts: candidate not found. Remove it, or fix the path',
    ]);
  });

  it('distinguishes upper and lower case in the gate and the spec', () => {
    // On macOS / Windows these files "exist" under either spelling; on Linux they do not.
    const dir = project({
      'test-gates.json': {
        gates: [
          { path: 'src/Basket.ts', decides: 'd', impact: 'i' },
          { path: 'src/rate.ts', decides: 'd', impact: 'i' },
          { path: 'SRC/tax.ts', decides: 'd', impact: 'i' },
        ],
        candidates: [],
      },
      'src/basket.ts': 'export const a = 1;\n',
      'src/basket.spec.ts': "it('x', () => {});\n",
      'src/rate.ts': 'export const a = 1;\n',
      'src/Rate.spec.ts': "it('x', () => {});\n",
      'src/tax.ts': 'export const a = 1;\n',
      'src/tax.spec.ts': "it('x', () => {});\n",
    });
    const result = testGates(['check', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(violationsOf(result.stderr)).toEqual([
      'src/Basket.ts: file not found (the check is case-sensitive)',
      'src/rate.ts: spec not found (looked for src/rate.spec.ts, src/rate.test.ts; the check is case-sensitive)',
      'SRC/tax.ts: file not found (the check is case-sensitive)',
    ]);
  });

  it('rejects a gate with both a .spec and a .test file', () => {
    const dir = validProject({ 'src/age.test.ts': "it('x', () => {});\n" });
    const result = testGates(['check', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(violationsOf(result.stderr)).toEqual([
      'src/age.ts: more than one spec (src/age.spec.ts, src/age.test.ts). Keep one, or narrow settings.spec.suffixes',
    ]);
    write(dir, {
      'test-gates.json': {
        gates: [gateEntry],
        candidates: [],
        settings: { spec: { suffixes: ['.spec.ts'] } },
      },
    });
    expect(testGates(['check', '--dir', dir]).status).toBe(0);
  });

  it('finds a spec in another directory through settings.spec.rewrite', () => {
    const dir = project({
      'test-gates.json': {
        gates: [{ path: 'app/utils/basket.ts', decides: 'd', impact: 'i' }],
        candidates: [],
        settings: {
          spec: { suffixes: ['.spec.ts'], rewrite: [{ from: '^app/', to: 'tests/' }] },
          importAliases: [{ prefix: '~/', target: 'app/' }],
        },
      },
      'app/utils/basket.ts': 'export const a = 1;\n',
      'tests/utils/basket.spec.ts': "vi.mock('~/utils/basket');\nit('x', () => {});\n",
    });
    const result = testGates(['check', '--dir', dir]);
    expect(violationsOf(result.stderr)).toEqual([
      'tests/utils/basket.spec.ts:1: mocks the module under test ("~/utils/basket")',
    ]);
  });

  it('reports a broken allow list', () => {
    const dir = validProject(
      {},
      {
        gates: [
          {
            ...gateEntry,
            equivalentMutants: [
              { mutator: 'EqualityOperator', original: 'age >= 18', replacement: 'age > 18' },
              { mutator: 'X', original: 'a', replacement: 'b', reason: 'r', occurrence: 0 },
            ],
          },
        ],
      }
    );
    const result = testGates(['check', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(violationsOf(result.stderr)).toEqual([
      'test-gates.json: src/age.ts: equivalentMutants[0]: "reason" is missing (say why the mutant cannot be observed)',
      'test-gates.json: src/age.ts: equivalentMutants[1]: "occurrence" must be an integer >= 1',
    ]);
  });

  it('reports an empty gate list', () => {
    const dir = project({ 'test-gates.json': { gates: [], candidates: [] } });
    const result = testGates(['check', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(violationsOf(result.stderr)).toEqual([
      'test-gates.json: gates is empty. A project with nothing to gate should not have this file',
    ]);
  });

  it('accepts a directory as a candidate, but not a missing one', () => {
    const dir = validProject(
      { 'src/services/a.ts': '' },
      {
        candidates: [
          { path: 'src/services', decides: 'd', blocker: 'b' },
          { path: 'src/Services', decides: 'd', blocker: 'b' },
        ],
      }
    );
    expect(violationsOf(testGates(['check', '--dir', dir]).stderr)).toEqual([
      'test-gates.json: src/Services: candidate not found. Remove it, or fix the path',
    ]);
  });

  it('rejects a Stryker config that takes mutants out of the evaluation', () => {
    const dir = validProject({
      'stryker.gates.config.mjs':
        "export default {\n  testRunner: 'jest',\n  mutator: { excludedMutations: ['StringLiteral'] },\n};\n",
    });
    const result = testGates(['check', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(violationsOf(result.stderr)).toEqual([
      'stryker.gates.config.mjs:3: excludedMutations takes mutants out of the evaluation. Allow equivalent mutants one by one in test-gates.json instead',
    ]);
  });

  it('reports a configured Stryker config that does not exist', () => {
    const dir = validProject({}, { settings: { stryker: { configFile: 'stryker.conf.mjs' } } });
    expect(violationsOf(testGates(['check', '--dir', dir]).stderr)).toEqual([
      'stryker.conf.mjs: Stryker config not found',
    ]);
  });

  it('applies project rules from settings', () => {
    const dir = project({
      'test-gates.json': {
        gates: [{ path: 'src/courier.service.ts', decides: 'd', impact: 'i' }],
        candidates: [],
        settings: {
          impureImports: {
            add: [{ pattern: '(^|/)repository(/|$)', reason: 'DB layer' }],
            allow: ['^express$'],
          },
          impurePaths: { add: [{ pattern: '\\.service\\.ts$', reason: 'NestJS class file' }] },
          forbiddenSource: { add: [{ pattern: 'Math\\.random', reason: 'not deterministic' }] },
        },
      },
      'src/courier.service.ts': [
        "import { Response } from 'express';",
        "import { find } from './repository/user';",
        'export const id = Math.random();',
      ].join('\n'),
      'src/courier.service.spec.ts': "it('x', () => {});\n",
    });
    expect(violationsOf(testGates(['check', '--dir', dir]).stderr)).toEqual([
      'src/courier.service.ts: cannot be a gate (NestJS class file). Move it to candidates',
      'src/courier.service.ts:2: runtime import of "./repository/user" (DB layer)',
      'src/courier.service.ts:3: not deterministic',
    ]);
  });
});

describe('test-gates mutation-result', () => {
  const allowance = {
    mutator: 'EqualityOperator',
    original: 'age >= 18',
    replacement: 'age > 18',
    reason: 'documented reason',
  };

  it('passes when every mutant is detected, and prints the real numbers', () => {
    const dir = validProject(
      { 'reports/mutation/mutation.json': report('Killed', 'Timeout') },
      { settings: { mutation: { maxTimeouts: 1 } } }
    );
    expect(testGates(['mutation-result', '--dir', dir])).toEqual({
      status: 0,
      stdout:
        'test-gates mutation: OK (mutants 2 / detected 2 (timeout 1) / allowed equivalent 0 / not evaluable 0 / unallowed survivors 0)\n',
      stderr: '',
    });
  });

  it('fails on survivors and prints each with a ready-to-paste allowance', () => {
    const dir = validProject({
      'reports/mutation/mutation.json': report('Survived', 'NoCoverage'),
    });
    const result = testGates(['mutation-result', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    const lines = result.stderr.split('\n');
    expect(lines[0]).toBe('test-gates mutation: 2 surviving mutant(s) not in the allow list');
    expect(violationsOf(result.stderr)).toEqual([
      'src/age.ts:1:41 / EqualityOperator / age >= 18 → age > 18 / occurrence 1 of 2 (Survived)',
      'src/age.ts:2:42 / EqualityOperator / age >= 18 → age > 18 / occurrence 2 of 2 (NoCoverage)',
    ]);
    const snippets = lines.filter((line) => line.startsWith('    {'));
    expect(snippets.map((line) => JSON.parse(line.trim().replace(/,$/, '')))).toEqual([
      {
        mutator: 'EqualityOperator',
        original: 'age >= 18',
        replacement: 'age > 18',
        occurrence: 1,
        reason: '',
      },
      {
        mutator: 'EqualityOperator',
        original: 'age >= 18',
        replacement: 'age > 18',
        occurrence: 2,
        reason: '',
      },
    ]);
    expect(lines.at(-2)).toBe(
      'test-gates mutation: FAILED (mutants 2 / detected 0 (timeout 0) / allowed equivalent 0 / not evaluable 0 / unallowed survivors 2)'
    );
  });

  it('passes survivors that the allow list covers one by one', () => {
    const dir = validProject(
      { 'reports/mutation/mutation.json': report('Survived', 'Killed') },
      { gates: [{ ...gateEntry, equivalentMutants: [{ ...allowance, occurrence: 1 }] }] }
    );
    const result = testGates(['mutation-result', '--dir', dir]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      'test-gates mutation: OK (mutants 2 / detected 1 (timeout 0) / allowed equivalent 1 / not evaluable 0 / unallowed survivors 0)\n'
    );
  });

  it('fails on an allowance without occurrence when the mutant exists twice', () => {
    const dir = validProject(
      { 'reports/mutation/mutation.json': report('Survived', 'Killed') },
      { gates: [{ ...gateEntry, equivalentMutants: [allowance] }] }
    );
    const result = testGates(['mutation-result', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'matches 2 mutants in the file. Add "occurrence" (1-based) to pick one'
    );
  });

  it('fails on a stale allowance', () => {
    const dir = validProject(
      { 'reports/mutation/mutation.json': report('Killed', 'Killed') },
      { gates: [{ ...gateEntry, equivalentMutants: [{ ...allowance, occurrence: 2 }] }] }
    );
    const result = testGates(['mutation-result', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(violationsOf(result.stderr)).toEqual([
      'test-gates.json: src/age.ts: equivalentMutants[0] (EqualityOperator / age >= 18 → age > 18 / occurrence 2): stale allowance (the mutant is now Killed). Remove it',
    ]);
  });

  it('fails when the report is missing', () => {
    const result = testGates(['mutation-result', '--dir', validProject()]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /^test-gates mutation: cannot read the Stryker JSON report reports\/mutation\/mutation\.json \(/
    );
  });

  it('fails when the report was made from an older version of the gate', () => {
    const dir = validProject({ 'reports/mutation/mutation.json': report('Killed', 'Killed') });
    fs.appendFileSync(path.join(dir, 'src/age.ts'), 'export const added = 1;\n');
    const result = testGates(['mutation-result', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(violationsOf(result.stderr)[0]).toBe(
      'src/age.ts: the report was made from a different version of this file. Run Stryker again'
    );
  });

  it('reads the report from settings.stryker.reportFile, and --report overrides it', () => {
    const dir = validProject(
      {
        'out/gates.json': report('Killed', 'Killed'),
        'other.json': report('Survived', 'Killed'),
      },
      { settings: { stryker: { reportFile: 'out/gates.json' } } }
    );
    expect(testGates(['mutation-result', '--dir', dir]).status).toBe(0);
    expect(testGates(['mutation-result', '--dir', dir, '--report', 'other.json']).status).toBe(1);
  });
});

describe('test-gates mutation-result: timeouts', () => {
  const loop = {
    mutator: 'EqualityOperator',
    original: 'age >= 18',
    replacement: 'age > 18',
    reason: 'the loop never ends',
  };
  const withTimeouts = (gateExtra: object, settings?: object) =>
    validProject(
      { 'reports/mutation/mutation.json': report('Timeout', 'Timeout') },
      { gates: [{ ...gateEntry, ...gateExtra }], ...(settings ? { settings } : {}) }
    );

  it('fails on any timeout when settings.mutation.maxTimeouts is not set', () => {
    const result = testGates(['mutation-result', '--dir', withTimeouts({})]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.split('\n')[0]).toBe(
      'test-gates mutation: 2 mutant(s) timed out (settings.mutation.maxTimeouts: 0)'
    );
    expect(result.stderr).toContain(
      '(settings.mutation.maxTimeouts raises the limit for the whole project):'
    );
  });

  it('fails above settings.mutation.maxTimeouts and lists every timeout', () => {
    const dir = withTimeouts({}, { mutation: { maxTimeouts: 1 } });
    const result = testGates(['mutation-result', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    const lines = result.stderr.split('\n');
    expect(lines[0]).toBe(
      'test-gates mutation: 2 mutant(s) timed out (settings.mutation.maxTimeouts: 1)'
    );
    expect(lines.slice(1, 3)).toEqual([
      '  - src/age.ts:1:41 / EqualityOperator / age >= 18 → age > 18 / occurrence 1 of 2 (Timeout)',
      '  - src/age.ts:2:42 / EqualityOperator / age >= 18 → age > 18 / occurrence 2 of 2 (Timeout)',
    ]);
    expect(result.stderr).toContain('(--concurrency 1) before it fails; these were not run again.');
    expect(result.stderr).toContain(
      '    src/age.ts: {"mutator":"EqualityOperator","original":"age >= 18","replacement":"age > 18","occurrence":2,"reason":""}'
    );
    expect(violationsOf(result.stderr).at(-1)).toBe(
      'test-gates.json: 2 mutant(s) timed out outside expectedTimeouts; settings.mutation.maxTimeouts allows 1'
    );
    expect(lines.at(-2)).toBe(
      'test-gates mutation: FAILED (mutants 2 / detected 2 (timeout 2) / allowed equivalent 0 / not evaluable 0 / unallowed survivors 0)'
    );
  });

  it('passes at the limit', () => {
    const dir = withTimeouts({}, { mutation: { maxTimeouts: 2 } });
    expect(testGates(['mutation-result', '--dir', dir]).status).toBe(0);
  });

  it('does not count expectedTimeouts against the limit', () => {
    const dir = withTimeouts(
      {
        expectedTimeouts: [
          { ...loop, occurrence: 1 },
          { ...loop, occurrence: 2 },
        ],
      },
      { mutation: { maxTimeouts: 0 } }
    );
    expect(testGates(['mutation-result', '--dir', dir])).toEqual({
      status: 0,
      stdout:
        'test-gates mutation: OK (mutants 2 / detected 2 (timeout 2) / allowed equivalent 0 / not evaluable 0 / unallowed survivors 0)\n',
      stderr: '',
    });
  });

  it('reports a malformed expectedTimeouts entry from check as well', () => {
    const dir = withTimeouts({
      expectedTimeouts: [{ mutator: 'X', original: 'a', replacement: 'b' }],
    });
    expect(violationsOf(testGates(['check', '--dir', dir]).stderr)).toEqual([
      'test-gates.json: src/age.ts: expectedTimeouts[0]: "reason" is missing (say why the mutant cannot be observed)',
    ]);
  });
});

describe('test-gates check: allowlist mode and the Vitest coverage provider', () => {
  it('applies the allowlist only when settings.imports.mode asks for it', () => {
    const files = {
      'src/age.ts':
        "import dayjs from 'dayjs';\nimport Decimal from 'decimal.js';\nexport const a = 1;\n",
    };
    expect(testGates(['check', '--dir', validProject(files)]).status).toBe(0);
    const dir = validProject(files, {
      settings: { imports: { mode: 'allowlist', allow: ['decimal.js'] } },
    });
    const result = testGates(['check', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(violationsOf(result.stderr)).toEqual([
      'src/age.ts:1: runtime import of "dayjs" is not in settings.imports.allow (allowlist mode allows relative imports, import aliases and listed packages only)',
    ]);
  });

  it('does not take a directory next to the subproject for one inside it', () => {
    // From src/age.ts, `../../shared/rate` is outside the subproject; `../shared/rate` is inside.
    const files = (specifier: string) => ({
      'src/age.ts': `import { rate } from '${specifier}';\n${GATE_SOURCE}`,
      'src/age.spec.ts': `vi.mock('../../src/age');\n${SPEC_SOURCE}`,
      'shared/rate.ts': 'export const rate = 1;\n',
    });
    const manifest = {
      settings: {
        impurePaths: { add: [{ pattern: '^shared/', reason: 'shared services' }] },
        imports: { mode: 'allowlist', allow: [] },
      },
    };
    expect(
      testGates(['check', '--dir', validProject(files('../../shared/rate'), manifest)])
    ).toEqual({
      status: 0,
      stdout: 'test-gates check: OK (1 gate(s), 0 candidate(s))\n',
      stderr: '',
    });
    const inside = testGates(['check', '--dir', validProject(files('../shared/rate'), manifest)]);
    expect(violationsOf(inside.stderr)).toEqual([
      'src/age.ts:1: runtime import of "../shared/rate" (shared services)',
    ]);
  });

  it('fails on the v8 provider with Vitest 3', () => {
    const dir = validProject({
      'vitest.gates.config.ts': 'export default createVitestGatesConfig({});\n',
      'node_modules/vitest/package.json': { name: 'vitest', version: '3.2.7' },
    });
    const result = testGates(['check', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    const violations = violationsOf(result.stderr);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(
      /^vitest\.gates\.config\.ts: Vitest 3\.2\.7 with the v8 coverage provider does not count/
    );
  });

  it.each([
    ['Vitest 4', '4.1.11', 'export default createVitestGatesConfig({});\n'],
    [
      'the istanbul provider',
      '3.2.7',
      "export default createVitestGatesConfig({ coverageProvider: 'istanbul' });\n",
    ],
  ])('passes with %s', (_name, version, config) => {
    const dir = validProject({
      'vitest.gates.config.ts': config,
      'node_modules/vitest/package.json': { name: 'vitest', version },
    });
    expect(testGates(['check', '--dir', dir])).toEqual({
      status: 0,
      stdout: 'test-gates check: OK (1 gate(s), 0 candidate(s))\n',
      stderr: '',
    });
  });

  it('says nothing for a Jest project or when Vitest is not installed', () => {
    expect(testGates(['check', '--dir', validProject({ 'jest.gates.config.js': '' })]).stderr).toBe(
      ''
    );
    // The fixture lives outside this repository, so no Vitest is found above it either.
    expect(
      testGates(['check', '--dir', validProject({ 'vitest.gates.config.mts': '' })]).stderr
    ).toBe('');
  });
});

describe('test-gates mutation', () => {
  // A stand-in for node_modules/.bin/stryker: records its arguments, then behaves as told.
  const fakeStryker = (body: string) =>
    `#!/usr/bin/env node\nconst fs = require('node:fs');\nfs.writeFileSync('stryker-args.json', JSON.stringify(process.argv.slice(2)));\n${body}\n`;
  const writeReport = (first: string, second: string) =>
    `fs.mkdirSync('reports/mutation', { recursive: true });\nfs.writeFileSync('reports/mutation/mutation.json', ${JSON.stringify(JSON.stringify(report(first, second)))});`;

  function withStryker(body: string, extra: Record<string, string | object> = {}): string {
    const dir = validProject({
      'stryker.gates.config.mjs': 'export default {};\n',
      'node_modules/.bin/stryker': fakeStryker(body),
      ...extra,
    });
    fs.chmodSync(path.join(dir, 'node_modules/.bin/stryker'), 0o755);
    return dir;
  }
  const strykerArgs = (dir: string) =>
    JSON.parse(fs.readFileSync(path.join(dir, 'stryker-args.json'), 'utf8'));

  it('runs the local Stryker with the gates config, then judges the report', () => {
    const dir = withStryker(writeReport('Killed', 'Killed'));
    const result = testGates(['mutation', '--dir', dir]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      'test-gates mutation: OK (mutants 2 / detected 2 (timeout 0) /'
    );
    expect(strykerArgs(dir)).toEqual(['run', 'stryker.gates.config.mjs']);
  });

  it('hands extra arguments to Stryker only, as npm passes them', () => {
    // `npm run test:gates:mutation -- --force --concurrency 1` arrives without the "--".
    const dir = withStryker(writeReport('Killed', 'Killed'));
    expect(testGates(['mutation', '--force', '--concurrency', '1'], { cwd: dir }).status).toBe(0);
    expect(strykerArgs(dir)).toEqual([
      'run',
      'stryker.gates.config.mjs',
      '--force',
      '--concurrency',
      '1',
    ]);
    expect(testGates(['mutation', '--', '--force'], { cwd: dir }).status).toBe(0);
    expect(strykerArgs(dir)).toEqual(['run', 'stryker.gates.config.mjs', '--force']);
  });

  it('fails when the judged report has a survivor', () => {
    const dir = withStryker(writeReport('Survived', 'Killed'));
    const result = testGates(['mutation', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('1 surviving mutant(s) not in the allow list');
  });

  it('exits 1 without judging when Stryker fails', () => {
    const dir = withStryker(`${writeReport('Killed', 'Killed')}\nprocess.exit(3);`);
    const result = testGates(['mutation', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      'test-gates mutation: Stryker failed (exit 3). The result was not judged\n'
    );
    expect(result.stdout).not.toContain('OK');
  });

  it('removes only the JSON report before the run, not the Stryker incremental file', () => {
    const dir = withStryker(writeReport('Killed', 'Killed'), {
      'reports/mutation/mutation.json': report('Survived', 'Survived'),
      'reports/stryker-incremental.json': '{"keep":true}',
    });
    expect(testGates(['mutation', '--dir', dir]).status).toBe(0);
    expect(fs.readFileSync(path.join(dir, 'reports/stryker-incremental.json'), 'utf8')).toBe(
      '{"keep":true}'
    );
  });

  it('does not judge a report left over from an earlier run', () => {
    const dir = withStryker('', { 'reports/mutation/mutation.json': report('Killed', 'Killed') });
    const result = testGates(['mutation', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('cannot read the Stryker JSON report');
  });

  describe('timeouts outside expectedTimeouts', () => {
    // The first run times out on both comparisons; the run again (one at a time) gives `again`,
    // or exits with `exit`.
    const RETRIED = "process.argv.includes('--mutate')";
    const timingOut = (again: [string, string], exit = 0) =>
      withStryker(
        `fs.appendFileSync('stryker-calls.txt', JSON.stringify(process.argv.slice(2)) + '\\n');\n` +
          `if (${RETRIED}) {\n${exit === 0 ? writeReport(...again) : `process.exit(${exit});`}\n} else {\n${writeReport('Timeout', 'Timeout')}\n}`
      );
    const calls = (dir: string) =>
      fs
        .readFileSync(path.join(dir, 'stryker-calls.txt'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as string[]);
    const RANGES = 'src/age.ts:1:40-1:50,src/age.ts:2:41-2:51';
    const BEFORE =
      'test-gates mutation: 2 mutant(s) timed out outside expectedTimeouts, running them again one at a time (--concurrency 1)';

    it('runs them again once, one at a time, and judges their new results', () => {
      const dir = timingOut(['Killed', 'Killed']);
      const result = testGates(['mutation', '--dir', dir, '--', '--concurrency', '4']);
      expect(result.status).toBe(0);
      expect(result.stdout.split('\n')).toEqual([
        BEFORE,
        'test-gates mutation: 2 mutant(s) that timed out were run again one at a time (--concurrency 1): 2 Killed',
        'test-gates mutation: OK (mutants 2 / detected 2 (timeout 0) / allowed equivalent 0 / not evaluable 0 / unallowed survivors 0)',
        '',
      ]);
      // The arguments of the project come first: the ones of the run again win.
      expect(calls(dir)).toEqual([
        ['run', 'stryker.gates.config.mjs', '--concurrency', '4'],
        [
          'run',
          'stryker.gates.config.mjs',
          '--concurrency',
          '4',
          '--mutate',
          RANGES,
          '--concurrency',
          '1',
          '--force',
        ],
      ]);
      // `mutation-result` judges what the run again gave as well.
      expect(testGates(['mutation-result', '--dir', dir]).status).toBe(0);
    });

    it('judges a mutant that survives the run again as a survivor', () => {
      const result = testGates(['mutation', '--dir', timingOut(['Survived', 'Killed'])]);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('(--concurrency 1): 1 Killed, 1 Survived');
      expect(result.stderr).toContain('1 surviving mutant(s) not in the allow list');
      expect(result.stderr).not.toContain('timed out');
    });

    it('fails as before when they time out again', () => {
      const result = testGates(['mutation', '--dir', timingOut(['Timeout', 'Killed'])]);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('(--concurrency 1): 1 Killed, 1 Timeout');
      expect(result.stderr).toContain(
        'test-gates mutation: 1 mutant(s) timed out (settings.mutation.maxTimeouts: 0)'
      );
      expect(result.stderr).toContain(
        'They timed out again when they were run one at a time (--concurrency 1), so they'
      );
      expect(result.stderr).not.toContain('these were not run again');
    });

    it('does not say that a timeout the run again does not report timed out again', () => {
      const dir = withStryker(
        `if (process.argv.includes('--mutate')) {\n${writeReport('Timeout', 'Killed')}\n` +
          `const written = JSON.parse(fs.readFileSync('reports/mutation/mutation.json', 'utf8'));\n` +
          `written.files['src/age.ts'].mutants.pop();\n` +
          `fs.writeFileSync('reports/mutation/mutation.json', JSON.stringify(written));\n` +
          `} else {\n${writeReport('Timeout', 'Timeout')}\n}`
      );
      const result = testGates(['mutation', '--dir', dir]);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('1 Timeout, 1 not in the report (still Timeout)');
      expect(result.stderr).toContain(
        '1 of them timed out again when they were run one at a time (--concurrency 1).\n' +
          '1 of them were not in the report of the run again (--concurrency 1),\n' +
          'so they keep the timeout of the first run. Look at each mutant first. Only for a\n'
      );
      expect(result.stderr).not.toContain('They timed out again');
      // none of them in the report of the run again
      const none = withStryker(
        `if (process.argv.includes('--mutate')) {\n${writeReport('Timeout', 'Killed')}\n` +
          `const written = JSON.parse(fs.readFileSync('reports/mutation/mutation.json', 'utf8'));\n` +
          `written.files['src/age.ts'].mutants = [];\n` +
          `fs.writeFileSync('reports/mutation/mutation.json', JSON.stringify(written));\n` +
          `} else {\n${writeReport('Timeout', 'Timeout')}\n}`
      );
      const missing = testGates(['mutation', '--dir', none]);
      expect(missing.stderr).toContain('(settings.mutation.maxTimeouts: 0)');
      expect(missing.stderr).not.toContain('timed out again');
      expect(missing.stderr).toContain('2 of them were not in the report of the run again');
    });

    it('runs nothing again while the timeouts stay within settings.mutation.maxTimeouts', () => {
      const within = timingOut(['Killed', 'Killed']);
      write(within, {
        'test-gates.json': {
          gates: [gateEntry],
          candidates: [],
          settings: { mutation: { maxTimeouts: 2 } },
        },
      });
      const result = testGates(['mutation', '--dir', within]);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('(timeout 2)');
      expect(result.stdout).not.toContain('again');
      expect(calls(within)).toHaveLength(1);
      // One more than allowed: they are run again.
      write(within, {
        'test-gates.json': {
          gates: [gateEntry],
          candidates: [],
          settings: { mutation: { maxTimeouts: 1 } },
        },
      });
      fs.rmSync(path.join(within, 'stryker-calls.txt'));
      const over = testGates(['mutation', '--dir', within]);
      expect(over.stdout).toContain(BEFORE);
      expect(over.status).toBe(0);
      expect(calls(within)).toHaveLength(2);
    });

    it('judges the first run when the run again fails', () => {
      const dir = timingOut(['Killed', 'Killed'], 3);
      const result = testGates(['mutation', '--dir', dir]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        'test-gates mutation: running the timed-out mutants again failed (exit 3). The first run is judged'
      );
      expect(result.stderr).toContain('2 mutant(s) timed out (settings.mutation.maxTimeouts: 0)');
      expect(result.stderr).toContain(
        'can time out instead. They were run again one at a time (--concurrency 1), but that\n' +
          'run gave no result (see above), so these are those of the first run. Only for a\n'
      );
      expect(result.stderr).not.toContain('these were not run again');
      expect(calls(dir)).toHaveLength(2);
    });

    it('judges the first run when the run again writes no report', () => {
      const dir = withStryker(
        `if (!process.argv.includes('--mutate')) {\n${writeReport('Timeout', 'Killed')}\n}`
      );
      const result = testGates(['mutation', '--dir', dir]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        'test-gates mutation: running the timed-out mutants again failed (no report). The first run is judged'
      );
      expect(result.stderr).toContain('1 mutant(s) timed out (settings.mutation.maxTimeouts: 0)');
    });

    it('runs nothing again for the timeouts that expectedTimeouts lists, or when there are none', () => {
      const dir = withStryker(
        `fs.appendFileSync('stryker-calls.txt', 'x\\n');\n${writeReport('Timeout', 'Killed')}`,
        {
          'test-gates.json': {
            gates: [
              {
                ...gateEntry,
                expectedTimeouts: [
                  {
                    mutator: 'EqualityOperator',
                    original: 'age >= 18',
                    replacement: 'age > 18',
                    occurrence: 1,
                    reason: 'the loop never ends',
                  },
                ],
              },
            ],
            candidates: [],
          },
        }
      );
      const result = testGates(['mutation', '--dir', dir]);
      expect(result.status).toBe(0);
      expect(result.stdout).not.toContain('again');
      expect(fs.readFileSync(path.join(dir, 'stryker-calls.txt'), 'utf8')).toBe('x\n');
    });
  });

  it('uses settings.stryker.configFile', () => {
    const dir = withStryker(writeReport('Killed', 'Killed'), {
      'conf/stryker.mjs': 'export default {};\n',
      'test-gates.json': {
        gates: [gateEntry],
        candidates: [],
        settings: { stryker: { configFile: 'conf/stryker.mjs' } },
      },
    });
    expect(testGates(['mutation', '--dir', dir]).status).toBe(0);
    expect(strykerArgs(dir)).toEqual(['run', 'conf/stryker.mjs']);
  });

  describe('with --gate', () => {
    // Two gates, and a report that holds results for both: fresh ones for the gate that was
    // run, and for the other what Stryker takes over from its incremental file.
    const both = (age: string, fee: string) => {
      const files = (status: string) =>
        (report(status, status) as { files: Record<string, object> }).files;
      return {
        ...report(age, age),
        files: { ...files(age), 'src/fee.ts': files(fee)['src/age.ts'] },
      };
    };
    const twoGates = (age: string, fee: string) =>
      withStryker(
        `fs.mkdirSync('reports/mutation', { recursive: true });\nfs.writeFileSync('reports/mutation/mutation.json', ${JSON.stringify(JSON.stringify(both(age, fee)))});`,
        {
          'src/fee.ts': GATE_SOURCE,
          'src/fee.spec.ts': SPEC_SOURCE,
          'test-gates.json': {
            gates: [gateEntry, { ...gateEntry, path: 'src/fee.ts' }],
            candidates: [],
          },
        }
      );
    const CAVEAT = (judged: number) =>
      `. Only ${judged} of 2 gate(s) were run and judged (--gate), and a change in one gate can make a mutant of another survive: run without --gate for the final check\n`;
    const REPORT = 'reports/mutation/mutation.json';

    it('hands the gate to Stryker as --mutate, judges only that gate and says that this is not the final check', () => {
      const dir = twoGates('Killed', 'Survived');
      const result = testGates(['mutation', '--gate', 'src/age.ts', '--dir', dir]);
      expect(result).toEqual({
        status: 0,
        stdout: `test-gates mutation: OK (mutants 2 / detected 2 (timeout 0) / allowed equivalent 0 / not evaluable 0 / unallowed survivors 0)${CAVEAT(1)}`,
        stderr: '',
      });
      expect(strykerArgs(dir)).toEqual([
        'run',
        'stryker.gates.config.mjs',
        '--mutate',
        'src/age.ts',
      ]);
      // The same report, judged for every gate, fails.
      expect(testGates(['mutation', '--dir', dir]).status).toBe(1);
    });

    it('fails for a survivor of the gate that was run, with the same last words', () => {
      const dir = twoGates('Survived', 'Killed');
      const result = testGates(['mutation', '--gate=src/age.ts', '--dir', dir]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('2 surviving mutant(s) not in the allow list');
      expect(result.stderr).toContain(`unallowed survivors 2)${CAVEAT(1)}`);
    });

    it('takes several gates, in the order of test-gates.json, with the arguments for Stryker before them', () => {
      const dir = twoGates('Killed', 'Killed');
      const result = testGates([
        'mutation',
        '--gate',
        'src/fee.ts',
        '--gate',
        'src/age.ts',
        '--concurrency',
        '1',
        '--dir',
        dir,
      ]);
      expect(result.stdout).toBe(
        `test-gates mutation: OK (mutants 4 / detected 4 (timeout 0) / allowed equivalent 0 / not evaluable 0 / unallowed survivors 0)${CAVEAT(2)}`
      );
      expect(strykerArgs(dir)).toEqual([
        'run',
        'stryker.gates.config.mjs',
        '--concurrency',
        '1',
        '--mutate',
        'src/age.ts,src/fee.ts',
      ]);
    });

    it('removes the JSON report after it is judged, so that mutation-result cannot take it for a full one', () => {
      const dir = twoGates('Killed', 'Killed');
      expect(testGates(['mutation', '--gate', 'src/age.ts', '--dir', dir]).status).toBe(0);
      expect(fs.existsSync(path.join(dir, REPORT))).toBe(false);
      expect(testGates(['mutation-result', '--dir', dir]).stderr).toContain(
        'cannot read the Stryker JSON report'
      );
      // A run without --gate leaves its report.
      expect(testGates(['mutation', '--dir', dir]).status).toBe(0);
      expect(fs.existsSync(path.join(dir, REPORT))).toBe(true);
    });

    describe('--shard', () => {
      const SHARD_CAVEAT = (part: string) =>
        `. Only part ${part} (1 of 2 gate(s)) was run and judged (--shard): every part has to pass for the final check\n`;

      it.each(['true', '1', ''])(
        'hands the gates of one part to Stryker as --mutate and judges only them (CI=%j)',
        (ci) => {
          const dir = twoGates('Killed', 'Survived');
          const first = testGates(['mutation', '--shard', '1/2', '--dir', dir], {
            env: { CI: ci },
          });
          expect(first).toEqual({
            status: 0,
            stdout: `test-gates mutation: OK (mutants 2 / detected 2 (timeout 0) / allowed equivalent 0 / not evaluable 0 / unallowed survivors 0)${SHARD_CAVEAT('1/2')}`,
            stderr: '',
          });
          expect(strykerArgs(dir)).toEqual([
            'run',
            'stryker.gates.config.mjs',
            '--mutate',
            'src/age.ts',
          ]);
          const second = testGates(['mutation', '--shard=2/2', '--dir', dir], {
            env: { CI: ci },
          });
          expect(second.status).toBe(1);
          expect(second.stderr).toContain(`unallowed survivors 2)${SHARD_CAVEAT('2/2')}`);
          expect(strykerArgs(dir)).toEqual([
            'run',
            'stryker.gates.config.mjs',
            '--mutate',
            'src/fee.ts',
          ]);
        }
      );

      it('refuses more parts than gates, as selfcheck does, and does not run Stryker', () => {
        const dir = twoGates('Killed', 'Killed');
        const mutation = testGates(['mutation', '--shard', '3/3', '--dir', dir], {
          env: { CI: 'true' },
        });
        const selfcheck = testGates(['selfcheck', '--shard', '3/3', '--dir', dir]);
        expect(mutation.status).toBe(2);
        expect(mutation.stderr).toBe(selfcheck.stderr);
        expect(mutation.stderr).toContain('--shard 3/3: there are only 2 gate(s).');
        expect(fs.existsSync(path.join(dir, 'stryker-args.json'))).toBe(false);
      });

      it('says that --shard 1/1 ran every gate', () => {
        const dir = twoGates('Killed', 'Killed');
        const result = testGates(['mutation', '--shard', '1/1', '--dir', dir], {
          env: { CI: 'true' },
        });
        expect(result.status).toBe(0);
        expect(result.stdout).toContain(
          '. All 2 gate(s) were run and judged (--shard 1/1 is the only part)\n'
        );
        expect(result.stdout).not.toContain('Only part');
      });

      it.each([
        [['--shard', '0/2'], '--shard needs <index>/<total> with 1 <= index <= total'],
        [['--shard', '3/2'], '--shard needs <index>/<total> with 1 <= index <= total'],
        [['--shard', '1/0'], '--shard needs <index>/<total> with 1 <= index <= total'],
        [['--shard', 'one/two'], '--shard needs <index>/<total> with 1 <= index <= total'],
        [['--shard', '1-2'], '--shard needs <index>/<total> with 1 <= index <= total'],
        [['--shard', '1/2', '--gate', 'src/age.ts'], '--gate and --shard cannot be combined'],
        [
          ['--shard', '1/2', '--affected'],
          '--affected and --shard cannot be combined: --shard runs every mutant of its gates, --affected decides which gates run',
        ],
        [
          ['--shard', '1/2', '--mutate', 'src/fee.ts'],
          '--shard and --mutate cannot be combined: --shard sets --mutate itself',
        ],
        [['--', '--shard', '1/2'], '--shard after "--" would go to Stryker. Write it before "--"'],
      ])('exits 2 for %j, also in CI, before Stryker runs', (args, message) => {
        const dir = twoGates('Killed', 'Killed');
        const result = testGates(['mutation', '--dir', dir, ...args], { env: { CI: 'true' } });
        expect(result.status).toBe(2);
        expect(result.stderr).toContain(`test-gates: ${message}`);
        expect(fs.existsSync(path.join(dir, 'stryker-args.json'))).toBe(false);
      });
    });

    it.each(['true', '1'])('is refused when CI is %s, before Stryker runs', (ci) => {
      const dir = twoGates('Killed', 'Killed');
      const result = testGates(['mutation', '--gate', 'src/age.ts', '--dir', dir], {
        env: { CI: ci },
      });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(
        'test-gates: --gate is refused in CI (the variable CI is set): a mutation run of a part of the gates is not the final check. Run mutation without it'
      );
      expect(fs.existsSync(path.join(dir, 'stryker-args.json'))).toBe(false);
      // Without the option the run is not refused there.
      expect(testGates(['mutation', '--dir', dir], { env: { CI: ci } }).status).toBe(0);
    });

    it.each([
      [
        ['--gate', 'src/tax.ts'],
        '--gate src/tax.ts: not a gate of test-gates.json (write the path as it is written there)',
      ],
      [
        ['--gate', 'src/age.ts', '--mutate', 'src/fee.ts'],
        '--gate and --mutate cannot be combined: --gate sets --mutate itself',
      ],
      [
        ['--gate', 'src/age.ts', '--mutate=src/fee.ts'],
        '--gate and --mutate cannot be combined: --gate sets --mutate itself',
      ],
      [
        ['--gate', 'src/age.ts', '-m', 'src/fee.ts'],
        '--gate and --mutate cannot be combined: --gate sets --mutate itself',
      ],
      [
        ['--', '--gate', 'src/age.ts'],
        '--gate after "--" would go to Stryker. Write it before "--"',
      ],
      [
        ['--affected', '--mutate', 'src/fee.ts'],
        '--affected and --mutate cannot be combined: --affected sets --mutate itself',
      ],
      [
        ['--affected', '-m=src/fee.ts'],
        '--affected and --mutate cannot be combined: --affected sets --mutate itself',
      ],
      [
        ['--affected', '--gate', 'src/age.ts'],
        '--affected and --gate cannot be combined: --gate runs the gates it names, --affected decides which gates run',
      ],
      [['--', '--affected'], '--affected after "--" would go to Stryker. Write it before "--"'],
    ])('exits 2 for %j', (args, message) => {
      const dir = twoGates('Killed', 'Killed');
      const result = testGates(['mutation', '--dir', dir, ...args], { env: { CI: '' } });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(`test-gates: ${message}`);
      expect(fs.existsSync(path.join(dir, 'stryker-args.json'))).toBe(false);
    });

    it('leaves --mutate to Stryker in a run without --gate', () => {
      const dir = twoGates('Killed', 'Killed');
      expect(testGates(['mutation', '--mutate', 'src/age.ts', '--dir', dir]).status).toBe(0);
      expect(strykerArgs(dir)).toEqual([
        'run',
        'stryker.gates.config.mjs',
        '--mutate',
        'src/age.ts',
      ]);
    });
  });

  it('exits 2 when there is no Stryker config', () => {
    const result = testGates(['mutation', '--dir', validProject()]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('no Stryker config found');
  });

  it('exits 2 when Stryker is not installed', () => {
    const dir = validProject({ 'stryker.gates.config.mjs': 'export default {};\n' });
    const result = testGates(['mutation', '--dir', dir]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('stryker is not installed in this project');
  });
});

describe('test-gates selfcheck', () => {
  // Stand-ins for the gate command. They append the excluded spec to a log.
  const HONEST = [
    "const fs = require('node:fs');",
    'const excluded = process.env.TEST_GATES_EXCLUDE_SPEC;',
    "fs.appendFileSync('runs.log', `${excluded}\\n`);",
    "const { gates } = JSON.parse(fs.readFileSync('test-gates.json', 'utf8'));",
    'for (const gate of gates) {',
    "  if (gate.path.replace(/\\.ts$/, '.spec.ts') === excluded) {",
    '    console.error(`Jest: "${process.cwd()}/${gate.path}" coverage threshold for lines (100%) not met: 0%`);',
    '    process.exit(1);',
    '  }',
    '}',
  ].join('\n');
  const DEAF = "require('node:fs').appendFileSync('runs.log', 'run\\n');\n";
  const BROKEN = "console.error('Error: Cannot find module ts-jest'); process.exit(1);\n";

  const twoGates = (gateScript: string, settings: object = {}) =>
    validProject(
      {
        'gate.cjs': gateScript,
        'src/rate.ts': 'export const rate = 1;\n',
        'src/rate.spec.ts': "it('x', () => {});\n",
      },
      {
        gates: [gateEntry, { path: 'src/rate.ts', decides: 'd', impact: 'i' }],
        settings: { gateCommand: ['node', 'gate.cjs'], ...settings },
      }
    );
  const runs = (dir: string) =>
    fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').trim().split('\n');

  it('leaves out the spec of every gate in turn and passes when each run fails on its threshold', () => {
    const dir = twoGates(HONEST);
    expect(testGates(['selfcheck', '--dir', dir])).toEqual({
      status: 0,
      stdout:
        '  ✓ without src/age.spec.ts the gate fails (exit 1)\n' +
        '  ✓ without src/rate.spec.ts the gate fails (exit 1)\n' +
        'test-gates selfcheck: OK (2 negative control(s) failed as they should)\n',
      stderr: '',
    });
    expect(runs(dir)).toEqual(['src/age.spec.ts', 'src/rate.spec.ts']);
  });

  it('checks only the first gate with --first or settings.selfcheck.mode', () => {
    const dir = twoGates(HONEST);
    expect(testGates(['selfcheck', '--first', '--dir', dir]).status).toBe(0);
    expect(runs(dir)).toEqual(['src/age.spec.ts']);

    const configured = twoGates(HONEST, { selfcheck: { mode: 'first' } });
    expect(testGates(['selfcheck', '--dir', configured]).status).toBe(0);
    expect(runs(configured)).toEqual(['src/age.spec.ts']);
    expect(testGates(['selfcheck', '--all', '--dir', configured]).status).toBe(0);
    expect(runs(configured)).toHaveLength(3);
  });

  it('checks only the gates named with --gate and says how many were left out', () => {
    const dir = twoGates(HONEST);
    expect(testGates(['selfcheck', '--gate', 'src/rate.ts', '--dir', dir])).toEqual({
      status: 0,
      stdout:
        '  ✓ without src/rate.spec.ts the gate fails (exit 1)\n' +
        'test-gates selfcheck: OK (1 negative control(s) failed as they should, 1 gate(s) not selected by --gate)\n',
      stderr: '',
    });
    expect(runs(dir)).toEqual(['src/rate.spec.ts']);

    // Naming every gate is a selection too, and is reported as one.
    const both = testGates([
      'selfcheck',
      '--gate=src/rate.ts',
      '--gate',
      'src/age.ts',
      '--dir',
      dir,
    ]);
    expect(both.stdout).toContain(
      'test-gates selfcheck: OK (2 negative control(s) failed as they should, 0 gate(s) not selected by --gate)'
    );
    expect(runs(dir)).toEqual(['src/rate.spec.ts', 'src/age.spec.ts', 'src/rate.spec.ts']);
  });

  it('gives a gate the same verdict in a part as in the whole run', () => {
    const dir = twoGates(DEAF);
    const result = testGates(['selfcheck', '--shard', '2/2', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      '  ✗ src/rate.ts: the gate passed although the spec of src/rate.ts was left out.'
    );
    expect(result.stderr).not.toContain('✗ src/age.ts');
    expect(result.stderr).toContain(
      'test-gates selfcheck: FAILED (1 of 1 negative control(s), 1 gate(s) not selected by --shard 2/2)'
    );
    expect(runs(dir)).toHaveLength(1);
  });

  it('runs every gate exactly once over the parts of --shard, and lets --shard win over settings.selfcheck.mode', () => {
    const dir = twoGates(HONEST, { selfcheck: { mode: 'first' } });
    expect(testGates(['selfcheck', '--shard', '1/2', '--dir', dir]).stdout).toContain(
      'test-gates selfcheck: OK (1 negative control(s) failed as they should, 1 gate(s) not selected by --shard 1/2)'
    );
    expect(testGates(['selfcheck', '--shard=2/2', '--dir', dir]).status).toBe(0);
    expect(runs(dir)).toEqual(['src/age.spec.ts', 'src/rate.spec.ts']);
  });

  it('refuses a selection that would check nothing, with exit code 2 and without running the gate', () => {
    const dir = twoGates(HONEST);
    const unknown = testGates(['selfcheck', '--gate', 'src/Rate.ts', '--dir', dir]);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain(
      'test-gates: --gate src/Rate.ts: not a gate of test-gates.json (write the path as it is written there)'
    );
    const tooMany = testGates(['selfcheck', '--shard', '3/3', '--dir', dir]);
    expect(tooMany.status).toBe(2);
    expect(tooMany.stderr).toContain('test-gates: --shard 3/3: there are only 2 gate(s).');
    // An option that ends up behind the gate command would go to the test runner.
    const misplaced = testGates([
      'selfcheck',
      '--dir',
      dir,
      '--',
      'node',
      'gate.cjs',
      '--shard',
      '1/2',
    ]);
    expect(misplaced.status).toBe(2);
    expect(misplaced.stderr).toContain(
      'test-gates: --shard after "--" would go to the gate command.'
    );
    expect(fs.existsSync(path.join(dir, 'runs.log'))).toBe(false);

    // The selection is refused before the gate command is looked for.
    const noCommand = twoGates(HONEST);
    write(noCommand, {
      'test-gates.json': {
        gates: [gateEntry, { path: 'src/rate.ts', decides: 'd', impact: 'i' }],
        candidates: [],
      },
    });
    const typo = testGates(['selfcheck', '--gate', 'src/nope.ts', '--dir', noCommand]);
    expect(typo.status).toBe(2);
    expect(typo.stderr).toContain('test-gates: --gate src/nope.ts: not a gate of test-gates.json');
    expect(testGates(['selfcheck', '--dir', noCommand]).stderr).toContain('no gate config found');
  });

  describe('with a gate command that notes what each spec touched', () => {
    // A stand-in that follows the whole protocol of the helpers. It logs what it was asked.
    // `shy.txt` names a gate it does not report in the shared run; with `red.txt` the full
    // run fails.
    const NOTING = [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const { gates } = JSON.parse(fs.readFileSync('test-gates.json', 'utf8'));",
      "const spec = (gate) => gate.path.replace(/\\.ts$/, '.spec.ts');",
      'const { TEST_GATES_TOUCH_DIR: touch, TEST_GATES_EXCLUDE_SPECS: all, TEST_GATES_EXCLUDE_SPEC: one, TEST_GATES_MEASURE: measure } = process.env;',
      // A run next to others is told to leave the cache of the runner alone.
      "const at = process.argv.includes('--no-cache');",
      // A control that runs only the specs that load its gate is logged as one that leaves out
      // its spec, and what it was told goes to measure.log.
      "fs.appendFileSync('runs.log', `${touch ? 'notes' : all && !measure ? `all ${all}` : `one ${one}`}${at ? ' at once' : ''}\\n`);",
      "if (measure) fs.appendFileSync('measure.log', `${measure} without ${all}\\n`);",
      "if (at) fs.appendFileSync('at-once.log', `${process.argv.slice(2).join(' ')}\\n`);",
      "const named = (file) => fs.existsSync(file) && one === fs.readFileSync(file, 'utf8');",
      // For the gate named in noisy.txt, a run next to others also reports a failed test; for
      // the one in skipped.txt a skipped test; for the one in quiet.txt it does not sum up.
      "if (at && named('noisy.txt')) console.log(' FAIL  src/toll.spec.ts');",
      'const ran = gates.length - 1 - (measure ? JSON.parse(all).length : 0);',
      "const summed = ` Test Files  ${ran} passed (${ran})\\n      Tests  ${ran} passed${at && named('skipped.txt') ? ' | 1 skipped' : ''} (${ran})`;",
      "if (!touch && (!all || measure) && !(at && named('quiet.txt'))) console.log(ran === 0 && !(at && named('skipped.txt')) ? 'No test files found, exiting with code 0' : summed);",
      "const shy = fs.existsSync('shy.txt') ? fs.readFileSync('shy.txt', 'utf8') : '';",
      'if (touch) {',
      "  const text = (name) => (fs.existsSync(name) ? fs.readFileSync(name, 'utf8') : '');",
      "  const run = { runner: 'vitest', version: '3.2.7', provider: 'istanbul', pool: 'forks', isolate: true, projects: 1, problem: null };",
      "  fs.mkdirSync(path.join(touch, 'specs'), { recursive: true });",
      "  fs.mkdirSync(path.join(touch, 'coverage'));",
      "  if (text('run.txt') !== 'none') fs.writeFileSync(path.join(touch, 'run.json'), JSON.stringify({ ...run, ...JSON.parse(text('run.txt') || '{}') }));",
      '  const once = { s: [1], f: [1], b: [] };',
      '  const total = {};',
      '  gates.forEach((gate, index) => {',
      '    const files = { [path.resolve(gate.path)]: once };',
      "    if (gate.path === 'src/rate.ts') files[path.resolve('src/age.ts')] = once;",
      '    fs.writeFileSync(path.join(touch, `specs/${index}.json`), JSON.stringify({ spec: spec(gate), files }));',
      '    // What the runner counted: once by its own spec, src/age.ts once more by that of src/rate.ts,',
      '    // and the gate named in leak.txt once more than any note says.',
      "    const count = 1 + (gate.path === 'src/age.ts' ? 1 : 0) + (gate.path === text('leak.txt') ? 1 : 0);",
      '    total[path.resolve(gate.path)] = { s: { 0: count }, f: { 0: count }, b: {} };',
      '  });',
      "  fs.writeFileSync(path.join(touch, 'coverage/coverage-final.json'), JSON.stringify(total));",
      "  process.exit(fs.existsSync('red.txt') ? 1 : 0);",
      '}',
      'const left = all && !measure ? JSON.parse(all) : [one];',
      'for (const gate of gates.filter((gate) => !measure || gate.path === measure)) {',
      "  const shyAlone = fs.existsSync('shy-alone.txt') ? fs.readFileSync('shy-alone.txt', 'utf8') : '';",
      '  if (left.includes(spec(gate)) && !(all && !measure && gate.path === shy) && gate.path !== shyAlone) {',
      '    console.error(`ERROR: Coverage for lines (0%) does not meet global threshold (100%) for ${gate.path}`);',
      '    process.exitCode = 1;',
      '  }',
      '}',
    ].join('\n');
    const names = ['age', 'rate', 'fee', 'tax', 'toll'];
    const fiveGates = () =>
      validProject(
        {
          'gate.cjs': NOTING,
          ...Object.fromEntries(
            names.flatMap((name) => [
              [`src/${name}.ts`, 'export const value = 1;\n'],
              [`src/${name}.spec.ts`, "it('x', () => {});\n"],
            ])
          ),
        },
        {
          gates: names.map((name) => ({ path: `src/${name}.ts`, decides: 'd', impact: 'i' })),
          settings: { gateCommand: ['node', 'gate.cjs'] },
        }
      );
    const OK =
      names.map((name) => `  ✓ without src/${name}.spec.ts the gate fails (exit 1)\n`).join('') +
      'test-gates selfcheck: OK (5 negative control(s) failed as they should)\n';
    const shared =
      'all ["src/rate.spec.ts","src/fee.spec.ts","src/tax.spec.ts","src/toll.spec.ts"]';
    /** What --quick prints when the controls of `together` were judged in the shared run. */
    const quickOk = (together: string[], checked = names, tail = '') =>
      checked
        .map(
          (name) =>
            `  ✓ without src/${name}.spec.ts the gate fails (exit 1${together.includes(name) ? ', in the shared run' : ''})\n`
        )
        .join('') +
      `test-gates selfcheck: OK (${checked.length} negative control(s) failed as they should${tail}). Of the controls that held, ${together.length} came from one shared run (--quick), which a spec that depends on other specs can make differ from a run per gate: run without --quick for the final check\n`;

    it('shares one run among the gates only their own spec touched, and says which controls it judged there', () => {
      const dir = fiveGates();
      expect(testGates(['selfcheck', '--quick', '--dir', dir])).toEqual({
        status: 0,
        stdout: quickOk(['rate', 'fee', 'tax', 'toll']),
        stderr: '',
      });
      // src/age.ts is also touched by the spec of src/rate.ts: a run of its own.
      expect(runs(dir)).toEqual(['notes', shared, 'one src/age.spec.ts']);
      expect(fs.readdirSync(dir).filter((name) => name.startsWith('.test-gates-touch'))).toEqual(
        []
      );

      fs.rmSync(path.join(dir, 'runs.log'));
      expect(testGates(['selfcheck', '--dir', dir])).toEqual({
        status: 0,
        stdout: OK,
        stderr: '',
      });
      expect(runs(dir)).toEqual(names.map((name) => `one src/${name}.spec.ts`));
    });

    it('removes the directory an interrupted run left behind, once it is old', () => {
      const dir = fiveGates();
      write(dir, { '.test-gates-touch-old/x.json': '{}', '.test-gates-touch-new/x.json': '{}' });
      const longAgo = new Date(Date.now() - 2 * 3_600_000);
      fs.utimesSync(path.join(dir, '.test-gates-touch-old'), longAgo, longAgo);
      expect(testGates(['selfcheck', '--quick', '--dir', dir]).status).toBe(0);
      expect(fs.readdirSync(dir).filter((name) => name.startsWith('.test-gates-touch'))).toEqual([
        '.test-gates-touch-new',
      ]);
    });

    it('shares the run although a directory of another selfcheck is gone before it is looked at', () => {
      // Another selfcheck removes its directory between the listing and the look at it: a link
      // to nothing stands in for it.
      const dir = fiveGates();
      fs.symlinkSync(path.join(dir, 'gone'), path.join(dir, '.test-gates-touch-gone'));
      expect(testGates(['selfcheck', '--quick', '--dir', dir])).toEqual({
        status: 0,
        stdout: quickOk(['rate', 'fee', 'tax', 'toll']),
        stderr: '',
      });
      expect(runs(dir)).toEqual(['notes', shared, 'one src/age.spec.ts']);
    });

    it.each(['true', '1', 'TRUE'])(
      'refuses --quick when CI is %s, before anything runs',
      (value) => {
        const dir = fiveGates();
        const result = testGates(['selfcheck', '--quick', '--dir', dir], { env: { CI: value } });
        expect(result.status).toBe(2);
        expect(result.stderr).toContain(
          'test-gates: --quick is refused in CI (the variable CI is set): what it reports as holding is not the final check.'
        );
        expect(fs.existsSync(path.join(dir, 'runs.log'))).toBe(false);
        // Without --quick, CI changes nothing.
        expect(testGates(['selfcheck', '--dir', dir], { env: { CI: value } })).toEqual({
          status: 0,
          stdout: OK,
          stderr: '',
        });
        // CI=false is not CI.
        expect(
          testGates(['selfcheck', '--quick', '--dir', dir], { env: { CI: 'false' } }).status
        ).toBe(0);
        // Behind the gate command the option would go to the runner.
        const misplaced = testGates([
          'selfcheck',
          '--dir',
          dir,
          '--',
          'node',
          'gate.cjs',
          '--quick',
        ]);
        expect(misplaced.status).toBe(2);
        expect(misplaced.stderr).toContain(
          'test-gates: --quick after "--" would go to the gate command.'
        );
      }
    );

    it('gives a gate the shared run does not confirm a run of its own', () => {
      const dir = fiveGates();
      write(dir, { 'shy.txt': 'src/tax.ts' });
      expect(testGates(['selfcheck', '--quick', '--dir', dir]).stdout).toBe(
        quickOk(['rate', 'fee', 'toll'])
      );
      expect(runs(dir)).toEqual(['notes', shared, 'one src/age.spec.ts', 'one src/tax.spec.ts']);
    });

    const perGate = (reason: string) =>
      `test-gates selfcheck: a run of the gate command for every gate (${reason})\n${OK}`;
    const everyGate = ['notes', ...names.map((name) => `one src/${name}.spec.ts`)];

    it('gives every gate its own run when the full gate run fails, and says so', () => {
      const dir = fiveGates();
      write(dir, { 'red.txt': '' });
      expect(testGates(['selfcheck', '--quick', '--dir', dir]).stdout).toBe(
        perGate('the gate run with every spec does not pass')
      );
      expect(runs(dir)).toEqual(everyGate);
    });

    it('gives every gate its own run when the runner counted more than the notes say', () => {
      const dir = fiveGates();
      write(dir, { 'leak.txt': 'src/tax.ts' });
      expect(testGates(['selfcheck', '--quick', '--dir', dir]).stdout).toBe(
        perGate('the notes of the specs do not add up to what the runner counted for src/tax.ts')
      );
      expect(runs(dir)).toEqual(everyGate);
    });

    it.each([
      ['{"version":"4.0.0"}', 'the shared run is verified with vitest 3.2, not with 4.0.0'],
      ['{"pool":"vmForks"}', 'the shared run is not verified with the pool vmForks'],
      [
        '{"isolate":false}',
        'the shared run is not verified with spec files that share their modules (isolate: false)',
      ],
      [
        '{"problem":"Vitest handed over coverage that is not that of exactly one spec file"}',
        'Vitest handed over coverage that is not that of exactly one spec file',
      ],
      [
        'none',
        'the gate run left no notes (the gate config does not use the helpers of this package, or Vitest measures with the v8 provider)',
      ],
      [
        '{"projects":"one"}',
        'the gate run left no notes (the gate config does not use the helpers of this package, or Vitest measures with the v8 provider)',
      ],
    ])('gives every gate its own run for a run that says %s', (run, reason) => {
      const dir = fiveGates();
      write(dir, { 'run.txt': run });
      expect(testGates(['selfcheck', '--quick', '--dir', dir]).stdout).toBe(perGate(reason));
      expect(runs(dir)).toEqual(everyGate);
    });

    it('does not share a run when a spec can see which other specs ran', () => {
      const dir = fiveGates();
      write(dir, {
        'src/fee.spec.ts':
          "if (process.env.TEST_GATES_EXCLUDE_SPEC === 'src/tax.spec.ts') { it('covers tax', () => {}); }\n",
      });
      expect(testGates(['selfcheck', '--quick', '--dir', dir]).stdout).toBe(
        perGate(
          'src/fee.spec.ts reads the environment or files, so what it executes may depend on which other specs ran'
        )
      );
      expect(runs(dir)).toEqual(names.map((name) => `one src/${name}.spec.ts`));
    });

    describe('with --jobs', () => {
      const manifest = (settings: object = {}) => ({
        gates: names.map((name) => ({ path: `src/${name}.ts`, decides: 'd', impact: 'i' })),
        candidates: [],
        settings,
      });
      /** The stand-in as the `vitest` of the project, with a gate config that names the helper. */
      const asVitest = (files: Record<string, string | object> = {}) => {
        const dir = fiveGates();
        write(dir, {
          'vitest.gates.config.ts':
            "export default createVitestGatesConfig({ coverageProvider: 'istanbul' });\n",
          'node_modules/.bin/vitest': `#!/usr/bin/env node\n${NOTING}\n`,
          'node_modules/vitest/package.json': { version: '3.2.7' },
          'test-gates.json': manifest(),
          ...files,
        });
        fs.chmodSync(path.join(dir, 'node_modules/.bin/vitest'), 0o755);
        return dir;
      };
      const atOnce = names.map((name) => `one src/${name}.spec.ts at once`).sort();
      const alone = names.map((name) => `one src/${name}.spec.ts`);
      const AGAIN = (count: number) =>
        `test-gates selfcheck: ${count} of 5 negative control(s) did not hold cleanly next to others and run again on their own\n`;
      const ONE_AT_A_TIME = (reason: string) =>
        `test-gates selfcheck: one negative control at a time (${reason})\n`;
      const COMMAND = (stray: string) =>
        `the gate command is not known to keep runs at the same time apart: only jest or "vitest run" with --config and options for the number of workers is (found: ${stray})`;

      it('follows a re-export: a spec that loads a gate through a barrel file runs in its control', () => {
        const dir = asVitest({
          'src/index.ts': "export * from './tax';\nexport { value as toll } from './toll';\n",
          'src/fee.spec.ts': "import { value } from './index';\nit('x', () => {});\n",
        });
        expect(testGates(['selfcheck', '--dir', dir]).status).toBe(0);
        const measured = fs.readFileSync(path.join(dir, 'measure.log'), 'utf8');
        for (const gate of ['tax', 'toll']) {
          expect(measured).toContain(
            `src/${gate}.ts without ${JSON.stringify(
              names
                .filter((name) => name !== gate && name !== 'fee')
                .map((name) => `src/${name}.spec.ts`)
            )}`
          );
        }
      });

      it('runs, for each control, only the specs that load its gate, and measures only that gate', () => {
        const dir = asVitest({
          'src/fee.spec.ts': "import { value } from './tax';\nit('x', () => {});\n",
        });
        const measured = () =>
          fs.existsSync(path.join(dir, 'measure.log'))
            ? fs.readFileSync(path.join(dir, 'measure.log'), 'utf8').trim().split('\n').sort()
            : [];
        const without = (gate: string, kept: string[]) =>
          `src/${gate}.ts without ${JSON.stringify(
            names
              .filter((name) => name !== gate && !kept.includes(name))
              .map((name) => `src/${name}.spec.ts`)
          )}`;
        const EXPECTED = [
          without('age', []),
          without('fee', []),
          without('rate', []),
          // The spec of fee loads tax.
          without('tax', ['fee']),
          without('toll', []),
        ];
        for (const jobs of ['1', '3']) {
          expect(testGates(['selfcheck', '--jobs', jobs, '--dir', dir])).toEqual({
            status: 0,
            stdout: OK,
            stderr: '',
          });
          expect(measured()).toEqual(EXPECTED);
          fs.rmSync(path.join(dir, 'measure.log'));
        }
        // A setup file that loads a gate runs with every spec, and only when some spec runs: the
        // control of that gate runs every spec but its own.
        write(dir, {
          'vitest.gates.config.ts':
            "export default createVitestGatesConfig({ test: { setupFiles: ['./test/setup.ts'] } });\n",
          'test/setup.ts': "import '../src/age';\n",
        });
        expect(testGates(['selfcheck', '--dir', dir]).status).toBe(0);
        expect(measured()).toEqual(EXPECTED.filter((line) => !line.startsWith('src/age.ts')));
        fs.rmSync(path.join(dir, 'measure.log'));
        // So does the control of a gate that a mock file of a package loads: Jest puts it in for
        // any spec that imports the package.
        write(dir, { '__mocks__/some-package.ts': "import '../src/rate';\n" });
        expect(testGates(['selfcheck', '--dir', dir]).status).toBe(0);
        expect(measured()).toEqual(EXPECTED.filter((line) => !/^src\/(?:age|rate)\.ts/.test(line)));
        fs.rmSync(path.join(dir, 'measure.log'));
        fs.rmSync(path.join(dir, '__mocks__'), { recursive: true });
        // And every control, when the gate command has more than the runner, its config and the
        // number of workers (--setupFiles adds files to every run), or Node loads something first.
        expect(
          testGates([
            'selfcheck',
            '--dir',
            dir,
            '--',
            'vitest',
            'run',
            '--config',
            'vitest.gates.config.ts',
            '--setupFiles=./test/more.ts',
          ]).status
        ).toBe(0);
        expect(fs.existsSync(path.join(dir, 'measure.log'))).toBe(false);
        write(dir, { 'test/more.cjs': '' });
        expect(
          testGates(['selfcheck', '--dir', dir], {
            env: { ...process.env, NODE_OPTIONS: `--require ${path.join(dir, 'test/more.cjs')}` },
          }).status
        ).toBe(0);
        expect(fs.existsSync(path.join(dir, 'measure.log'))).toBe(false);
        // So does every control when the setup file may load anything.
        write(dir, { 'test/setup.ts': 'const load = (name) => require(name);\nvoid load;\n' });
        expect(testGates(['selfcheck', '--dir', dir]).status).toBe(0);
        expect(measured()).toEqual([]);
        // And with a gate config that does not use the helper.
        write(dir, { 'vitest.gates.config.ts': 'export default {};\n' });
        expect(testGates(['selfcheck', '--dir', dir]).status).toBe(0);
        expect(measured()).toEqual([]);
        expect(runs(dir).slice(-5)).toEqual(alone);
      });

      it('runs the controls at the same time, each line of runs in a directory of its own, and prints what one at a time prints', () => {
        const dir = asVitest();
        expect(testGates(['selfcheck', '--jobs', '3', '--dir', dir])).toEqual({
          status: 0,
          stdout: OK,
          stderr: '',
        });
        expect(runs(dir).sort()).toEqual(atOnce);
        const commands = fs.readFileSync(path.join(dir, 'at-once.log'), 'utf8').trim().split('\n');
        const places = commands.map((command) => {
          const words = command.split(' ');
          // What the gate command is, then the options of a run next to others: its own
          // directories, and its share of the cores.
          expect(words.slice(0, 3)).toEqual(['run', '--config', 'vitest.gates.config.ts']);
          expect(words[3]).toMatch(/^--coverage\.reportsDirectory=.+\/line-[012]\/coverage$/);
          expect(words.slice(4)).toEqual([
            '--no-cache',
            `--maxWorkers=${Math.max(1, Math.floor(os.availableParallelism() / 3))}`,
          ]);
          return (words[3] as string).slice('--coverage.reportsDirectory='.length);
        });
        expect(new Set(places).size).toBe(3);
        for (const place of places) {
          // Outside of the project, and gone when the command ends.
          expect(place.startsWith(dir)).toBe(false);
          expect(fs.existsSync(path.dirname(path.dirname(place)))).toBe(false);
        }
        expect(fs.readdirSync(dir).filter((name) => name.startsWith('.test-gates'))).toEqual([]);
      });

      it('keeps the number of workers the gate command gives', () => {
        const dir = asVitest({
          'test-gates.json': manifest({
            gateCommand: ['vitest', 'run', '--config', 'vitest.gates.config.ts', '--maxWorkers=2'],
          }),
        });
        expect(testGates(['selfcheck', '--jobs', '3', '--dir', dir])).toEqual({
          status: 0,
          stdout: OK,
          stderr: '',
        });
        expect(runs(dir).sort()).toEqual(atOnce);
        for (const command of fs
          .readFileSync(path.join(dir, 'at-once.log'), 'utf8')
          .trim()
          .split('\n')) {
          const words = command.split(' ');
          expect(words.slice(0, 4)).toEqual([
            'run',
            '--config',
            'vitest.gates.config.ts',
            '--maxWorkers=2',
          ]);
          expect(words.slice(5)).toEqual(['--no-cache']);
        }
      });

      it.each([
        ['says more than its threshold', 'noisy.txt'],
        ['does not sum up the run', 'quiet.txt'],
        ['skipped a test', 'skipped.txt'],
      ])('runs a control again on its own when its run next to others %s', (_name, file) => {
        const dir = asVitest({ [file]: 'src/fee.spec.ts' });
        expect(testGates(['selfcheck', '--jobs=5', '--dir', dir])).toEqual({
          status: 0,
          stdout: AGAIN(1) + OK,
          stderr: '',
        });
        const log = runs(dir);
        expect(log.slice(0, 5).sort()).toEqual(atOnce);
        expect(log.slice(5)).toEqual(['one src/fee.spec.ts']);
      });

      it('takes a control that does not hold from its own run, never from the run next to others', () => {
        // The stand-in reports no threshold for this gate in any run.
        const dir = asVitest({ 'shy-alone.txt': 'src/tax.ts' });
        const result = testGates(['selfcheck', '--jobs', '2', '--dir', dir]);
        expect(result.status).toBe(1);
        expect(result.stdout).toContain(AGAIN(1));
        expect(result.stderr).toContain(
          '  ✗ src/tax.ts: the gate passed although the spec of src/tax.ts was left out.'
        );
        expect(result.stderr).toContain(
          'test-gates selfcheck: FAILED (1 of 5 negative control(s))'
        );
        expect(runs(dir).slice(5)).toEqual(['one src/tax.spec.ts']);
      });

      it('runs one at a time with --jobs 1, and without the option', () => {
        const dir = asVitest();
        expect(testGates(['selfcheck', '--jobs', '1', '--dir', dir]).stdout).toBe(OK);
        expect(testGates(['selfcheck', '--dir', dir]).stdout).toBe(OK);
        expect(runs(dir)).toEqual([...alone, ...alone]);
      });

      it('runs the controls at the same time although a directory of another selfcheck is gone before it is looked at', () => {
        // Another selfcheck removes its directory between the listing and the look at it: a
        // link to nothing stands in for it. That run is not disturbed by it.
        const dir = asVitest();
        const tmp = project({});
        fs.symlinkSync(path.join(tmp, 'gone'), path.join(tmp, 'test-gates-jobs-gone'));
        const old = path.join(tmp, 'test-gates-jobs-old');
        fs.mkdirSync(old);
        const longAgo = new Date(Date.now() - 2 * 3_600_000);
        fs.utimesSync(old, longAgo, longAgo);
        const fresh = path.join(tmp, 'test-gates-jobs-fresh');
        fs.mkdirSync(fresh);
        expect(
          testGates(['selfcheck', '--jobs', '3', '--dir', dir], { env: { TMPDIR: tmp } })
        ).toEqual({ status: 0, stdout: OK, stderr: '' });
        expect(runs(dir).sort()).toEqual(atOnce);
        // What an interrupted run left behind an hour ago is tidied, what is in use is not.
        expect(fs.readdirSync(tmp).sort()).toEqual([
          'test-gates-jobs-fresh',
          'test-gates-jobs-gone',
        ]);
      });

      it('runs one at a time when no directory for the runs next to others can be made, and says so', () => {
        const dir = asVitest();
        const tmp = path.join(project({ file: '' }), 'file');
        expect(
          testGates(['selfcheck', '--jobs', '3', '--dir', dir], { env: { TMPDIR: tmp } })
        ).toEqual({
          status: 0,
          stdout: `${ONE_AT_A_TIME(`no directory for the runs next to others could be made in ${tmp}`)}${OK}`,
          stderr: '',
        });
        expect(runs(dir)).toEqual(alone);
      });

      const SPEC = "it('x', () => {});\n";
      it.each<[string, Record<string, string | object>, string]>([
        [
          'a gate command of the project',
          { 'test-gates.json': manifest({ gateCommand: ['node', 'gate.cjs'] }) },
          COMMAND('node'),
        ],
        [
          'a gate command that says where the coverage goes',
          {
            'test-gates.json': manifest({
              gateCommand: [
                'vitest',
                'run',
                '--config',
                'vitest.gates.config.ts',
                '--coverage.reportsDirectory=out',
              ],
            }),
          },
          COMMAND('--coverage.reportsDirectory=out'),
        ],
        [
          'a failure pattern of the project',
          { 'test-gates.json': manifest({ selfcheck: { failurePattern: 'threshold.*{gate}' } }) },
          'with settings.selfcheck.failurePattern, a run that was disturbed cannot be told from one that was not',
        ],
        [
          'a gate config without the helper',
          { 'vitest.gates.config.ts': 'export default {};\n' },
          'the gate config does not use createVitestGatesConfig',
        ],
      ])('runs one at a time for %s, and says why', (_name, files, reason) => {
        const dir = asVitest(files);
        expect(testGates(['selfcheck', '--jobs', '4', '--dir', dir]).stdout).toBe(
          ONE_AT_A_TIME(reason) + OK
        );
        expect(runs(dir)).toEqual(alone);
      });

      /** What is printed first when the controls of `gates` run on their own, and why. */
      const SOME_ALONE = (gates: string[], reason: string) =>
        `test-gates selfcheck: ${gates.length} of 5 negative control(s) run one at a time, since in their runs something that loads the gate also loads a file that may meet what another run is doing:\n` +
        `  ${gates.map((gate) => `src/${gate}.ts`).join(', ')}: ${reason}\n`;
      /** The runs: those next to others first, then those on their own in the order of the gates. */
      const split = (gates: string[]) => {
        const others = names.filter((name) => !gates.includes(name));
        return {
          atOnce: (others.length > 1
            ? others.map((name) => `one src/${name}.spec.ts at once`)
            : []
          ).sort(),
          alone: names
            .filter((name) => gates.includes(name) || others.length <= 1)
            .map((name) => `one src/${name}.spec.ts`),
        };
      };
      const expectRuns = (dir: string, gates: string[]) => {
        const { atOnce: together, alone: apart } = split(gates);
        const log = runs(dir);
        expect(log.slice(0, together.length).sort()).toEqual(together);
        expect(log.slice(together.length)).toEqual(apart);
      };
      // The spec of src/fee.ts also loads src/tax.ts, and with it a file that reaches outside.
      const LOADS_TAX = "import './tax';\n";
      const loads = (what: string) => `loaded by src/fee.spec.ts, in which ${what}`;

      it.each<[string, Record<string, string | object>, string]>([
        [
          'a file that reads files',
          { 'src/fee.spec.ts': `import fs from 'node:fs';\n${LOADS_TAX}${SPEC}` },
          loads('src/fee.spec.ts imports node:fs'),
        ],
        [
          'a built-in module that keeps a setting',
          { 'src/fee.spec.ts': `import util from 'node:util';\n${LOADS_TAX}${SPEC}` },
          loads('src/fee.spec.ts imports node:util'),
        ],
        [
          'a wait',
          {
            'src/fee.spec.ts': `${LOADS_TAX}it('x', async () => {\n  await new Promise((done) => setTimeout(done, 5));\n});\n`,
          },
          loads('src/fee.spec.ts uses setTimeout'),
        ],
        [
          // The first counterexample: a lock on a file, taken by a helper of the spec.
          'a helper that reads files',
          {
            'src/fee.spec.ts': `import { acquire } from './support/lock';\n${LOADS_TAX}${SPEC}`,
            'src/support/lock.ts':
              "import fs from 'node:fs';\nexport const acquire = () => fs.existsSync('lock');\n",
          },
          loads('src/support/lock.ts imports node:fs'),
        ],
        [
          'a file two imports away, written with the extension of the compiled file',
          {
            'src/fee.spec.ts': `import './support/index.js';\n${LOADS_TAX}${SPEC}`,
            'src/support/index.ts': "export * from './port';\n",
            'src/support/port.ts':
              "import net from 'net';\nexport const server = net.createServer();\n",
          },
          loads('src/support/port.ts imports net'),
        ],
        [
          'a directory',
          {
            'src/fee.spec.ts': `import './support';\n${LOADS_TAX}${SPEC}`,
            'src/support/index.ts': 'export const at = Date.now();\n',
          },
          loads('src/support/index.ts uses Date.now'),
        ],
        [
          'a file reached through an alias',
          {
            'test-gates.json': manifest({ importAliases: [{ prefix: '@/', target: 'src/' }] }),
            'src/fee.spec.ts': `import '@/support/clock';\n${LOADS_TAX}${SPEC}`,
            'src/support/clock.ts': 'export const at = performance.now();\n',
          },
          loads('src/support/clock.ts uses performance.now'),
        ],
        [
          'a file only named to the runner',
          {
            'src/fee.spec.ts': `vi.mock('./rates');\n${LOADS_TAX}${SPEC}`,
            'src/rates.ts': "import os from 'node:os';\nexport const cores = os.cpus().length;\n",
          },
          loads('src/rates.ts imports node:os'),
        ],
        [
          'a built-in module got from the runner',
          { 'src/fee.spec.ts': `const files = jest.requireActual('fs');\n${LOADS_TAX}${SPEC}` },
          loads('src/fee.spec.ts imports fs'),
        ],
        [
          'a package only mocked',
          {
            'src/fee.spec.ts': `vi.mock('some-lock');\n${LOADS_TAX}${SPEC}`,
            'node_modules/some-lock/package.json': { name: 'some-lock', version: '1.0.0' },
          },
          loads('src/fee.spec.ts imports the package some-lock, which is not looked into'),
        ],
        [
          'a package that is not the runner',
          {
            'src/fee.spec.ts': `import { lock } from 'some-lock';\n${LOADS_TAX}${SPEC}`,
            'node_modules/some-lock/package.json': { name: 'some-lock', version: '1.0.0' },
          },
          loads('src/fee.spec.ts imports the package some-lock, which is not looked into'),
        ],
        [
          'the gate it loads, which reads the clock',
          {
            'src/tax.ts': 'export const value = Date.now();\n',
            'src/fee.spec.ts': `${LOADS_TAX}${SPEC}`,
          },
          loads('src/tax.ts uses Date.now'),
        ],
      ])(
        'runs on its own the control of a gate whose run has another spec that loads it and %s',
        (_name, files, reason) => {
          const dir = asVitest(files);
          expect(testGates(['selfcheck', '--jobs', '4', '--dir', dir]).stdout).toBe(
            SOME_ALONE(['tax'], reason) + OK
          );
          expectRuns(dir, ['tax']);
        }
      );

      it('never starts next to others the control it runs on its own, and still judges the others', () => {
        const dir = asVitest({
          'src/fee.spec.ts': `import fs from 'node:fs';\n${LOADS_TAX}${SPEC}`,
          // The stand-in reports no threshold for this gate in any run: its control does not hold.
          'shy-alone.txt': 'src/age.ts',
        });
        const result = testGates(['selfcheck', '--jobs', '4', '--dir', dir]);
        expect(result.status).toBe(1);
        expect(result.stdout).toContain(
          `${SOME_ALONE(['tax'], loads('src/fee.spec.ts imports node:fs'))}test-gates selfcheck: 1 of 4 negative control(s) did not hold cleanly next to others and run again on their own\n`
        );
        expect(result.stderr).toContain(
          '  ✗ src/age.ts: the gate passed although the spec of src/age.ts was left out.'
        );
        expect(result.stderr).toContain(
          'test-gates selfcheck: FAILED (1 of 5 negative control(s))'
        );
        const commands = fs.readFileSync(path.join(dir, 'at-once.log'), 'utf8');
        expect(commands.trim().split('\n')).toHaveLength(4);
        const log = runs(dir);
        expect(log.slice(0, 4).sort()).toEqual(
          ['age', 'rate', 'fee', 'toll'].map((name) => `one src/${name}.spec.ts at once`).sort()
        );
        // What runs on its own comes after, in the order of the gates.
        expect(log.slice(4)).toEqual(['one src/age.spec.ts', 'one src/tax.spec.ts']);
      });

      it.each<[string, Record<string, string | object>, string]>([
        [
          'a setup file that the gate config names',
          {
            'vitest.gates.config.ts':
              "export default createVitestGatesConfig({ test: { setupFiles: ['./test/setup.ts'] } });\n",
            'test/setup.ts': "import fs from 'fs';\nfs.writeFileSync('started', '');\n",
          },
          'test/setup.ts imports fs',
        ],
        [
          'a setup file that the gate config names from the root, without its extension',
          {
            'vitest.gates.config.ts':
              "export default createVitestGatesConfig({ test: { setupFiles: ['<rootDir>/test/setup'] } });\n",
            'test/setup.js': 'globalThis.started = true;\n',
          },
          'test/setup.js uses globalThis',
        ],
        [
          'a setup file named in a file the gate config imports',
          {
            'vitest.gates.config.ts':
              "import { shared } from './vitest.shared';\nexport default createVitestGatesConfig(shared);\n",
            'vitest.shared.ts':
              "export const shared = { test: { setupFiles: ['./test/setup.ts'] } };\n",
            'test/setup.ts':
              "import { spawnSync } from 'node:child_process';\nspawnSync('true');\n",
          },
          'test/setup.ts imports node:child_process',
        ],
      ])('runs every control on its own for %s that reaches outside', (_name, files, reason) => {
        const dir = asVitest(files);
        expect(testGates(['selfcheck', '--jobs', '4', '--dir', dir]).stdout).toBe(
          SOME_ALONE(names, `run with what the gate config names, in which ${reason}`) + OK
        );
        expect(runs(dir)).toEqual(alone);
      });

      it.each<[string, Record<string, string | object>, string]>([
        [
          'an import that leads to no file',
          { 'src/fee.spec.ts': `import './support/gone';\n${SPEC}` },
          './support/gone (imported by src/fee.spec.ts) cannot be followed',
        ],
        [
          'an import that is neither a file nor an installed package',
          { 'src/fee.spec.ts': `import '~/support/rates';\n${SPEC}` },
          '~/support/rates (imported by src/fee.spec.ts) cannot be followed',
        ],
        [
          'a module whose name is computed',
          { 'src/fee.spec.ts': `const rates = require(name);\n${SPEC}` },
          'src/fee.spec.ts loads a module whose name is computed',
        ],
      ])(
        'runs on their own the controls of every other gate for a spec with %s',
        (_name, files, reason) => {
          const dir = asVitest(files);
          const others = names.filter((name) => name !== 'fee');
          expect(testGates(['selfcheck', '--jobs', '4', '--dir', dir]).stdout).toBe(
            SOME_ALONE(others, `maybe loaded by src/fee.spec.ts, in which ${reason}`) + OK
          );
          // The control of src/fee.ts leaves that spec out, but is the only one left.
          expect(runs(dir)).toEqual(alone);
        }
      );

      it.each<[string, Record<string, string | object>]>([
        [
          // The usual spec of a gate that needs a clock or a file: it loads no other gate.
          'specs that reach outside but load only their own gate',
          {
            'src/fee.spec.ts': `import fs from 'node:fs';\nimport './fee';\n${SPEC}`,
            'src/tax.spec.ts': `import { at } from './support/clock';\nimport './tax';\n${SPEC}`,
            'src/support/clock.ts': 'export const at = () => new Date();\n',
            'src/toll.ts': 'export const value = Date.now();\n',
          },
        ],
        [
          'specs that import the runner, their gate, a file that only computes and a type',
          {
            'src/fee.spec.ts':
              "import { expect, it } from 'vitest';\nimport type { Rate } from './gone';\nimport { value } from './fee';\nimport { twice } from './support/math';\nimport rates from './rates.json';\nit('x', () => {});\n",
            'src/support/math.ts': 'export const twice = (value: number) => value * 2;\n',
            'src/rates.json': {},
          },
        ],
        [
          'a gate command with options for the number of workers',
          {
            'test-gates.json': manifest({
              gateCommand: ['vitest', 'run', '--config=vitest.gates.config.ts', '--maxWorkers=1'],
            }),
          },
        ],
        [
          'a package the project lets its gates import',
          {
            'test-gates.json': manifest({ imports: { mode: 'allowlist', allow: ['decimal.js'] } }),
            'src/fee.spec.ts': `import Decimal from 'decimal.js';\n${LOADS_TAX}${SPEC}`,
            'node_modules/decimal.js/package.json': { name: 'decimal.js', version: '1.0.0' },
          },
        ],
        [
          'a setup file that only computes',
          {
            'vitest.gates.config.ts':
              "export default createVitestGatesConfig({ test: { setupFiles: ['test/setup.ts'], reporters: ['default'] } });\n",
            'test/setup.ts': 'export const ready = true;\n',
          },
        ],
      ])('runs at the same time with %s', (_name, files) => {
        const dir = asVitest(files);
        expect(testGates(['selfcheck', '--jobs', '4', '--dir', dir]).stdout).toBe(OK);
        expect(runs(dir).sort()).toEqual(atOnce);
      });

      it('does not trust the packages of settings.imports.allow while the mode is blocklist', () => {
        const dir = asVitest({
          'test-gates.json': manifest({ imports: { allow: ['decimal.js'] } }),
          'src/fee.spec.ts': `import Decimal from 'decimal.js';\n${LOADS_TAX}${SPEC}`,
          'node_modules/decimal.js/package.json': { name: 'decimal.js', version: '1.0.0' },
        });
        expect(testGates(['selfcheck', '--jobs', '4', '--dir', dir]).stdout).toBe(
          SOME_ALONE(
            ['tax'],
            loads('src/fee.spec.ts imports the package decimal.js, which is not looked into')
          ) + OK
        );
        expectRuns(dir, ['tax']);
      });

      it('takes the gate command after "--" for what it is', () => {
        const dir = asVitest();
        const command = ['vitest', 'run', '--config', 'vitest.gates.config.ts'];
        expect(testGates(['selfcheck', '--jobs', '4', '--dir', dir, '--', ...command]).stdout).toBe(
          OK
        );
        expect(runs(dir).sort()).toEqual(atOnce);
        fs.rmSync(path.join(dir, 'runs.log'));
        expect(
          testGates(['selfcheck', '--jobs', '4', '--dir', dir, '--', ...command, '--silent']).stdout
        ).toBe(ONE_AT_A_TIME(COMMAND('--silent')) + OK);
        expect(runs(dir)).toEqual(alone);
      });

      it('applies to the gates that are selected, and to what --quick leaves', () => {
        const dir = asVitest();
        expect(testGates(['selfcheck', '--jobs', '4', '--shard', '1/2', '--dir', dir]).status).toBe(
          0
        );
        expect(runs(dir).sort()).toEqual(
          ['age', 'fee', 'toll'].map((name) => `one src/${name}.spec.ts at once`).sort()
        );
        fs.rmSync(path.join(dir, 'runs.log'));
        expect(
          testGates([
            'selfcheck',
            '--jobs',
            '4',
            '--gate',
            'src/fee.ts',
            '--gate',
            'src/tax.ts',
            '--dir',
            dir,
          ]).status
        ).toBe(0);
        expect(runs(dir).sort()).toEqual(
          ['fee', 'tax'].map((name) => `one src/${name}.spec.ts at once`)
        );
        fs.rmSync(path.join(dir, 'runs.log'));
        // One gate, or --first: nothing to run at the same time.
        expect(
          testGates(['selfcheck', '--jobs', '4', '--gate', 'src/fee.ts', '--dir', dir]).status
        ).toBe(0);
        expect(testGates(['selfcheck', '--jobs', '4', '--first', '--dir', dir]).status).toBe(0);
        expect(runs(dir)).toEqual(['one src/fee.spec.ts', 'one src/age.spec.ts']);
        fs.rmSync(path.join(dir, 'runs.log'));
        // --quick judges four in its shared run; one control is left, which runs on its own.
        expect(testGates(['selfcheck', '--jobs', '4', '--quick', '--dir', dir]).stdout).toBe(
          quickOk(['rate', 'fee', 'tax', 'toll'])
        );
        expect(runs(dir)).toEqual(['notes', shared, 'one src/age.spec.ts']);
        fs.rmSync(path.join(dir, 'runs.log'));
        // With one gate that another spec covers in the shared run, --quick leaves two.
        write(dir, { 'shy.txt': 'src/tax.ts' });
        expect(testGates(['selfcheck', '--jobs', '4', '--quick', '--dir', dir]).stdout).toBe(
          quickOk(['rate', 'fee', 'toll'])
        );
        expect(runs(dir).slice(0, 2)).toEqual(['notes', shared]);
        expect(runs(dir).slice(2).sort()).toEqual(
          ['age', 'tax'].map((name) => `one src/${name}.spec.ts at once`)
        );
      });
    });

    it('does not start the run for notes when it is known beforehand to be for nothing', () => {
      // The gate command is the one derived from a gate config that does not use the helper.
      const dir = fiveGates();
      write(dir, {
        'vitest.gates.config.ts': 'export default {};\n',
        'node_modules/.bin/vitest': `#!/usr/bin/env node\n${NOTING}\n`,
        'test-gates.json': {
          gates: names.map((name) => ({ path: `src/${name}.ts`, decides: 'd', impact: 'i' })),
          candidates: [],
        },
      });
      fs.chmodSync(path.join(dir, 'node_modules/.bin/vitest'), 0o755);
      const perGateOnly = names.map((name) => `one src/${name}.spec.ts`);
      expect(testGates(['selfcheck', '--quick', '--dir', dir]).stdout).toBe(
        perGate('the gate config does not use createVitestGatesConfig')
      );
      expect(runs(dir)).toEqual(perGateOnly);

      fs.rmSync(path.join(dir, 'runs.log'));
      write(dir, { 'vitest.gates.config.ts': 'export default createVitestGatesConfig({});\n' });
      expect(testGates(['selfcheck', '--quick', '--dir', dir]).stdout).toBe(
        perGate(
          "Vitest measures with the v8 provider; the shared run needs coverageProvider: 'istanbul'"
        )
      );
      expect(runs(dir)).toEqual(perGateOnly);

      fs.rmSync(path.join(dir, 'runs.log'));
      write(dir, {
        'vitest.gates.config.ts':
          "export default createVitestGatesConfig({ coverageProvider: 'istanbul' });\n",
        'node_modules/vitest/package.json': { version: '4.0.2' },
      });
      expect(testGates(['selfcheck', '--quick', '--dir', dir]).stdout).toBe(
        perGate('the shared run is verified with vitest 3.2, not with 4.0.2')
      );
      expect(runs(dir)).toEqual(perGateOnly);

      // With a version that is verified the run for notes is made, and one run is shared.
      fs.rmSync(path.join(dir, 'runs.log'));
      write(dir, { 'node_modules/vitest/package.json': { version: '3.2.7' } });
      expect(testGates(['selfcheck', '--quick', '--dir', dir]).stdout).toBe(
        quickOk(['rate', 'fee', 'tax', 'toll'])
      );
      expect(runs(dir)).toEqual(['notes', shared, 'one src/age.spec.ts']);
    });

    it('plans for the selected gates only, with the notes of all', () => {
      const dir = fiveGates();
      expect(
        testGates(['selfcheck', '--quick', '--shard', '1/1', '--gate', 'x', '--dir', dir]).status
      ).toBe(2);
      const part = testGates([
        'selfcheck',
        '--quick',
        '--gate',
        'src/fee.ts',
        '--gate',
        'src/toll.ts',
        '--gate',
        'src/age.ts',
        '--dir',
        dir,
      ]);
      expect(part.stdout).toBe(
        quickOk(['fee', 'toll'], ['age', 'fee', 'toll'], ', 2 gate(s) not selected by --gate')
      );
      expect(runs(dir)).toEqual([
        'notes',
        'all ["src/fee.spec.ts","src/toll.spec.ts"]',
        'one src/age.spec.ts',
      ]);
    });

    it('does not ask for notes for fewer than three gates', () => {
      const dir = fiveGates();
      expect(
        testGates([
          'selfcheck',
          '--quick',
          '--gate',
          'src/fee.ts',
          '--gate',
          'src/toll.ts',
          '--dir',
          dir,
        ]).status
      ).toBe(0);
      expect(runs(dir)).toEqual(['one src/fee.spec.ts', 'one src/toll.spec.ts']);
    });
  });

  it('fails when the gate stays green without a spec', () => {
    const dir = twoGates(DEAF);
    const result = testGates(['selfcheck', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      '  ✗ src/age.ts: the gate passed although the spec of src/age.ts was left out.'
    );
    expect(result.stderr).toContain('test-gates selfcheck: FAILED (2 of 2 negative control(s))');
    expect(runs(dir)).toHaveLength(2);
  });

  it('points at the gates that import a gate whose spec could be left out', () => {
    const dir = twoGates(DEAF);
    write(dir, {
      'src/rate.ts': "import { isAdult } from './age';\nexport const rate = isAdult(1);\n",
    });
    const result = testGates(['selfcheck', '--dir', dir]);
    expect(result.status).toBe(1);
    const hints = result.stderr.split('\n').filter((line) => line.includes('hint:'));
    expect(hints).toEqual([
      '      hint: src/rate.ts import(s) this gate, so their specs cover it without its own spec. Mock the import in those specs and assert the call (toHaveBeenCalledWith), so that each spec only covers its own gate',
    ]);
    expect(result.stderr.indexOf('hint:')).toBeLessThan(result.stderr.indexOf('✗ src/rate.ts'));
  });

  it('fails when the gate fails for a reason other than the threshold, and shows the output', () => {
    const result = testGates(['selfcheck', '--dir', twoGates(BROKEN)]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'the gate failed (exit 1) but not on the coverage threshold of src/age.ts'
    );
    expect(result.stderr).toContain('      Error: Cannot find module ts-jest');
  });

  it('fails when the gate command cannot be started', () => {
    const dir = twoGates(HONEST, { gateCommand: ['test-gates-no-such-command'] });
    const result = testGates(['selfcheck', '--first', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('cannot start "test-gates-no-such-command"');
  });

  it('runs the command given after "--" instead of the configured one', () => {
    const dir = twoGates(DEAF);
    write(dir, { 'honest.cjs': HONEST });
    expect(testGates(['selfcheck', '--dir', dir, '--', 'node', 'honest.cjs']).status).toBe(0);
  });

  it('prefers node_modules/.bin of the project for the gate command', () => {
    const dir = twoGates(DEAF, { gateCommand: ['jest', '--config', 'jest.gates.config.js'] });
    write(dir, { 'node_modules/.bin/jest': `#!/usr/bin/env node\n${HONEST}\n` });
    fs.chmodSync(path.join(dir, 'node_modules/.bin/jest'), 0o755);
    expect(testGates(['selfcheck', '--dir', dir]).status).toBe(0);
  });

  it.each([
    ['jest.gates.config.js', ['--config', 'jest.gates.config.js']],
    ['vitest.gates.config.ts', ['run', '--config', 'vitest.gates.config.ts']],
  ])('derives the gate command from %s', (config, expectedArgs) => {
    const runner = config.startsWith('jest') ? 'jest' : 'vitest';
    const dir = validProject({
      [config]: '',
      [`node_modules/.bin/${runner}`]:
        "#!/usr/bin/env node\nrequire('node:fs').writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));\n" +
        "console.error('ERROR: Coverage for lines (0%) does not meet global threshold (100%) for src/age.ts');\nprocess.exit(1);\n",
    });
    fs.chmodSync(path.join(dir, `node_modules/.bin/${runner}`), 0o755);
    expect(testGates(['selfcheck', '--dir', dir]).status).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8'))).toEqual(expectedArgs);
  });

  it('exits 2 when no gate command can be derived', () => {
    const result = testGates(['selfcheck', '--dir', validProject()]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('no gate config found');
  });

  it('exits 2 when both a Jest and a Vitest gate config exist', () => {
    const dir = validProject({ 'jest.gates.config.js': '', 'vitest.gates.config.ts': '' });
    const result = testGates(['selfcheck', '--dir', dir]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('both jest.gates.config.js and vitest.gates.config.ts exist');
  });

  it('fails when a gate has no spec to leave out', () => {
    const dir = twoGates(HONEST);
    fs.rmSync(path.join(dir, 'src/rate.spec.ts'));
    const result = testGates(['selfcheck', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      '  ✗ src/rate.ts: no single spec to leave out. Run "test-gates check"'
    );
  });

  it('fails when the manifest has problems', () => {
    const dir = validProject({ 'gate.cjs': HONEST }, { gates: [{ path: 'src/age.ts' }] });
    const result = testGates(['selfcheck', '--dir', dir, '--', 'node', 'gate.cjs']);
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      'test-gates selfcheck: test-gates.json has problems. Run "test-gates check" first\n'
    );
  });
});

describe('test-gates lcov', () => {
  const dartProject = (lcov: string, settings: object = {}) =>
    project({
      'test-gates.json': {
        gates: [
          { path: 'lib/models/shipping_fee.dart', decides: 'fee', impact: 'wrong fee' },
          { path: 'lib/utils/weight_units.dart', decides: 'rounding', impact: 'wrong amounts' },
        ],
        candidates: [],
        ...settings,
      },
      'lib/models/shipping_fee.dart': 'int f() => 1;\n',
      'lib/utils/weight_units.dart': 'int g() => 1;\n',
      'coverage/lcov.info': lcov,
    });
  const FULL = [
    'SF:lib/models/shipping_fee.dart',
    'DA:1,3',
    'DA:2,1',
    'LF:2',
    'LH:2',
    'end_of_record',
    'SF:lib/utils/weight_units.dart',
    'DA:1,1',
    'LF:1',
    'LH:1',
    'end_of_record',
    'SF:lib/l10n/app.g.dart',
    'DA:1,0',
    'LF:1',
    'LH:0',
    'end_of_record',
    '',
  ].join('\n');

  it('passes when every gate has all its lines hit', () => {
    const dir = dartProject(FULL);
    expect(testGates(['lcov', '--file', 'coverage/lcov.info', '--dir', dir])).toEqual({
      status: 0,
      stdout:
        'reference: overall line coverage 75.00% (3/4, not gated)\n' +
        '  ✓ lib/models/shipping_fee.dart: 2/2 lines\n' +
        '  ✓ lib/utils/weight_units.dart: 1/1 lines\n' +
        'test-gates lcov: OK (2 gate(s) at 100% line coverage)\n',
      stderr: '',
    });
  });

  it('fails on an uncovered line, a missing record and a missing file', () => {
    const dir = dartProject(
      FULL.replace('DA:2,1', 'DA:2,0').replace(
        'SF:lib/utils/weight_units.dart',
        'SF:lib/utils/other.dart'
      )
    );
    fs.rmSync(path.join(dir, 'lib/utils/weight_units.dart'));
    write(dir, {
      'test-gates.json': {
        gates: [
          { path: 'lib/models/shipping_fee.dart', decides: 'd', impact: 'i' },
          { path: 'lib/utils/weight_units.dart', decides: 'd', impact: 'i' },
          { path: 'lib/models/basket.dart', decides: 'd', impact: 'i' },
        ],
        candidates: [],
      },
      'lib/models/basket.dart': '',
    });
    const result = testGates(['lcov', '--file', 'coverage/lcov.info', '--dir', dir]);
    expect(result.status).toBe(1);
    expect(violationsOf(result.stderr)).toEqual([
      'lib/utils/weight_units.dart: file not found (the check is case-sensitive). Update test-gates.json if it moved',
      'lib/models/shipping_fee.dart:2: 1/2 lines covered (uncovered: 2)',
      'lib/models/basket.dart: no record in the lcov file',
    ]);
  });

  it('understands absolute SF paths inside the project', () => {
    const base = dartProject('');
    write(base, { 'coverage/lcov.info': FULL.replace(/SF:lib\//g, `SF:${base}/lib/`) });
    expect(testGates(['lcov', '--file', 'coverage/lcov.info'], { cwd: base }).status).toBe(0);
  });

  it('takes the file and the summary excludes from settings', () => {
    const dir = dartProject(FULL, {
      settings: {
        gateExtensions: ['.dart'],
        lcov: { file: 'coverage/lcov.info', summaryExclude: ['\\.g\\.dart$'] },
      },
    });
    const result = testGates(['lcov', '--dir', dir]);
    expect(result.status).toBe(0);
    expect(result.stdout.split('\n')[0]).toBe(
      'reference: overall line coverage 100.00% (3/3, not gated)'
    );
  });

  it('exits 1 when the lcov file cannot be read', () => {
    const result = testGates(['lcov', '--file', 'nope.info', '--dir', dartProject(FULL)]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^test-gates lcov: cannot read nope\.info \(/);
  });

  it('exits 2 when no lcov file is named', () => {
    const result = testGates(['lcov', '--dir', dartProject(FULL)]);
    expect(result.status).toBe(2);
    expect(result.stderr).toBe(
      'test-gates: no lcov file given. Pass --file <lcov.info> or set settings.lcov.file\n'
    );
  });
});
