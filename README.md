# test-gates

[![CI](https://github.com/t09tanaka/test-gates/actions/workflows/ci.yml/badge.svg)](https://github.com/t09tanaka/test-gates/actions/workflows/ci.yml)

Test gates for the code that must not be wrong.

This package guards the handful of modules where a wrong decision costs money or trust: amounts and rounding, state transitions of payments and orders, authentication and role checks, expiry and remaining-quota rules.

- **100% coverage is only the floor.** It proves that a test exists and touches every branch. It does not prove that the test checks the decision.
- **Mutation testing is the real check.** If the code can be changed without a test failing, the decision is not guarded. Every surviving mutant must be killed by a test, or allowed one by one with a written reason.
- **Important decisions live in pure modules, and pure modules are registered.** No decorators, no DI, no database, no framework runtime. The list of registered modules is one file: `test-gates.json`.

`test-gates` is a CLI plus three small config helpers. It has no runtime dependencies. Jest, Vitest and Stryker are the ones already installed in your project.

### When this is worth it, and when it is not

It pays off when the same rule has to hold in several places: a monorepo with several subprojects, or several repositories, where a copied script would drift. One `test-gates.json` per subproject, the same commands everywhere, the same verdict.

It does little when

- you have one project and one script already does the job. A script you understand is fine; this package is that script, made uniform.
- the decisions are not in pure modules yet. In a codebase that is mostly decorators and dependency injection, the important logic ends up under `candidates`, and **nothing is enforced for a candidate**. The package then only gives you the list of what to extract first. The enforcement starts when a decision has been moved into a pure module.

## Install

```bash
npm install -D @t09tanaka/test-gates
```

Requires Node.js 20 or later. For mutation testing add Stryker and the runner for your test framework:

```bash
npm install -D @stryker-mutator/core @stryker-mutator/jest-runner    # or @stryker-mutator/vitest-runner
```

## Setup

Everything below is per subproject (the directory that has a `package.json`: `backend/`, `frontend/`, `api/`, ...).

### 1. `test-gates.json`

```json
{
  "$schema": "./node_modules/@t09tanaka/test-gates/schema/test-gates.schema.json",
  "gates": [
    {
      "path": "src/shipping-fee.ts",
      "decides": "The fee for sending a parcel, by weight, and its maximum",
      "impact": "A heavy parcel is sent for too little, or the customer pays more than the advertised maximum"
    }
  ],
  "candidates": [
    {
      "path": "src/warehouse/dispatch.guard.ts",
      "decides": "Who may release an order for dispatch",
      "blocker": "Has decorators. The decision has to be extracted into a pure module"
    }
  ]
}
```

- `gates`: pure modules that hold an important decision. Each one needs a spec next to it (`shipping-fee.spec.ts` or `shipping-fee.test.ts`), 100% on statements, branches, functions and lines, and no surviving mutant outside its allow list.
- `candidates`: important logic that cannot be a gate yet, with what blocks it. Nothing is enforced for these except that the path exists.
- `settings`: optional project conventions, see [Settings](#settings).

This file is the only place where the list lives. The configs below are derived from it.

### 2. Gate config: only the specs of the gates, only the gates measured

Jest (`jest.gates.config.js`):

```js
const { createJestGatesConfig } = require('@t09tanaka/test-gates/jest');

module.exports = createJestGatesConfig({
  rootDir: __dirname,
  transform: { '^.+\\.ts$': ['ts-jest', { diagnostics: false }] },
  moduleNameMapper: { '^@/(.*)$': '<rootDir>/src/$1' },
});
```

Vitest (`vitest.gates.config.ts`):

```ts
import { defineConfig } from 'vitest/config';
import { createVitestGatesConfig } from '@t09tanaka/test-gates/vitest';

export default defineConfig(
  createVitestGatesConfig({
    rootDir: import.meta.url,
    resolve: { alias: { '@': new URL('./src', import.meta.url).pathname } },
  })
);
```

Do not use a database, a custom test environment or a global setup here. A spec that needs them does not verify a pure module; move the file to `candidates`.

### 3. Stryker config (`stryker.gates.config.mjs`)

```js
import { createStrykerGatesConfig } from '@t09tanaka/test-gates/stryker';

export default createStrykerGatesConfig({
  rootDir: import.meta.url,
  testRunner: 'jest',
  jest: { projectType: 'custom', configFile: 'jest.gates.config.js' },
  // testRunner: 'vitest', vitest: { configFile: 'vitest.gates.config.ts' },
});
```

**How many test runners Stryker starts (`concurrency`).** When neither the config nor the command line says, the helper sets half of the cores (`os.availableParallelism()`), at least 1 and at most 8, and 2 when `CI` is set. Stryker's own default is one fewer than the cores, but each of its runners is a Jest or Vitest that does work besides the tests (transforms, coverage), and the machine of a developer is rarely free for the run alone: half of the cores leaves room, and the cap of 8 keeps the memory of the runners in bounds on large machines. On a machine with 12 cores that is 6; going from 2 to 6 took about half the time for a full run on two projects, and on this repository's own gates (about 2,400 mutants, other jobs running) 143 and 184 s instead of 307 and 389 s, each time with the same numbers of killed, survived and timed-out mutants. In CI 2 is the number of cores of the usual hosted runner; more runners than cores only make mutants run out of time. What wins, from the first:

1. `--concurrency <n>` after `--` on the command line (`npm run test:gates:mutation -- --concurrency 1`), which Stryker takes over its config;
2. `concurrency` in the options of `createStrykerGatesConfig`;
3. the default above.

A config that sets `concurrency: 2` keeps 2 everywhere; remove the key to get the default. Setting it to `undefined` gives Stryker's own default instead.

Add `reports/`, `.stryker-tmp/` and `.test-gates-touch-*` (see `test-gates selfcheck`) to `.gitignore`.

### 4. Scripts

```json
{
  "scripts": {
    "test:gates": "test-gates check && jest --config jest.gates.config.js",
    "test:gates:mutation": "test-gates mutation",
    "test:gates:selfcheck": "test-gates selfcheck"
  }
}
```

With Vitest, `test:gates` is `test-gates check && vitest run --config vitest.gates.config.ts`.

Arguments after `--` go to Stryker and nowhere else:

```bash
npm run test:gates:mutation -- --force --concurrency 1
```

### 5. Where to run it

pre-push (husky), only for the subprojects the push touches:

```sh
#!/bin/sh
default_branch=$(git symbolic-ref -q --short refs/remotes/origin/HEAD || echo origin/main)
changed=""
while read -r _local_ref local_sha _remote_ref remote_sha; do
  case "$local_sha" in *[!0]*) ;; *) continue ;; esac   # branch deletion
  if git cat-file -e "$remote_sha^{commit}" 2>/dev/null; then
    base="$remote_sha"
  else
    base=$(git merge-base "$local_sha" "$default_branch" 2>/dev/null || true)
  fi
  if [ -n "$base" ]; then
    changed="$changed
$(git diff --name-only "$base" "$local_sha")"
  else
    changed="$changed
$(git ls-tree -r --name-only "$local_sha")"
  fi
done

for project in backend frontend; do
  printf '%s\n' "$changed" | grep -q "^$project/" || continue
  (cd "$project" && npm run --silent test:gates && npm run --silent test:gates:mutation -- --affected) || exit 1
done
```

CI (GitHub Actions), one job per subproject, no database service needed:

```yaml
test-gates:
  runs-on: ubuntu-latest
  defaults:
    run:
      working-directory: backend
  steps:
    - uses: actions/checkout@v4
    - uses: actions/setup-node@v4
      with:
        node-version-file: backend/.node-version
        cache: npm
        cache-dependency-path: backend/package-lock.json
    - run: npm ci
    - run: npm run test:gates
    - run: npm run test:gates:selfcheck
    - run: npm run test:gates:mutation
```

When the negative control takes too long with many gates, run it as a job of its own, in parts (`--shard`, see `test-gates selfcheck` under [Commands](#commands)):

```yaml
test-gates-selfcheck:
  runs-on: ubuntu-latest
  strategy:
    fail-fast: false
    matrix:
      part: [1, 2, 3, 4]
  defaults:
    run:
      working-directory: backend
  steps:
    # checkout, setup-node and npm ci as above
    - run: npm run test:gates:selfcheck -- --shard ${{ matrix.part }}/4
```

The number of parts is written twice, in `matrix.part` and after the `/`; keep the two in step. The `test:gates:selfcheck` script must not itself end in `-- <gate command>`, or the option would land behind it (which is refused); put the command into `settings.gateCommand` instead.

## Commands

All commands take `--dir <subproject>` (default: the current directory). `test-gates -h` (`--help`) prints the usage and `test-gates -v` (`--version`) the version.

| Exit code | Meaning                                                                    |
| --------- | -------------------------------------------------------------------------- |
| 0         | Passed                                                                     |
| 1         | Violations found, or a run that could not be judged (e.g. missing report)  |
| 2         | Wrong usage, or `test-gates.json` is missing, broken or has an unknown key |

### `test-gates check`

Static checks, before the gate run. Reports every violation as `file:line: reason`.

- Every gate exists, and so does its spec. **The check is case-sensitive** even on macOS and Windows, because CI on Linux is.
- No path is listed twice, or in both `gates` and `candidates`. Candidates exist.
- A gate has no decorator (`@Name(` at the start of a line) and no runtime import of a framework, database client or SDK. `import type` is ignored.
- A gate does not read `process.env` (since 0.3.0). What comes from the environment is an input: take it as an argument.
- A gate and its spec have no coverage ignore directive (`istanbul ignore`, `c8 ignore`, `v8 ignore`).
- A spec has no `.skip`, `.only`, `.todo`, `xit`, `xdescribe`, `fit`, `fdescribe`, `.skipIf`, `.runIf`, `.fails`.
- A spec does not `jest.mock` / `vi.mock` the module it is supposed to test.
- A gate has no `Stryker disable` / `Stryker restore` comment. Such a comment turns off a whole line for a whole mutator, which takes non-equivalent mutants out with it.
- `equivalentMutants` entries are well formed and each has a `reason`.
- The Stryker config does not use `excludedMutations`, `ignoreStatic` or `ignorers`.
- A Vitest gate run below Vitest 4 does not use the plain v8 coverage provider (since 0.3.0), see [Vitest: v8 or istanbul](#vitest-v8-or-istanbul).

### `test-gates mutation [--gate <path>… | --shard <index>/<total>] [--affected] [-- <stryker arguments>]`

Runs `stryker run <config>` from the project's own `node_modules`, then judges the JSON report (see `mutation-result`). Unknown arguments, and everything after `--`, are handed to Stryker. If Stryker itself fails, the exit code is 1 and nothing is judged. A report from an earlier run is deleted first, so a run that writes none cannot pass on old results.

#### When the results of the last run are reused

In Stryker's incremental mode (the helper turns it on) a run reuses the old result of a mutant when the text at the place of the mutant is the same and a test that killed it is the same. That is less than it sounds. Measured with Stryker 10, with Jest and with Vitest, in projects written for this; each time the incremental run reused the old "Killed" and passed, and `--force` found survivors:

- an assertion weakened in a file that the spec imports (111 of 111 results reused; three survivors),
- **the gate itself changed, on another line than the mutant**: a helper in the same file that the mutated comparison goes through (10 of 12 results reused; two survivors).

So the incremental file can only be trusted when nothing at all changed. `test-gates mutation` keeps a record next to it (`reports/stryker-incremental.json.test-gates.json`) of everything the run depended on, and compares it before the next run. When something differs, or there is no record, it adds `--force` and says why:

```
test-gates mutation: running every mutant again (--force), the results of the last run are not reused: changed since the last run: src/expect-true.ts
```

What is left of incremental mode is the run after no change: a push that does not touch the subproject, a run repeated after a failure elsewhere. That one takes seconds.

What is compared:

- Every file of the subproject: gates, specs, other sources, helpers of the specs, configs, `test-gates.json`, the lock file.
- The files directly in the directories above the subproject, up to the root of the repository: the lock file and the shared configs of a monorepo. Also the files in a `patches/` directory of the subproject or of a directory above it (patch-package).
- Packages of the same repository that are linked into `node_modules`, and directories outside the subproject that a file leads to, with a link or with a relative path (`../../pricing-kit/rounding/half-up`). A path that starts at the directory of its own file is followed as well, whether it is written as a template (`` `${__dirname}/../pricing-kit` ``) or as parts handed to `path.join` or `path.resolve` (`__dirname, '..', 'pricing-kit'`, also with `import.meta.dirname`). A plain relative path is taken both from the directory of its file (an import) and from the subproject, where the run starts (`readFileSync`, `path.resolve`), wherever something is there: `readFileSync('../shared-data/rates.json')` in `src/fee.spec.ts` reads the `shared-data` next to the subproject. Where what is there from the subproject lies outside the repository, reuse is off, as for any path there; where it is a directory that holds the repository (a way up to the top in a nested file), every file of the repository is compared. When nothing is there from either, a file that appears later at one of them makes the run a full one. A path that leads back into the subproject adds nothing, and so does a plain path to a file directly in a directory above the subproject (`"extends": "../../tsconfig.base.json"`): that file is compared anyway.
- When a path cannot be followed, every file of the repository is compared: when its start is not known (`<rootDir>/../pricing-kit`, an alias such as `@/../shared`, `'..'` after anything but the directory of the file), when a part after it is not known (`join(__dirname, '..', name)`, `join(resolve(__dirname, '..'), name)`, a way up after a placeholder), and when a plain relative path leads to a directory above the subproject (`'..'`, `'../..'`), or to a file in one that is not there (`'../tsconfig.missing.json'`).
- Files written for people to read (`.md`, `.markdown`, `.txt`, `.rst`, `.adoc`, `.html`, such as the report of Stryker) are compared, but the paths in them are not followed. Every other file is searched, whatever its extension.
- When the config of the test runner is made with this package's helper (`createJestGatesConfig` or `createVitestGatesConfig`, which run the specs of the gates and no others), only the files of the subproject that the run loads are searched: the Stryker config, the runner config and the files it names (a setup file), the gates and their specs, `test-gates.json`, `tsconfig*.json`, `jsconfig*.json`, the Babel and SWC configs, the files below a root `__mocks__/` and the mock next to a loaded file, what those configs name (in a script, any path as text, such as a setup file; in `tsconfig.json` or `.babelrc`, what it extends and the plugins and presets it names, and what those name in turn), and everything those import, also what a component (`.vue`, `.svelte`, `.astro`, `.mdx`) imports. The other files of the subproject are compared, but a path in them is not followed: `package.json` (its scripts, and a runner config in it that the helper's config replaces), a lint config, the settings of an editor, the config of another test run, a component no gate loads. An import of an alias that `settings.importAliases` does not name (one that the runner config maps) loads every file of the subproject whose path ends as the import does (`@shared/money/fee` loads `src/money/fee.ts`); when none does, it leads out of the subproject, to where the config that maps it points. An import of an alias with the extension of the compiled file (`@shared/fee.js`) leads to `fee.ts` as well, and one of a single part (`@helper`, `#config`) to the files of that name. Every file is searched when a loaded file imports a module whose path is not written out, when the runner config is not made with the helper, when what the runner config exports is not what the helper returns (merged with another config after it, changed after the call), and when the runner config or a file it is put together from names `projects` or `workspace` outside of a comment: then it may run more than the specs of the gates. Another config spread into the helper's options is fine: the helper sets the specs after them. A file the run loads in this way is compared also when git ignores it (generated code, fixtures that are downloaded), and the paths in it are followed. The reports of Stryker (the files of its HTML and JSON reporters, `reports/mutation/mutation.html` and `reports/mutation/mutation.json` unless the config names others) and what its `ignorePatterns` leave out (`.eslintcache`, `tsconfig.tsbuildinfo`; nothing, where one of them takes files back with `!`) are not taken for files the run loads, though the Stryker config names them; the reports are not compared at all.
- A path that leads outside of the repository to nothing is compared as missing: a path from a config that is meant for the sandbox of Stryker (`path.resolve(__dirname, '../../../shared')`, which from the subproject itself leads above the repository). Once something is there, reuse is off, as for any path outside the repository.
- What is installed (`node_modules/.package-lock.json`, or what yarn and pnpm write in its place), the versions of Node.js (the one this tool runs on, and the one on `PATH`, which starts `node_modules/.bin/stryker`), of this package, of Stryker and of the test runners, and the arguments handed to Stryker.
- The incremental file itself: it has to be the one the recorded run wrote.

With git, "every file" is what git tracks plus the untracked files it does not ignore, and, with the helper's runner config, the files git ignores that the run loads. In a git hook of a linked worktree, git sets `GIT_DIR` and not `GIT_WORK_TREE`; then git would take the subproject for the top of the repository, so test-gates calls git without `GIT_DIR` in that case and lets it find the repository from the subproject. Without git, or when git ignores the subproject, every file is read except `node_modules`, `.git` and what the run writes itself, up to the nearest directory that has a `.git` entry, else the topmost one that declares workspaces, else only the subproject. Such a listing also contains what git would ignore (coverage output, an HTML report, logs), so a file that changes between two runs makes every run a full one; reuse is meant for a checkout with git.

The record is removed before each run and written only after a run that Stryker ended without an error and in which it wrote the incremental file, so a run that failed, was interrupted or was a dry run is followed by a full one. A run that is given `--force` is not changed. When Stryker does not run in incremental mode, nothing is recorded or compared.

**A new linked worktree** (`git worktree add`) has neither an incremental file nor a record, since git ignores both. When it has neither, `test-gates mutation` starts from those of the main worktree, so that the first run there need not be one of every mutant. The incremental file of the main worktree is copied into place, and its record is compared with the files of the new worktree as if it were its own: a file that differs (another branch, a change) counts as changed, with or without `--affected`. The files of the main worktree are never written; the run writes its own record, and the next one uses that. The first line of the run says so:

```
test-gates mutation: this worktree has no record of its own, so it starts from the one of the main worktree (/work/shop)
```

Nothing is taken from the main worktree with `--gate`, with `--force` (or `force` in the Stryker config), or inside a Stryker sandbox; other linked worktrees are not looked at. Only the files git lists are compared, and a file git ignores that a blind gate reads (an `.env` read with `readFileSync`, see `--affected` below) is not, while each worktree has its own as a rule. So a blind gate never takes its results over from the main worktree: with `--affected` it is run again, and the others are told apart as usual. Without `--affected`, a blind gate makes the run one of every mutant, and so does a project where the gates cannot be told apart (a test runner `--affected` does not know, for one). `test-gates doctor` says beforehand whether the next run starts from the main worktree.

The paths that leave the subproject are found by text, in every file that is compared but those written for people and, with the helper's runner config, those of the subproject that the run does not load. The search errs towards comparing too much: text that merely looks like such a path widens the comparison, and a path or a link to a directory that exists outside the repository turns reuse off, with the file and the path as it is written named in the message. There are two exceptions, where the path is known: a path from the directory of the file that ends in a directory above the subproject (`path.resolve(__dirname, '..')` in a file at the top of the subproject) adds only the files directly in that directory, and a plain path to a file that is directly in such a directory (`'../../tsconfig.base.json'`) adds only that file, and what that file points at with a path from its own directory (`"extends": "./configs/strict.json"`) or with `..`, followed in the same way. Both are compared anyway (see the last two points of the list below).

The comparison loads the Stryker config in a process of its own, to see where the incremental file is, and reads and hashes those files before each run. Timed with a stand-in for Stryker, so that only this tool is measured, in a project of 5,200 files written for the measurement: 0.13 s without the comparison, 0.44 to 0.55 s with it (medians of three rounds; other jobs were running on the machine).

What it does not see, and what therefore still needs `-- --force` by hand, or CI, where the run should always be a full one:

- files git ignores that the run reads without importing them (`.env` read by `dotenv`, a JSON file read with `readFileSync`), and every file git ignores when the runner config is not made with the helper (build output that a spec or a config loads),
- environment variables, the clock, the network, and a Stryker config that reads them or the command line to decide about incremental mode,
- files outside the subproject that are reached without a link and without `..` in a path: an absolute path, an alias defined in a config above the subproject (in that case every file of the repository is compared only if the subproject points at that config with a relative path),
- changes inside `node_modules` that leave the files of the package manager as they were,
- paths in files written for people (`.md`, `.txt`, `.html` and the like): a script that reads a path out of a README,
- with the helper's runner config, paths in a file of the subproject that the run does not load as a module: a file that a loaded one reads as data (`readFileSync`) and takes a path out of, and a config that a package reads by its name and that is not among those listed above (`next.config.js` read by `next/jest`, for example, or a Babel config kept in the `babel` key of `package.json`),
- with the helper's runner config, what a component uses without importing it (a component that a plugin registers), and the paths in it,
- a path outside the repository to nothing, to which something is added that starts with the same text and continues the last part of its name (`'../../../shared' + '-kit'`),
- what is read below a directory above the subproject when the path to that directory is kept in a variable and the rest is added elsewhere: `const top = path.resolve(__dirname, '..')` in one place and `path.join(top, 'shared', name)` in another, or a path to such a directory handed to a tool that reads below it.

#### Sandboxes left by an interrupted run

Stryker runs the tests in copies of the subproject (`.stryker-tmp/sandbox-*`, below its `tempDirName`) and removes them at the end. A run that is interrupted (Ctrl-C, a killed process) leaves them, and every tool that walks the subproject finds a copy of each file in them: a test runner, a linter, a script. So before Stryker starts, `test-gates mutation` removes every `sandbox-*` there and says how many. While Stryker runs, it keeps a marker `test-gates-run-<pid>` in the same directory, with the pid of its process and when that process started, and removes it at the end.

It removes nothing:

- when the Stryker config sets `cleanTempDir: false`: the sandboxes are kept on purpose,
- when the temp directory is not a directory inside the subproject (a `tempDirName` outside it, or a link out of it),
- while another run of `test-gates mutation` is going on in the subproject: a marker whose process is still there, and started when the marker says (within a few seconds: on Linux two prints of the same start can differ by a second). The names of the sandboxes are random, so which one belongs to that run cannot be told, and none is removed. A process that has the pid of a marker but started at another time is not that run; where the start cannot be read (no `ps`), a process with the pid is taken for the run.

**A Stryker started by hand (`npx stryker run`) has no marker.** If `test-gates mutation` starts in the same subproject while it runs, it removes the sandbox of that Stryker, which then fails. Do not run the two at the same time; they would also write the same report and incremental file.

`test-gates doctor` notes sandboxes that are left: that the next run removes them, that they are in use by a run going on (with its pid), or, with `cleanTempDir: false` or a temp directory outside the subproject, that they have to be removed by hand.

#### `--gate <path>`: only the mutants of one gate

While working on one gate, `test-gates mutation --gate src/pricing/shipping-fee.ts` runs the mutants of that gate only (it hands the path to Stryker as `--mutate`) and judges that gate only. The option can be given more than once; the path is written as in `test-gates.json`.

**It is not the final check, and the last line says so.** A change in one gate, in its spec or in a file they import can make a mutant of **another** gate survive, and the mutants of that other gate are not run. `test/incremental-reuse.test.ts` has such a project, with a real Stryker: the spec of one gate compares its result through a function of another gate; that function is changed to tell less apart, together with its own spec. Every mutant of the changed gate is still killed. Running only those and taking over the old results of the other gate from Stryker's incremental file passes. The run of every gate finds the survivor in the other gate.

So a run with `--gate`

- judges the named gates and no other (the report of such a run can hold old results of the other gates, which Stryker takes over from its incremental file),
- takes nothing over from an earlier run: it adds `--force`, and removes the record of the last run, so the next run without `--gate` is one of every mutant,
- removes the JSON report after it is judged, so that `mutation-result` cannot take it for the report of a full run,
- ends its last line with `Only 1 of 9 gate(s) were run and judged (--gate), and a change in one gate can make a mutant of another survive: run without --gate for the final check`,
- **is refused when `CI` is set** in the environment (to anything but an empty value, `false` or `0`), with exit code 2, like `selfcheck --quick`.

`--gate` is written before `--`, and cannot be combined with a `--mutate` of your own.

#### `--shard <index>/<total>`: the mutants of one part of the gates, for parallel CI jobs

When the mutation run takes too long for one CI job, split it: `test-gates mutation --shard 2/4` runs the mutants of part 2 of 4 (the index starts at 1) and judges those gates. Unlike `--gate` it is for the final check, so **it is accepted when `CI` is set**. **One part that passes says nothing about the gates of the other parts**: the check is complete only when every part has run and passed.

- The gates are dealt out in turn in the order of `test-gates.json`: the gate at position `k` (from 0) belongs to part `k % total + 1`. This is the assignment of `selfcheck --shard` too, so the same `--shard i/n` takes the same gates in both commands. The parts are disjoint and together every gate exactly once.
- More parts than gates is an error (exit code 2), as in `selfcheck`: a part without a gate would pass without checking anything.
- The gates of the part are handed to Stryker as `--mutate` and judged; the last line says which part it was (`Only part 2/4 (3 of 11 gate(s)) was run and judged (--shard)`). `--shard 1/1` is a run of every gate, and says so. Every mutant of the gates is run: the handling of an incremental file is the one of a run without `--shard`, which is not what `--gate` does. The timeouts of the part are run again one at a time (`--concurrency 1`) as in any run, and only for the gates of the part.
- `<index>/<total>` outside `1 <= index <= total`, or not written as two plain numbers, is an error (exit code 2). `--shard` cannot be combined with `--gate`, `--affected` or a `--mutate` of your own, and is written before `--`.

A matrix of a hosted CI, in parts:

```yaml
test-gates-mutation:
  runs-on: ubuntu-latest
  strategy:
    fail-fast: false
    matrix:
      part: [1, 2, 3, 4]
  defaults:
    run:
      working-directory: backend
  steps:
    # checkout, setup-node and npm ci as above
    - run: npm run test:gates:mutation -- --shard ${{ matrix.part }}/4
```

The number of parts is written twice, in `matrix.part` and after the `/`: the two have to be the same, or some gates are run by no job. Make every part a required check (one for each entry of the matrix), so that no part can be left out.

#### `--affected`: run again only the gates a change can affect

Without the option, a change to any file that is compared makes the run one of every mutant. That is the safe answer, but in a pre-push hook that only runs for the subprojects a push touches, it is the answer every time. `test-gates mutation --affected` (`npm run test:gates:mutation -- --affected`) decides gate by gate instead: a gate whose results cannot have changed keeps them, and every mutant of a gate that may have changed is run again. It never relies on Stryker's judgement per mutant, which is what reused the old "Killed" in the measurements above.

The results of a gate depend on

- the gate and every file it imports,
- its own spec, every spec that imports it (directly or through other files), and every spec whose tests covered or killed one of its mutants in the last run, with every file those specs import. A spec that does not load the gate cannot see its mutants: Jest and Vitest give each spec file a module registry of its own. This is the way a change reaches another gate: when the spec of `next` checks its result through the gate `same`, a change of `same` runs `next` again, and so does a weakened spec of `next` for `same`,
- snapshots next to a spec (`__snapshots__/<spec>.snap`) and data a spec or a gate imports.

Imports are followed when they are relative, absolute, or start with a prefix of `settings.importAliases`. An import of types only (`import type`, and `import { type Rate }` where a `tsconfig.json` tells that such imports are dropped: no `verbatimModuleSyntax` or `preserveValueImports` in it or in what it extends) counts where the run may check types: with a checker in the Stryker config, with the typecheck of Vitest, with ts-jest that reports type errors, and where that cannot be told. Where the run only strips types (Vitest, `@swc/jest`, `babel-jest`, ts-jest with `isolatedModules: true` or `diagnostics: false`), it does not count. Paths written as text for the runner (`vi.mock('./rates')`, `jest.createMockFromModule('./rates')`) are followed as well. The query of an import of Vite is not a part of the path: `import page from './page.html?raw'` (also `?url`, `?inline`, `?worker`) leads to `page.html`. A path from the top of the subproject to a page, a document or data, written as text (`'src/page.html'`, `'docs/rates.md'`, `'fixtures/rates.json'`), is followed where such a file is there: a test may read it by that path. A path without an extension leads to the scripts of that name, and to a JSON file of that name (`require('./rates')` to `rates.json`); where there is no script of that name, to its declaration file (`schema.d.ts` for `./schema`), which counts as a config (see below). An import or a name such as `readFileSync` in a comment does not count, but a relative path in quotes is followed wherever it is written, except in an import of types only that does not count. A package is taken to be what the lock file and the versions of the tools say it is, unless it is a link to a package of the same repository: see below.

A change elsewhere decides for every gate:

- **Every mutant is run** after a change of a config (the Stryker config and the config of the test runner, what they import, the setup files and other files they name, `package.json`, `test-gates.json`, `tsconfig*.json`, `*.config.*`, Babel configs, dotfiles, declaration files `.d.ts`, anything below the `__mocks__` at the top of the subproject, and a mock below another `__mocks__` that is named as a package or a builtin module, such as `src/__mocks__/axios.ts`, which Jest can take for the package in every spec), of a lock file or of what is installed, of the tools or of the arguments; after a change of a file at the top of the subproject or outside of it that no gate depends on; after a change of a file whose kind is not known (`.yaml`, `.csv` and the like) that no gate depends on; and after a change of an `index.html` or `index.htm` at any depth that no gate depends on, since a build tool or a test runner may start from a page of that name (Vite, Vitest in a browser). This goes by the name alone: an `index.html` in a report that git does not ignore (`coverage/index.html`) runs every mutant too, and another entry page (`admin.html` of a site of several pages) is a document unless a config names it. Such a file that a gate does depend on runs that gate again, as any other file does. A mock next to a module (`src/__mocks__/rates.ts` for `src/rates.ts`, which `jest.mock('./rates')` and `vi.mock('./rates')` without a factory take) is loaded with that module: a change of it runs again the gates that load the module. One that no gate loads, or one that is gone, runs every mutant.
- **Nothing is run again** for a change of a source, data, a snapshot, a style or an image below the subproject that no gate depends on, or of a document (`.md`, `.txt`, `.html`, `.htm` and the like, such as a page of the docs or an HTML report the run does not write itself). A document that a gate or a spec imports runs that gate again; a page that the runner config names (`browser.testerHtmlPath`) is a config.

When what the gates depend on cannot be told from the text, the run falls back in one of two ways, and the first lines say why.

A file that only reads files no import names makes the gates that depend on it **blind**: a file read at run time (`node:fs`, `node:fs/promises`, `readFileSync`, `readFile`, `fromFile` and `fromURL` of jsdom, `readdirSync`, `toMatchFileSnapshot`, `glob`), or a file that finds where it lies (`__dirname`, `import.meta.url`) and then may read by that path (it calls a function such as `existsSync` or `readFile`, or imports a package other than `path`, `url` and the test runner's, such as `dotenv`: a package is not looked into, so it is taken to read by the path; finding where it lies alone is fine). A gate depends on the file when the gate, a spec of it or what they import loads it. A blind gate is run again after a change of any compared file, and keeps its results only when nothing changed; the other gates are still told apart by what they load. In a subproject where only a few gates load a module that reads a `.env` by a path from `__dirname`, a change of a source runs those few again next to the gates it affects, not every gate (a change of the `.env` itself, a file whose name starts with a dot, still runs every mutant). The first lines count the blind gates that run again, with why:

```text
test-gates mutation --affected: 1 of 4 gate(s) reused, 3 run again
  src/next.ts: changed src/next.ts
  2 gate(s) run again for any change, as what they depend on cannot be told: src/settings.ts uses readFileSync, which can reach files that no import names
```

What may load modules that are not followed, or what concerns every spec, keeps every gate from being told apart: a change runs every mutant. After no change at all the results are reused as they are without the option, so `--affected` is never slower than a run without it. A spec that may load any module may load any gate, so the gates it sees cannot be told. That is the case for an import whose path is not written out (`import(name)`, `require(name)`, strings put together as in `import('./locales/' + lang)`, a template with a value in it, a second argument), an import that leads to no file, a specifier that is neither a file nor an installed package (an alias defined only in a config: name it in `settings.importAliases`), `process.cwd`, `createRequire`, `require.context`, `require.resolve`, `import.meta.glob` and `import.meta.resolve`, an import of `child_process`, `module` or `worker_threads`, a file that finds where it lies and names a mock or starts a worker by that path, a file that is loaded but not compared (git ignores it, and the comparison does not find that the run loads it: see above; a blind gate would not see its change either), a setup file that reads files no import names or loads a gate for every spec, a package of the same repository linked into `node_modules` (`@acme/shared`, also when it lies in the subproject), a component (`.vue`, `.svelte`, `.astro`, `.mdx`), which can use others that it does not import (registered by a plugin), a map of modules that `settings.importAliases` does not name (`resolve.alias` or `test.alias` of Vite, `moduleNameMapper` of Jest, `jsc.paths` of `.swcrc`, and with Vitest tsconfig `paths` other than those of a prefix the runner config maps itself; a map may lead an installed package to a file of the project or give an import more than one target. One that maps the same prefix to the same directory as an alias of the settings, or a part of it, is fine: `'@': path.resolve(__dirname, 'src')`, `{ find: /^@\//, replacement: resolve(__dirname, 'src') + '/' }`, `'^@/(.*)$': '<rootDir>/src/$1'`, `"@/*": ["./src/*"]`. So is a `moduleNameMapper` entry to one fixed module such as a style stub, and a `paths` entry to an installed package. `test-gates doctor` names each map that is not fine, and the alias to add where there is one), a Babel config with `module-resolver`, and a test runner other than Jest and Vitest. Where it is not clear which of the two a cause is, it is taken for one of every gate. Where one name stands for both a script and a TypeScript file (`rate.js` and `rate.ts` for `./rate`), both are followed: runners do not agree on which comes first. A run without `--affected` writes down what each gate depends on as well, so a full run by hand (`-- --force`) does not make the next run with it a full one. Every mutant is also run when there is no record of the last run (a run with `--gate` leaves none), when the record cannot be read or does not say what each gate depends on (a run in CI writes no such part), with `--force`, and **when `CI` is set**: CI keeps running every mutant, and is the final check.

A gate with a survivor or a timeout that the allow lists do not cover is not reused: it runs again until it is clean. A mutant that timed out in the last run is not taken over either, also not in a gate whose other results are, and also not in a run without `--affected` after no change: on a loaded machine a mutant that would survive can time out instead, and a reused timeout would keep that. Those mutants alone are run again (`--mutate` with their ranges); the first lines count them. Only a timeout that an `expectedTimeouts` entry of its gate points at is taken over (matched as the verdict matches it): such a mutant times out on every run, and running it again would only cost the wait for its timeout. An entry says the mutant cannot end, so a listed mutant that would survive is kept as well: list only mutants that never end. The first lines count these apart (`2 mutant(s) that timed out in the last run are taken over: expectedTimeouts lists them`). The run is judged as one of every gate, and its first lines say what was reused:

```
test-gates mutation --affected: 1 of 3 gate(s) reused, 2 run again
  src/same.ts: changed src/same.ts
  src/next.ts: changed src/same.ts
```

To run only some gates, `--affected` hands them to Stryker as `--mutate` with `--force`, and Stryker takes the results of the others over from its incremental file, which has to be the one the recorded run wrote. `--affected` cannot be combined with `--gate` or with a `--mutate` of your own, and is written before `--`. `test/affected-reuse.test.ts` runs each of these cases with a real Stryker.

What it does not see, besides what is listed for the comparison above: a file that a spec or a gate reaches in a way the text does not show and that is not a config by its name (a script that a tool loads by a name built at run time), and a spec that changes what another spec sees (Vitest with `isolate: false`, a shared global set by one spec file and read by another). Keep the CI run without the option.

### `test-gates doctor`

Tells why `test-gates mutation` would run every mutant where it need not, and what to change. It runs neither Stryker nor a test and changes no file: it takes the same snapshot as a mutation run, reads the record of the last run, and looks at the git hooks of the repository (`.husky/pre-push` and `pre-commit`, the hooks git runs, `lefthook.yml`).

```
test-gates doctor: /work/shop/fee-rules (stryker.gates.config.mjs)
  compared: 640 files, 16 outside the subproject, paths followed in the 31 files the run loads
  next run: every mutant, changed since the last run: src/fee.ts
  next run with --affected: 3 of 4 gate(s) reused, 1 run again
    src/fee.ts: changed src/fee.ts
problem: .husky/pre-push runs test-gates mutation without --affected: a change of any file of the subproject runs every mutant
  fix: pass --affected in the hook (npm run test:gates:mutation -- --affected); keep the run in CI without it
test-gates doctor: 1 problem(s) that make runs full ones
```

A **problem** makes runs full ones that need not be: Stryker not in incremental mode, a path that turns reuse off (one that leads outside of the repository to something, or a Stryker config that cannot be loaded), a path that makes every file of the repository part of the comparison (it names the file and the path), a Stryker config that sets `force`, a hook that runs `test-gates mutation` of the subproject without `--affected`, also through its `test:gates:mutation` script, and, when a hook relies on `--affected`, what keeps it from telling the gates apart (a spec that imports a module whose path is not written out, for one, or every gate blind). Where it cannot tell any of them apart, a hook without `--affected` is not taken for a problem, and what keeps it from doing so is a note. Blind gates next to others that are told apart are a note that names them, with why (`with --affected, a change of any file runs 2 of 35 gate(s) again (…)`). A run in a hook is taken to be one of the subproject that its line names (`--dir`, `--prefix`, `-w`, `cd`), else the nearest `cd` before it; a name with a variable in it (`cd "$project"` in a loop over the subprojects), or none, may be one of any subproject. In a branch of `case "$project" in`, and in `for project in fee-rules catalog-site; do … done`, the variable is one of the names written out there, so a hook can give `--affected` to some subprojects and not to others (`fee-rules|catalog-site) … -- --affected ;;`). A pattern or a word that may stand for others (`*`, `app*`, `{a,b}`, `"$@"`) leaves it any subproject, and so does a hook that cannot be read this way (a fall-through `;&`, a `case` without its `esac`); a `cd` in another branch of the same `case` is not taken for the nearest `cd` before the run, and the variable of a `cd` on a line before the run is narrowed only when that line is in the same branch. Each run is judged on its own line, or on its own branch where a line has more than one, and comments are left out. A **note** is worth knowing: that every file of the subproject is searched for paths, and why (a runner config that is not made with the helper, an import whose path is not written out), that no hook runs a mutation run, and that sandboxes are left in the temp directory (see [Sandboxes left by an interrupted run](#sandboxes-left-by-an-interrupted-run)). The exit code is 1 when there is a problem, so that the doctor can run in CI next to the other checks.

### `test-gates mutation-result [--report <path>]`

Judges an existing Stryker JSON report without running Stryker.

| Stryker status                      | Treated as                                                          |
| ----------------------------------- | ------------------------------------------------------------------- |
| `Killed`, `Timeout`                 | Detected                                                            |
| `Survived`, `NoCoverage`            | Survivor. Must match exactly one allowance, otherwise the run fails |
| `RuntimeError`, `CompileError`      | Not evaluable. Counted and shown, does not fail the run             |
| `Ignored`, `Pending`, anything else | Failure. A mutant that was not evaluated proves nothing             |

The run also fails when

- an allowance matches no surviving mutant of this run (stale: the mutant is now killed, or the code changed),
- an allowance matches several mutants and has no `occurrence`,
- two allowances point at the same mutant, or an allowance has no `reason`,
- a gate is missing from the report or has no mutants, or no mutant was evaluated at all,
- the report was made from a different version of a gate than the one on disk.
- a mutant timed out outside `expectedTimeouts`, or more of them than `settings.mutation.maxTimeouts` allows (see [Timeouts](#timeouts)).

`Timeout` counts as detected, but its count is always printed on its own (`detected N (timeout M)`). On a loaded machine mutants time out that would otherwise survive, so a timeout nobody has explained fails the run.

On failure every unallowed survivor is listed as `file:line:column / mutator / original → replacement / occurrence`, followed by a JSON fragment that can be pasted into `equivalentMutants`. The last line gives the real numbers, never a percentage. For the gates of this repository:

```
test-gates mutation: OK (mutants 1702 / detected 1702 (timeout 2) / allowed equivalent 0 / not evaluable 0 / unallowed survivors 0)
```

#### Timeouts

A timeout is a detection only if the mutant really cannot finish. On a loaded machine a mutant that would have survived can time out instead, and the run looks better than it is. Since 0.3.0 a timeout therefore fails the run unless the gate lists it:

```json
{
  "gates": [
    {
      "path": "src/core/args.ts",
      "decides": "…",
      "impact": "…",
      "expectedTimeouts": [
        {
          "mutator": "BlockStatement",
          "original": "{ index = consume(parsed, argv, index, allowed); }",
          "replacement": "{}",
          "reason": "With an empty body the loop index never advances, so the function never returns"
        }
      ]
    }
  ]
}
```

- `expectedTimeouts` (per gate): mutants that turn a loop into one that never ends. Same key as `equivalentMutants` (`mutator` + `original` + `replacement`, `occurrence` when ambiguous, `reason` required).
- `settings.mutation.maxTimeouts`: how many timeouts outside `expectedTimeouts` are tolerated, default `0`. Above it the run fails with exit code 1 and lists every such mutant as `file:line:column / mutator / original → replacement`, with a fragment to paste. Up to 0.2.0 the default was no limit; a project that cannot get its timeouts to zero yet sets a number here and lowers it.

How an `expectedTimeouts` entry is judged:

| The mutant is…           | Result                                              |
| ------------------------ | --------------------------------------------------- |
| `Timeout`                | Accepted, not counted against `maxTimeouts`         |
| `Killed`                 | Accepted                                            |
| `Survived`, `NoCoverage` | Failure: it is not a timeout at all, write the test |
| not in this run          | Failure: stale entry, remove it                     |

`Killed` is accepted on purpose, unlike a stale `equivalentMutants` entry. A mutant that hangs is reported as `Timeout` when Stryker's timer fires first and as `Killed` when the test runner's own per-test timeout fires first; which one wins depends on the load. Failing on `Killed` would make the list flap between two runs of the same code. And nothing is hidden by accepting it: `Killed` is the best possible outcome.

**`test-gates mutation` runs the timeouts of the run once more, one at a time** (since 0.4.3). When more mutants timed out outside `expectedTimeouts` than `settings.mutation.maxTimeouts` allows, so that the run would fail on them, Stryker is started again for those mutants only (`--mutate` with their ranges, `--concurrency 1`, `--force`, after the arguments of the project), and each takes the result of that run before the report is judged:

```
test-gates mutation: 3 mutant(s) timed out outside expectedTimeouts, running them again one at a time (--concurrency 1)
test-gates mutation: 3 mutant(s) that timed out were run again one at a time (--concurrency 1): 3 Killed
```

A mutant that is killed in the run again counts as killed. One that survives there is a survivor and fails the run as any other; the run again hides nothing. One that times out again fails as before: there is only one run again, so a mutant that can never finish costs its timeout twice, and then belongs in `expectedTimeouts`. In incremental mode the run again also writes the incremental file, so the next run takes over the new result and not the old timeout. It runs in CI as well: a hosted runner with two cores times out under its own load too, and the run again only costs the time of the mutants that timed out. Within `maxTimeouts` nothing is run again: the run passes as it is, and a project that tolerates a few timeouts would otherwise pay for the run again every time. If the run again cannot finish, the first run is judged. `mutation-result` judges a report as it is and runs nothing again.

When the run still fails on a timeout, the mutant timed out also when it ran alone: look at it before anything else. Add an entry only for a mutant that can never finish.

`createStrykerGatesConfig` sets Stryker's `maxTestRunnerReuse` to 50 (since 0.3.2; Stryker's own default is 0, one test runner process for the whole run). A mutant that would be killed can also time out for a reason that has nothing to do with the mutant: in a Jest project with a few mutants that never end, the test runner handled about a third as many mutants per minute from the first of them on, for the rest of the run. Mutants that are killed in seconds on their own then timed out, a different set on each full run, and the run took about a quarter of an hour. With a new process every 50 mutants the speed stayed the same to the end, nothing timed out that should not, and the run took less than half as long. Why the runner slows down was not found; the restart only cuts it short. Pass `maxTestRunnerReuse` to the helper to change it.

0.3.1 set `timeoutMS` to 30000 instead. That was the wrong fix and 0.3.2 takes it back: the longer limit let most slow mutants finish, but the same full run then took about three times as long as without it, and in another project mutants that exhaust the heap crashed the test runner before the limit and came back as `RuntimeError`, which is only counted, not failed. `timeoutMS` is Stryker's default (5000) again unless the project sets it.

### `test-gates selfcheck [--all | --first | --gate <path>… | --shard <index>/<total>] [--jobs <n>] [--quick] [-- <gate command>]`

Negative control. For each gate, runs the gate with that gate's spec left out and requires the run to **fail on the coverage threshold of that very file**. A gate that stays green without its spec measures nothing; a run that fails for another reason (a config that does not load) proves nothing either.

The spec to leave out is passed in the environment variable `TEST_GATES_EXCLUDE_SPEC`. The config helpers read it. The gate command is `jest --config jest.gates.config.*` or `vitest run --config vitest.gates.config.*`, whichever config exists; override it with `settings.gateCommand` or after `--`. `--all` (default) checks every gate, `--first` only the first.

**Only the specs that load the gate.** A spec that does not load a gate cannot execute it, so leaving it out does not change the coverage of that gate, nor the verdict. When the gate config uses a helper, the run of each control executes only the specs that load its gate, directly or through other project files (found as for `--jobs`, from the text of the files: `import`, `require`, `jest.mock('./x')` and the like), and measures only that gate. A spec counts as one that loads the gate when not all its imports can be followed, or when one of its files loads a module whose name is computed. Every spec but the gate's own runs, as before, when the gate config does not use a helper, when the gate command has anything but the runner, `--config` and the number of workers (`--setupFiles` adds a file to every run), when `NODE_OPTIONS` loads something first (`--require`, `--import`, `--loader`), when the files the gate config names (a setup file runs with every spec) or a file in a `__mocks__` directory (Jest puts one in for a package a spec imports) load the gate or may load it, or when a file cannot be read. The list of specs to leave out arrives in `TEST_GATES_EXCLUDE_SPECS`, the gate to measure in `TEST_GATES_MEASURE`; a gate config without the helpers that ignores them still runs every spec but one, and the control is judged as before. For most gates no other spec loads them, and their control runs no spec at all. What this takes for granted: the graph is read from the text of the project files, so a gate that a spec reaches only through a package is not seen; and a spec that covers more of a gate only because a spec that does not load it ran before (a file it wrote, a global it set with isolation turned off) covers less in the control, which can then hold where a run of every spec would not. Specs that depend on each other in that way are the same risk `--quick` takes (below).

**`--quick`: one run for the gates that only their own spec touches.** A run of the gate command for every gate executes, without the helpers, the specs of all the other gates each time, and takes minutes with many gates (see [Cost](#cost-and-how-to-use-strykers-incremental-mode)). With `--quick` and three gates or more, `selfcheck` starts with a full gate run in which the config helpers write down, for each spec file, what it executed of each gate. Leaving out the spec of a gate changes the coverage of that gate only by what its spec executed of it. So for a gate that no other spec touched, the result does not depend on which other specs are left out with it, and all those gates lose their specs in **one** run. Each of them is judged in that run as it is in a run of its own: the run has to fail, and it has to report the coverage threshold of that very file.

**It is an option, not the default, because it takes one thing for granted: that a spec executes the same code whichever other specs run with it.** A spec that covers another gate only while that gate's spec is away is not caught by any note of a full run; the run per gate catches it, because it really leaves that one spec out. Specs of pure modules do not behave that way, and the ones that could (they read `process.env`, also the variables of `selfcheck` itself, or files, a child process, the network) are recognised by their text and switch the shared run off. That is a search by text in the spec files only, not in what they import, and it cannot be made complete. Two hunts for counterexamples found projects in which `--quick` reports every control as holding and the plain run does not, with nothing in the text of a spec: a helper that keeps state in the process (it changes a setting of a Node.js core module once; with Jest that state is shared by the spec files of one worker, so whether a later spec has to do it again, and thereby executes another gate, depends on which spec ran before it, and with the default number of workers even on Jest's cache of run times), and a helper that keeps a cache on disk which one spec fills and another reads. In each of them a spec covers a gate only while that gate's spec is away. No way of taking notes from one full run can see that.

So a control that `--quick` reports as holding is not the last word; one that it reports as not holding is, because that one was run on its own. The output says so: such a line ends in `, in the shared run)`, and the last line names how many there were and asks for a run without `--quick`. **With `CI` set in the environment (to anything but an empty value, `false` or `0`), `--quick` is refused** (exit code 2): where the run is the gate itself, it has to be the full one. Most hosted CI services set `CI`; some CI systems do not set it at all, and there the job has to export `CI=true` itself, or simply not use the option.

| Where                                                   | Run                                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| while working on one gate                               | `selfcheck --gate <path>`                                                             |
| before a push, when CI runs the gates too               | `selfcheck --quick`                                                                   |
| before a push, when that hook is the only gate there is | `selfcheck`                                                                           |
| CI                                                      | `selfcheck`, with `--shard <index>/<total>` over parallel jobs when it takes too long |

The notes are taken from what the runner itself counts for a spec file, after the file has run to its end: with Jest, the coverage a reporter is given for the file; with Vitest, what the worker hands to the istanbul coverage provider. All of it rests on the notes being complete: an execution that is missing from the note of a spec could make a gate look untouched. So the notes are used only within three limits, and outside of them every gate gets a run of its own, as before, with the reason on the first line (`test-gates selfcheck: a run of the gate command for every gate (…)`).

1. **Only for the runs it is verified with.** This table is the list; it is also `VERIFIED_RUNS` in the code, and `test/selfcheck-runners-*.test.ts` compares the shared run with a run per gate for every row.

   | Runner | Versions | Coverage                       | Pool                         | Other                                  |
   | ------ | -------- | ------------------------------ | ---------------------------- | -------------------------------------- |
   | Jest   | 30.5     | `babel` (what the helper sets) | —                            | one project                            |
   | Vitest | 3.2      | `istanbul`                     | `forks` (default), `threads` | `isolate: true` (default), one project |

   Another minor version, another provider or pool, spec files that share their modules, a workspace with several projects: a run per gate. The Vitest wrapper also checks what it relies on while it runs (the provider has `onAfterSuiteRun` and `initialize`; every hand-over of coverage names exactly one spec file) and reports a deviation, which has the same effect. Vitest 4.1 was tried by hand on three of the cases below and agreed; it is not in the table because the tests of this repository do not run it.

2. **Only when the notes account for what the runner counted.** The same run writes the runner's own total (its JSON coverage report). For every gate, the executions in the notes of all specs are added up and compared with that total: every function, every branch arm and every statement. An execution that happened after a note was taken, or that no note has, shows as a total above the sum; then no note is trusted. (Checked with notes taken too early, the way the first version of this took them: a cleanup function returned by `beforeAll`, and an `afterAll` with the hooks in the order written, are both refused.) Where the two cannot be compared for a gate, because the report puts the counters back onto the source through a source map and the functions do not line up, that gate gets its own run.

3. **Only on a gate run that passes.** A failing test or a gate below 100% in the full run: a run per gate.

A gate also keeps a run of its own when another spec touches it (it imports the gate, a setup file calls it, an `afterAll` or a cleanup function calls it), when its own spec is not seen to touch it, or when the shared run does not confirm it. And every gate does when

- the gate config does not use the helpers (the list of specs to leave out arrives in `TEST_GATES_EXCLUDE_SPECS` as a JSON list, the directory for the notes in `TEST_GATES_TOUCH_DIR`),
- Vitest measures with the v8 provider, which the helper cannot wrap. **v8 is the default of `createVitestGatesConfig`**: the shared run needs `coverageProvider: 'istanbul'` (see [Vitest: v8 or istanbul](#vitest-v8-or-istanbul), which recommends it for another reason),
- `settings.selfcheck.failurePattern` does not contain `{gate}`, or a gate has no single spec.

When the gate command is `jest` or `vitest` and the version installed is outside of the table, or the gate command is the one derived from the gate config and that config does not name the helper (or, for Vitest, `istanbul`), this is known beforehand and the run for the notes is not started. Otherwise that run was one run for nothing, also in every part of `--shard`.

With Jest and Vitest, and specs that do not depend on each other, the lines printed and the exit code are those of the run per gate. (A gate command of your own whose exit code says what failed would show the code of the shared run in the `✓` lines.) The two are compared with a real Jest and a real Vitest in `test/selfcheck-runners-*.test.ts`, for a gate that the spec of another gate covers, one that two other specs cover between them, one that another spec covers in part, one whose top-level code runs when another spec loads it, one that a setup file calls, one that another spec replaces with a mock, one that another spec calls in `afterAll` (with Vitest's hooks in the order written), and one that another spec calls in a cleanup function returned by `beforeAll`.

During the first run a directory `.test-gates-touch-…` exists in the subproject (Vitest loads the wrapped provider from there). It is removed when the run ends. A run that is interrupted leaves it behind; a later `selfcheck` removes what is older than an hour. Add `.test-gates-touch-*` to `.gitignore`.

**`--jobs <n>`: `<n>` negative controls at the same time.** The default is 1, one at a time. With `--jobs 4`, four runs of the gate command are under way at any moment, each for another gate. A control stays what it is: a run of the gate command with the spec of one gate left out, and of that one only. What `--jobs` adds is other runs on the same machine, and a run can be disturbed by them. Two things are therefore asked, one before the runs start and one of each run.

_Before the runs start_, the gate command and its config must be known, and for each control the files of its run that can change what it reports must not be seen to reach outside of their process. A spec whose helper takes a lock on a file, listens on a fixed port or looks at the clock can quietly do less while another run is there, and then a gate that this spec covers looks as if only its own spec covered it. Nothing in the output of such a run tells. A spec can only cover a gate it loads, and the control of a gate leaves out the spec of that gate. So the control of a gate is started next to others unless, in its run,

- a spec of another gate loads the gate (directly or through other files), and that spec or a file it loads reaches outside;
- a spec of another gate may load any gate: one of its imports cannot be followed, or one of its files loads a module whose name is computed;
- a script the gate config names (a setup file, a reporter; also in the project files the config imports) reaches outside or cannot be followed: those run with every spec, so this keeps every control on its own.

A spec that reaches outside but loads no other gate, which is what the spec of a gate that needs a clock, a file or a package usually is, keeps no control from running next to others; it is left out of the run of its own gate. A file reaches outside when it

- mentions `process.`, `globalThis`, `global.` or `import.meta.env`; the clock or a wait (`Date.now`, `new Date()`, `performance.now`, `setTimeout`, `setInterval`, `setImmediate`, `waitFor`, `waitUntil`, `expect.poll`, `retryTimes`, `retry:`); the network (`fetch(`, `WebSocket`, `XMLHttpRequest`); or `navigator`, `Atomics`, `WeakRef`, `FinalizationRegistry`, `eval(`, `Function(`,
- imports a built-in module of Node.js other than `path`, `url`, `querystring`, `string_decoder`, `punycode`, `assert`, `util/types` and `crypto` (these only compute, and a use of `crypto.setFips`, `setEngine`, `setDefaultEncoding` or `DEFAULT_ENCODING` still counts; a project cannot vouch for another built-in module by its name): with Jest the spec files of one worker share the objects of the built-in modules, so a setting that one spec changes there is seen by the next, and which spec comes next depends on Jest's cache of run times,
- imports a package other than the runner's (`vitest`, `@jest/globals`). Packages are not looked into. With `settings.imports.mode: "allowlist"`, the packages that `settings.imports.allow` lists by name are taken too: the project already vouches for them as imports of a gate,
- loads a module whose name is computed.

The controls kept apart run one at a time after the others. The first lines name every one of them: a line for each spec (or the gate config) that keeps controls apart, with the gates whose controls it keeps apart and every file of it that reaches outside:

```
test-gates selfcheck: 2 of 30 negative control(s) run one at a time, since in their runs something that loads the gate also loads a file that may meet what another run is doing:
  src/tax.ts, src/age.ts: loaded by src/fee.spec.ts, in which src/support/lock.ts imports node:fs
```

Every control runs on its own, and the first line says why, when the gate command is anything but `jest` or `vitest run` with `--config` and options for the number of workers (`--runInBand`, `-i`, `--ci`, `--maxWorkers`, `-w` for Jest; `--no-file-parallelism`, `--fileParallelism=false`, `--maxWorkers`, `--minWorkers`, `--pool=forks`, `--pool=threads` for Vitest), when the gate config does not use the helper, and with `settings.selfcheck.failurePattern`:

```
test-gates selfcheck: one negative control at a time (the gate config does not use createVitestGatesConfig)
```

This is a search by text: a comment that names `setTimeout` counts, and `new Date('2024-01-01')` does not. Nor does the text of a string in quotes, such as `'retry: {count}'` in a file of messages, when it is surely a string: it opens where a value starts, closes on its line, and a value may end after it. The text of a template (`` `retry: 1` ``) counts, since it may hold code, and so does a string in quotes that holds `${`, which may be part of a template. Which spec loads which gate is also read from the text: the imports, also those of a component (`.vue`, `.svelte`, `.astro`, `.mdx`), and paths handed to the runner (`vi.mock('./rates')`). A spec that loads modules by a name it computes, or by `import.meta.glob`, or that loads a component (which can use others that it does not import), may load any gate. A package that loads files of the project by itself (by a glob, for one) is not seen to load them.

_Of each run next to others_, the result is taken only when the control held and the runner itself sums the run up as undisturbed: every spec file but the one left out passed, every test passed and none was skipped (` Test Files  13 passed (13)` and `Tests  14 passed (14)` of Vitest, `Test Suites: 13 passed, 13 total` and `Tests: 14 passed, 14 total` of Jest), every threshold the run reports is that of this gate, the process ended by itself, and no other line speaks of a failure, a timeout, an error or a retry. Anything less (a test that timed out under the load, a reporter that prints no summary) and the control is run again on its own after the others have ended, and that run counts. So a control that does **not** hold is always reported from a run of its own, with the output of that run. The first line says how many controls were run again:

```
test-gates selfcheck: 4 of 14 negative control(s) did not hold cleanly next to others and run again on their own
```

Each of the `<n>` lines of runs has a directory of its own, outside of the project, for what the coverage tool writes and for the cache of the runner. It is given on the command line (`--coverage.reportsDirectory` and `--no-cache` for Vitest, `--coverageDirectory` and `--cacheDirectory` for Jest), which wins over the gate config, and removed when the command ends. Vitest keeps the coverage of every spec file in that directory until the run ends, and empties it when a run starts: two runs in one directory read each other's files and report a gate at 0% whose spec ran. That is why a gate command with any other argument is not run at the same time; it could name such a place itself.

The directories are made in the temporary directory of the system (`TMPDIR`). When none can be made there, every control runs one at a time, and the first line says why:

```
test-gates selfcheck: one negative control at a time (no directory for the runs next to others could be made in /tmp)
```

**Why the default stays 1.** What `--jobs` reports was compared with one control at a time in `test/selfcheck-runners-*.test.ts`, with a real Jest and a real Vitest (both pools), for the project described above for `--quick`: the same lines and the same exit code, TBD-STRESS. A hunt for projects in which the two differ found six, all of the same kind: a control that does not hold on its own, reported as holding with `--jobs`.

| What the project does                                                                                                | What now keeps it from being reported as holding                             |
| -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| a helper of a spec takes a lock on a file and, when another run has it, leaves out the calls that cover another gate | the helper imports `fs`: that control on its own                             |
| the same with a server on a fixed port                                                                               | the helper imports `net`: that control on its own                            |
| the same in a setup file named in the gate config                                                                    | the files the gate config names are read too: every control on its own       |
| a test skips itself when it does not get the lock (the lock is taken inside a package)                               | the summary of the run says `1 skipped`: that control runs again on its own  |
| with Jest, a test fails there, and a reporter of the project prints no failures                                      | there is no summary that says all passed: that control runs again on its own |
| with Vitest, the gate command names the coverage directory, so all runs share it                                     | a gate command with such an argument: one control at a time                  |

The first three and the last are in `test/cli.test.ts`, the other two in `test/selfcheck-runners-*.test.ts` with the real runners. One kind is left, and it is the reason for the default: **a package the project vouches for that reaches outside of its process after all**, and quietly. With the lock of the fourth row taken inside a package listed in `settings.imports.allow`, and the test neither skipped nor failed but simply doing less, `--jobs` still reports the control as holding. Code that hides what it uses (a property of `globalThis` is found, a name put together from strings is not) is the same kind. No search by text closes that, so `--jobs` is for projects whose specs are what the specs of pure modules usually are: calls of the gate with fixed values.

A second kind came out of a check afterwards. `--jobs` leaves out of the shared runs the specs that use the clock or timers, but it finds them by a list of names, so a spec that measures elapsed time in a way that is not on the list (`+new Date`, `AbortSignal.timeout`, `performance.mark`, or a package the project vouches for) is not seen. If which path such a spec takes depends on how long something took, the lines it covers change with the load, and a control that does not hold one at a time can be counted as holding with `--jobs`. Do the final check without `--jobs`.

That the controls kept apart are chosen one by one, rather than all of them for any file that reaches outside, does not make `--jobs` safer or less safe for a control that runs next to others: what can disturb it is looked for in the same files as before, those of the specs that load its gate and those the gate config names. It makes the option work in projects where some specs need a clock, a file or a package. Before, a single such file anywhere kept every control on its own. `test/selfcheck-runners-*.test.ts` has a project of five gates, with a real Jest and a real Vitest, in which a spec that reads files loads another gate: that control runs on its own, the others next to each other, and the lines and the exit code are those of one control at a time, also for a gate that another spec covers.

**The runs share the cores.** Every run starts its own workers, and both runners take about as many as the machine has cores, so `--jobs 4` alone would start four times that many processes. So each run next to others gets `--maxWorkers=<cores / runs>` (at least 1) added to its gate command, where the cores are what `os.availableParallelism()` says and the runs are those under way at the same time (`<n>`, or the number of controls when there are fewer). On 12 cores with `--jobs 4` that is `--maxWorkers=3`; on a hosted CI runner with 2 cores it is 1. When the gate command already says how many workers a run may use (Jest `--runInBand`, `-i`, `--maxWorkers`, `-w`; Vitest `--no-file-parallelism`, `--fileParallelism=false`, `--maxWorkers`, `--minWorkers`), or the gate config names one of `maxWorkers`, `minWorkers`, `maxThreads`, `minThreads`, `maxForks`, `minForks`, `fileParallelism`, `singleThread` or `singleFork`, nothing is added and that number counts. (Only the file the gate command names with `--config` is read for that: a setting in a file it imports is not seen, and `--maxWorkers` on the command line then wins over it.) With `--jobs 1`, and for a control that runs again on its own, the gate command is run as it is.

**With the other options.** `--jobs` applies to the gates that are selected: to the part of `--shard`, to the gates of `--gate`. With `--first` or a single `--gate` there is one control and nothing to run at the same time. With `--quick`, the shared run comes first and `--jobs` applies to the controls it leaves. Unlike `--quick`, `--jobs` is not refused in CI: within the limits above a control is judged from a run that left out its spec and nothing else. On machines of a hosted CI with two cores, `--shard` over parallel jobs gains more.

**A part of the gates.** Two options run only a part. A gate gets the same verdict in a part as in the whole run.

- `--shard <index>/<total>` splits the gates into `<total>` parts and checks part `<index>` (from 1). The parts are disjoint, and together they are every gate: the gates are dealt out in the order of `test-gates.json`. This is for parallel CI jobs; **every index has to run**, a single part says nothing about the gates of the others. More parts than gates is an error (exit code 2), because a part without a gate would pass without checking anything.
- `--gate <path>` checks only that gate and can be given more than once. The path is written as in `test-gates.json`; a path that is not a gate there is an error (exit code 2).

`--all`, `--first`, `--gate` and `--shard` cannot be combined, and `--shard` can be given only once. `--gate` and `--shard` win over `settings.selfcheck.mode`. Both are written before `--`: after it they would go to the gate command (Jest and Vitest have a `--shard` of their own, which would leave specs out of every run), so that is an error too (exit code 2). The last line of a run with `--gate` or `--shard` says how many gates were left out, and by what:

```
test-gates selfcheck: OK (2 negative control(s) failed as they should, 6 gate(s) not selected by --shard 1/4)
```

`--gate` is meant for a quick look while working on one gate, not as the check before a push: the negative control of a gate also changes when the spec of **another** gate starts to cover it (see the next paragraph), and that is a change in a file `--gate` was not pointed at. Run every gate in CI.

**When a gate imports another gate.** If `delivery-price.ts` imports `shipping-fee.ts` and both are gates, the spec of `delivery-price` executes every line of `shipping-fee` as well. Leaving out `shipping-fee.spec.ts` then does not lower its coverage, and `selfcheck` fails for `shipping-fee` ("the gate passed although the spec … was left out"), naming the importing gate in a hint. The coverage floor of `shipping-fee` is being held up by somebody else's spec. Fix it in the importer's spec: mock the imported gate and assert **how it is called**, so that each spec covers only its own gate:

```ts
jest.mock('./shipping-fee');
// …
expect(shippingFeeCents).toHaveBeenCalledWith(weightGrams); // called with the weight, not with the price
```

### `test-gates lcov [--file <lcov.info>]`

A line coverage floor from an lcov tracefile, without a mutation test: requires `LH == LF` for every gate in the tracefile. `--file` names the tracefile and can be left out when `settings.lcov.file` is set; with neither, the command exits with code 2. A gate without a record, or with no instrumented line, fails. Paths are compared as written in the tracefile (`lib/shipping_fee.dart`); absolute paths under the subproject are made relative.

For Dart and Flutter, use [`test_gates`](https://github.com/t09tanaka/test-gates-dart) instead. It reads the same `test-gates.json`, requires 100% of lines and of branches, has a negative control and judges a mutation test. The example below shows what this command alone does with a Dart package.

```bash
flutter test --coverage && npx test-gates lcov --file coverage/lcov.info
```

Settings for a Dart package that uses only `lcov`:

```json
{
  "gates": [{ "path": "lib/shipping_fee.dart", "decides": "…", "impact": "…" }],
  "candidates": [],
  "settings": {
    "gateExtensions": [".dart"],
    "spec": { "suffixes": [] },
    "lcov": { "file": "coverage/lcov.info", "summaryExclude": ["\\.g\\.dart$", "lib/l10n/"] }
  }
}
```

Do not run `test-gates check` on such a manifest: Dart annotations such as `@JsonSerializable()` look like decorators to it.

Lines are counted from the `DA:` entries, not taken from `LH:` / `LF:`. A tracefile whose `LH:` was edited but whose `DA:` lines still show an unexecuted line fails; `LH:` / `LF:` are only used for a record that has no `DA:` entry at all.

## Allowing an equivalent mutant

An equivalent mutant changes the code without changing anything observable: same return value, same exception, same side effects, for every input. Only those may be allowed, in `test-gates.json`, with the reason.

An example. A gate limits a fee to a maximum:

```ts
let fee = Math.ceil(weightGrams / 1000) * 500;
if (fee > MAX_FEE_CENTS) {
  fee = MAX_FEE_CENTS;
}
return fee;
```

The specs check every boundary, and one mutant still survives:

```
test-gates mutation: 1 surviving mutant(s) not in the allow list
  - src/shipping-fee.ts:9:7 / EqualityOperator / fee > MAX_FEE_CENTS → fee >= MAX_FEE_CENTS (Survived)

Fix the test so that it detects the mutant. Only when the mutant cannot be observed from
outside (same return value, exception and side effects for every input), add it to
"equivalentMutants" of the gate in test-gates.json and fill in "reason":

  src/shipping-fee.ts
    {"mutator":"EqualityOperator","original":"fee > MAX_FEE_CENTS","replacement":"fee >= MAX_FEE_CENTS","reason":""}

test-gates mutation: FAILED (mutants 14 / detected 13 (timeout 0) / allowed equivalent 0 / not evaluable 0 / unallowed survivors 1)
```

With `>=` the only input that is treated differently is a fee equal to the maximum, and that fee is set to the value it already has. No test can tell the two apart, so the gate lists the mutant:

```json
{
  "path": "src/shipping-fee.ts",
  "decides": "The fee for sending a parcel, by weight, and its maximum",
  "impact": "A heavy parcel is sent for too little, or the customer pays more than the advertised maximum",
  "equivalentMutants": [
    {
      "mutator": "EqualityOperator",
      "original": "fee > MAX_FEE_CENTS",
      "replacement": "fee >= MAX_FEE_CENTS",
      "reason": "A fee that is equal to the maximum is set to the maximum, which is the value it has"
    }
  ]
}
```

- The key is `mutator` + `original` + `replacement`. `original` is the source text at the location Stryker reports (taken from the report's copy of the source). Whitespace differences are ignored. **Line numbers are not part of the key**, so moving code does not break an allowance, and an allowance never covers a different mutant on the same line.
- When the same key occurs more than once in a file, `occurrence` (1-based, in source order) is required.
- An error message or a label is not equivalent just because no test reads it. If it matters, assert it (`toThrow(/…/)`).
- If in doubt, write the test.

Expected values in the tests come from the specification, not from the implementation's own constants: a test that loops over the constant it is checking cannot notice that the constant is wrong.

## Settings

All optional. Patterns are regular expressions written as JSON strings; a rule is either a string or `{ "pattern", "flags", "reason" }`. An unknown key is an error (exit code 2), so a typo cannot silently fall back to a default.

| Setting                        | Default                                                      | Purpose                                                                                                                                              |
| ------------------------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gateExtensions`               | `.ts .mts .cts .js .mjs .cjs`                                | Extensions a gate may have                                                                                                                           |
| `spec.suffixes`                | `.spec<ext>` and `.test<ext>` of the gate                    | Replaces the gate's extension to form the spec path. Exactly one must exist. `[]` means no spec convention (spec checks are skipped)                 |
| `spec.rewrite`                 | none                                                         | `[{ "from", "to" }]` applied to the gate path first, for specs in another directory (`^app/` → `tests/`)                                             |
| `impureImports.defaults`       | `true`                                                       | Built-in list, see below                                                                                                                             |
| `impureImports.add`            | none                                                         | More module patterns a gate must not import at runtime                                                                                               |
| `impureImports.allow`          | none                                                         | Module patterns exempt from every rule (e.g. `^express$` where `express` is imported only for its types without `import type`)                       |
| `impureNamedImports`           | `PrismaClient` from `@prisma/client`                         | `{ "defaults", "add": [{ "module", "names", "reason" }] }`: names banned from a module that is otherwise fine                                        |
| `impurePaths`                  | `.vue` `.jsx` `.tsx`, `.d.ts`                                | `{ "defaults", "add" }`: gate paths that are rejected (`\\.service\\.ts$`, `^src/hooks/`)                                                            |
| `forbiddenSource`              | `'use client'` / `'use server'`, `process.env` (0.3.0)       | `{ "defaults", "add" }`: lines that must not appear in a gate, tested one line at a time                                                             |
| `importAliases`                | none                                                         | `[{ "prefix": "@/", "target": "src/" }]`, to recognise `jest.mock('@/x')` of the module under test                                                   |
| `gateCommand`                  | derived from `jest.gates.config.*` / `vitest.gates.config.*` | Command `selfcheck` runs, as an array (`["jest", "--config", "jest.gates.config.js", "--maxWorkers=2"]`)                                             |
| `selfcheck.mode`               | `all`                                                        | `all` or `first`                                                                                                                                     |
| `selfcheck.failurePattern`     | a threshold message on a line naming the gate                | Regular expression the failing run's output must match; `{gate}` stands for the gate path                                                            |
| `stryker.configFile`           | `stryker.gates.config.mjs` (`.js`, `.cjs`, `.json`)          | Stryker config                                                                                                                                       |
| `stryker.reportFile`           | `reports/mutation/mutation.json`                             | Where the JSON report is written (by the helper) and read (by the judge)                                                                             |
| `lcov.file`                    | none                                                         | Tracefile for `test-gates lcov` when `--file` is not given                                                                                           |
| `lcov.summaryExclude`          | none                                                         | Paths left out of the reference total (`\\.g\\.dart$`)                                                                                               |
| `imports.mode` (0.2.0)         | `blocklist`                                                  | `allowlist` turns the import check around, see [Allowlist mode](#allowlist-mode)                                                                     |
| `imports.allow` (0.2.0)        | none                                                         | Packages a gate may import in allowlist mode: `"decimal.js"`, `{ "pattern": "^@acme/pure-" }`, `{ "module": "@prisma/client", "names": ["Prisma"] }` |
| `mutation.maxTimeouts` (0.2.0) | `0` (0.3.0; no limit before)                                 | Timeouts tolerated outside `expectedTimeouts`, see [Timeouts](#timeouts)                                                                             |

Built-in impure imports: `@nestjs/*`, `class-validator`, `class-transformer`, `typeorm`, `sequelize`, `mongoose`, `knex`, `pg`, `mysql`, `mysql2`, `ioredis`, `redis`, `@prisma/adapter-*`, `react`, `react-dom`, `next`, `server-only`, `client-only`, `vue`, `vue-router`, `vue-i18n`, `pinia`, `nuxt`, `#app`, `#imports`, `*.vue`, `express`, `express-jwt`, `fastify`, `koa`, `rxjs`, `passport`, `passport-*`, `axios`, `openapi-fetch`, `stripe`, `nodemailer`, `firebase-admin`, `@aws-sdk/*`, `@sentry/*`, `@slack/*`, `@stripe/*`, and the Node.js modules `fs`, `http`, `https`, `http2`, `net`, `tls`, `dgram`, `dns`, `child_process`, `worker_threads`.

`@prisma/client` itself is allowed: `Prisma.Decimal` and enums are values a pure module may use. Only `PrismaClient` is banned.

Project-specific layers go into `add`:

```json
{
  "settings": {
    "spec": { "suffixes": [".spec.ts"] },
    "importAliases": [{ "prefix": "@/", "target": "src/" }],
    "impureImports": {
      "add": [
        {
          "pattern": "(^|/)(persistence|gateways)(/|$)",
          "reason": "talks to the database or to a remote API"
        },
        { "pattern": "\\.(service|controller)$", "reason": "class created by the DI container" }
      ]
    },
    "impurePaths": {
      "add": [
        {
          "pattern": "\\.(service|controller|module)\\.ts$",
          "reason": "a class with decorators"
        }
      ]
    }
  }
}
```

### Allowlist mode

The default import check is a blocklist: it knows the frameworks and SDKs listed above, and a new SDK passes until somebody adds it. `settings.imports.mode: "allowlist"` (since 0.2.0) turns it around. A gate may then import at runtime only

- relative paths and paths through `importAliases` (the project's own files),
- what `settings.imports.allow` lists,
- anything with `import type` (types leave no trace at runtime).

Everything else is a violation, including Node.js built-ins (`fs` and `node:fs` alike; list `node:path` if a gate needs it) and a `require()` / `import()` whose argument is not a string literal.

```json
{
  "settings": {
    "importAliases": [{ "prefix": "@/", "target": "src/" }],
    "imports": {
      "mode": "allowlist",
      "allow": ["decimal.js", "date-fns", { "module": "@prisma/client", "names": ["Prisma"] }]
    }
  }
}
```

- A string is a package name and covers its subpaths (`date-fns`, `date-fns/locale`).
- `{ "pattern" }` is a regular expression tested against the whole specifier.
- `{ "module", "names" }` allows only those names, and only as named imports. `import { Prisma } from '@prisma/client'` passes; `import { PrismaClient }`, a default import, `import * as` and `require()` do not.

The blocklist stays in force underneath. A project file is not safe just because it is relative: `./user.service` is still rejected by an `impureImports` pattern, and in allowlist mode also when the file it points at matches `impurePaths` (a service, a component). `impureImports.allow` (exempt a module from the blocklist) and `imports.allow` (the list of permitted packages) are different settings.

What it does not do: follow the imports. Only the gate's own import statements are read. If `./rates` is allowed and `rates.ts` itself imports a database client, that is not noticed unless `rates.ts` is a gate too. A transitive check would need real module resolution (extensionless imports, `index` files, `paths` of tsconfig, package `exports`), and a resolver that guesses wrong reports violations that are not there. It was left out for that reason; register the imported file as a gate when it matters.

A manifest that uses `settings.imports` or `settings.mutation` needs 0.2.0 or later: 0.1.0 rejects unknown settings.

## Config helpers

```ts
import { createJestGatesConfig } from '@t09tanaka/test-gates/jest';
import { createVitestGatesConfig } from '@t09tanaka/test-gates/vitest';
import { createStrykerGatesConfig } from '@t09tanaka/test-gates/stryker';
import { loadGates } from '@t09tanaka/test-gates';
```

Each helper is available as ES module and CommonJS. `rootDir` is the directory of `test-gates.json`: `__dirname`, or `import.meta.url` of the config file. Every other option is passed through, except the keys that make the run a gate. Those are always set by the helper and cannot be overridden:

| Helper                     | Always set                                                                                                                                                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createJestGatesConfig`    | `testMatch` (specs of the gates), `collectCoverage`, `collectCoverageFrom` (the gates), `coverageProvider: 'babel'`, `coverageThreshold` (one absolute-path key per gate, four metrics at 100), `passWithNoTests` |
| `createVitestGatesConfig`  | `root`, `test.include`, `test.passWithNoTests`, `test.coverage.enabled`, `test.coverage.include`, `test.coverage.thresholds: { perFile: true, 100 × 4 }`                                                          |
| `createStrykerGatesConfig` | `mutate` (the gates), `thresholds.break: null`, `json` among the `reporters`, `jsonReporter.fileName`. Throws on `ignoreStatic`, `ignorers`, `mutator.excludedMutations`                                          |

Why these choices:

- Jest measures with istanbul (`babel`), because the v8 provider does not count the untaken side of an `if` without `else`.
- Jest fails on a `coverageThreshold` path key that matches no file, so a typo in `test-gates.json` cannot pass. Vitest does the opposite: a glob or path key in `thresholds` that matches nothing passes. The Vitest helper therefore narrows `coverage.include` to the gates and uses `perFile`.
- Stryker never fails on its own score (`break: null`). The verdict comes from `test-gates mutation`, which knows the allow list.
- The Stryker helper also sets defaults that can be overridden: `coverageAnalysis: 'perTest'`, `incremental` with its file under `reports/` (reused by `test-gates mutation` only after no change, see [When the results of the last run are reused](#when-the-results-of-the-last-run-are-reused)), and `maxTestRunnerReuse: 50` (see [Timeouts](#timeouts)).

`loadGates(dir)` returns the validated manifest: `gates` (each with its resolved `spec`), `candidates` and the resolved `settings`. It throws when the manifest has any problem.

## Vitest: v8 or istanbul

The Jest helper forces istanbul. The Vitest helper defaults to `v8`, and whether that is as strict depends on the Vitest version. Measured with one module per construct and a test that takes only one side; "found" means branches were reported below 100%:

| Only one side tested                         | Vitest 3.2.7 v8 | 3.2.7 v8 + `experimentalAstAwareRemapping` | 3.2.7 istanbul | Vitest 4.1.11 v8 | 4.1.11 istanbul |
| -------------------------------------------- | --------------- | ------------------------------------------ | -------------- | ---------------- | --------------- |
| `if (a) { … }` without `else`, never skipped | **missed**      | found                                      | found          | found            | found           |
| `if (!a) return …` (early return)            | found           | found                                      | found          | found            | found           |
| `a ? x : y`                                  | found           | found                                      | found          | found            | found           |
| `a ?? b`                                     | found           | found                                      | found          | found            | found           |
| `a && f()` with `a` always false             | found           | found                                      | found          | found            | found           |
| default parameter `(a = 3)`, always passed   | **missed**      | **missed**                                 | found          | **missed**       | found           |
| `o?.y` with `o` always undefined             | found           | not a branch                               | not a branch   | not a branch     | not a branch    |

So the asymmetry is real on Vitest 3: with the default v8 provider a gate can show 100% branches while the skipped side of an `if` was never tested. Vitest 4 closes that gap; an unused default parameter is still only seen by istanbul. The mutation test catches both cases anyway (a mutant in untested code survives), but the floor should not have a hole in it.

Recommended: istanbul for the gate run.

```bash
npm install -D @vitest/coverage-istanbul   # same major version as vitest
```

```ts
export default defineConfig(
  createVitestGatesConfig({ rootDir: import.meta.url, coverageProvider: 'istanbul' })
);
```

The helper's default stays `v8` because changing it would break every project that has only `@vitest/coverage-v8` installed. Instead `test-gates check` fails (since 0.3.0; a warning in 0.2.0) when it finds a `vitest.gates.config.*`, an installed Vitest below 4, and neither `istanbul` nor `experimentalAstAwareRemapping: true` in that config. On Vitest 4 the v8 provider passes the check.

## Cost, and how to use Stryker's incremental mode

Mutation testing is the expensive step. Numbers for this repository's own gates:

| Run                                               | Machine                                              | Time       |
| ------------------------------------------------- | ---------------------------------------------------- | ---------- |
| 6 gates, about 1,000 lines, 809 mutants, full run | an outside evaluator's machine (not specified)       | 4 min 24 s |
| the same 6 gates, 809 mutants, full run           | Apple M2 Max (12 cores), Node 22.22, `concurrency 2` | 41 s       |
| 8 gates, 1,136 lines, 1,021 mutants, full run     | same machine, other jobs running                     | 1 min 19 s |
| the same, incremental, nothing changed            | same machine                                         | 8–15 s     |

The time grows with the number of mutants and depends heavily on cores and on `concurrency`. Twenty gates of this size on a slow machine are well past ten minutes for a full run. The setup that has held up in practice:

- **pre-push: incremental.** `test-gates mutation --affected` (or `test-gates mutation` as is, which runs every mutant after any change). Stryker's incremental file (`reports/stryker-incremental.json`, not committed) makes a run after no change take seconds; the first run after a clone is a full one, and so is every run after a change in the subproject or in what it depends on (see [When the results of the last run are reused](#when-the-results-of-the-last-run-are-reused)).
- **CI: full.** `npm run test:gates:mutation -- --force`. CI has no incremental file to start from anyway, and the full run is the one that counts.
- If even CI is too slow, split by subproject (each has its own `test-gates.json`) before you think about sampling.

The negative control (`selfcheck`) is the step that grew fastest: a run of the gate command per gate, each executing the specs of all the other gates, grew up to the square of the number of gates. Each run now executes only the specs that load its gate (see [`selfcheck`](#commands)); the table below was measured before that and shows the old growth. With `--quick` it uses one run for the gates that only their own spec touches (see [`selfcheck`](#commands) for what that takes for granted). Measured on a project written for this measurement: N gates of 20 lines each, one spec of five tests per gate, Vitest 3.2 with istanbul or Jest 30 with ts-jest, Stryker 10 with its own default `concurrency` (one fewer than the cores, before the helper set half of them); an Apple M2 Max (12 cores), Node 22.22, other jobs running. Read the growth, not the seconds:

| Gates | Runner | Gate run | `selfcheck` | `selfcheck --quick` | `mutation -- --force` |
| ----- | ------ | -------- | ----------- | ------------------- | --------------------- |
| 5     | Vitest | 0.9 s    | 3.8 s       | 1.3 s               | 13 s                  |
| 30    | Vitest | 2.0 s    | 49 s        | 2.1 s               | 38 s                  |
| 100   | Vitest | 5.1 s    | 8 min 4 s   | 5.0 s               | 1 min 55 s            |
| 5     | Jest   | 0.8 s    | 6.3 s       | 1.4 s               | 8 s                   |
| 30    | Jest   | 2.4 s    | 1 min 19 s  | 3.1 s               | 22 s                  |
| 100   | Jest   | 3.1 s    | 6 min 2 s   | 4.5 s               | 1 min 8 s             |

In this project no spec touches the gate of another, so `selfcheck --quick` is two runs of the gate command. (That column was measured later, with fewer other jobs running than for the other columns; the difference in load is far smaller than the difference between the two columns.) Every gate that another spec touches adds a run of its own. For the plain `selfcheck`, which is the one for CI, `--shard <index>/<total>` splits the runs over parallel jobs: each part runs its share of the gates. That does not reduce the total work; only the waiting time gets shorter.

How the incremental file and this tool interact (covered by `test/incremental-*.test.ts`, which runs a real Stryker):

- `test-gates mutation` deletes the JSON **report** before each run. It does not touch the incremental file; they are different files. It decides whether Stryker may read it: see [When the results of the last run are reused](#when-the-results-of-the-last-run-are-reused).
- A run in which every result is reused still writes a complete JSON report, and the verdict is the same as that of the run it reuses.
- **After removing a gate, its old results stay in the incremental file** and come back in the report. They are ignored: only the gates of `test-gates.json` are judged. (A change of `test-gates.json` makes the next run a full one, and the old results still come back.) Delete the incremental file when you change the list of gates, so that it does not carry files that are no longer mutated.

## Limitations and things measured

- **A file with decorators cannot reach 100% branches under Jest.** The type metadata emitted for decorators contains inline conditionals (`typeof X === "undefined" ? Object : X`) that no test can take both ways. That is why decorated files are rejected as gates instead of being given a lower threshold.
- **Stryker does not mutate everything.** A constant property reference such as `Decimal.ROUND_UP` is left alone. Guard the rounding direction with an explicit test.
- **Stryker 10 does not start on Node.js 22.10** (`ERR_REQUIRE_ESM`). It runs on 22.14 and 22.22. On Node.js below 22.12 use Stryker 9.
- **Do not call the gate while the spec file is being collected** (in the body of `describe`, or at module level). The mutants reached that way become _static_ mutants, and with Stryker 10 and Vitest 3 a spec file that throws during collection was reported as `Survived`, not `Killed`. Call the gate inside `it` / `beforeEach`.
- **Jest treats an empty `testMatch` as its default pattern** and would run every test of the project. The helpers never produce an empty list; if you write the gate config by hand, do not either.
- **`process.env` is found by text too.** A comment that mentions it is reported, and reading the environment through another name (`const { env } = process`) is not. The clock (`Date.now()`, `new Date()`) and `Math.random()` are not checked: a default argument such as `now = new Date()` is a legitimate way to pass them in, and text cannot tell it from a direct read. Add a `forbiddenSource` rule if the project wants one.
- **Imports are found by text, not by parsing.** The checks run without the project's dependencies installed, so an import inside a comment is reported too, and only the gate's own imports are looked at, not what those modules import in turn.
- **An ordinary `import { Request } from 'express'` used only as a type is reported.** Write `import type`, or exempt the module with `impureImports.allow`.
- **`test-gates lcov` checks lines only.** It does not read the branch entries (`BRDA:`) of a tracefile and runs no mutation test, so a gate that only this command checks is guarded by line coverage alone. Dart and Flutter code is guarded by [`test_gates`](https://github.com/t09tanaka/test-gates-dart), which checks lines and branches and judges a mutation test.
- **knip reports the Stryker runner as unused** once no npm script calls `stryker run` directly. Tell knip where the config is: `"stryker": { "config": ["stryker.gates.config.mjs"] }` in `knip.json`.
- **A directory or worktree whose name contains `test-`** (for example a checkout called `test-gates-migration`) makes `@darraghor/eslint-plugin-nestjs-typed` treat every file as a test file, because it matches the whole path against a test pattern. Not caused by this package, but a name like that is easy to choose while adopting it.
- **A comment line that starts with `@t09tanaka/…`** in a config file can be read by ESLint's JSDoc rules as a tag. Put the package name in the middle of the sentence.
- **Vitest 4's `text` reporter can print only the summary line** and no per-file table for the gate run. The thresholds and the negative control still work.
- **The checks do not judge what belongs in `gates`.** Whether every important decision has been extracted and registered is for people to review; `candidates` is where the known gaps are written down.

## Related tools

- [test_gates](https://github.com/t09tanaka/test-gates-dart) (pub.dev): the same gates for Dart and Flutter.
- [dart_mutant](https://github.com/t09tanaka/dart_mutant): mutation testing for Dart, the tool that writes the mutation report those gates judge.
- [contract-fixtures](https://github.com/t09tanaka/contract-fixtures) (TypeScript and Dart): shared request and response fixtures that keep an API and its clients in step.

## Contributing

Run `npm run check:quick` (lint, typecheck, format check and the light tests; about 20 seconds) before you push. CI runs the same checks as a separate fast job, and the heavy tests (spread over four shards, on Node 22 and on Node 20), gates and mutation test as parallel jobs. `npm run test:heavy` runs all of them in one process.

## License

MIT
