import fs from 'node:fs';
import path from 'node:path';
import { MANIFEST_FILE, ManifestError, parseManifest } from './core/manifest.js';
import { resolveSettings, SettingsError } from './core/settings.js';
import { excludedSpecs, MEASURE_ENV } from './core/selfcheck.js';
import { specCandidatesFor } from './core/spec-path.js';
import type { Candidate, Gate, ResolvedSettings, Violation } from './core/types.js';
import { existsExact, type Listing } from './fs.js';

export interface ResolvedGate extends Gate {
  /** Where the spec may live, in order of preference (relative to the subproject). */
  specCandidates: string[];
  /**
   * The spec that exists. When none exists this is the first candidate, so that a config built
   * from it fails on the missing coverage instead of silently dropping the gate. `null` only
   * when the project has no spec convention (`settings.spec.suffixes: []`).
   */
  spec: string | null;
  /** Every candidate that exists. More than one is ambiguous and `test-gates check` rejects it. */
  existingSpecs: string[];
}

export interface LoadedManifest {
  /** Absolute path of the subproject. */
  dir: string;
  gates: ResolvedGate[];
  candidates: Candidate[];
  settings: ResolvedSettings;
  /** Problems inside the manifest entries (`test-gates check` reports them). */
  violations: Violation[];
}

/** Reads `<dir>/test-gates.json`. Throws ManifestError when it cannot be used at all. */
export function readManifest(dir: string): LoadedManifest {
  const absoluteDir = path.resolve(dir);
  const manifestPath = path.join(absoluteDir, MANIFEST_FILE);
  let text: string;
  try {
    text = fs.readFileSync(manifestPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ManifestError(`${MANIFEST_FILE} not found in ${absoluteDir}`);
    }
    throw new ManifestError(`cannot read ${manifestPath}: ${(error as Error).message}`);
  }
  const parsed = parseManifest(text);
  let settings: ResolvedSettings;
  try {
    settings = resolveSettings(parsed.settings);
  } catch (error) {
    if (error instanceof SettingsError) {
      throw new ManifestError(`${MANIFEST_FILE}: ${error.message}`);
    }
    throw error;
  }

  // One reading of each directory for all gates: they mostly share theirs.
  const listing: Listing = new Map();
  const gates = parsed.gates.map((gate) => {
    const specCandidates = specCandidatesFor(gate.path, settings);
    const existingSpecs = specCandidates.filter((candidate) =>
      existsExact(absoluteDir, candidate, 'file', listing)
    );
    return {
      ...gate,
      specCandidates,
      existingSpecs,
      spec: existingSpecs[0] ?? specCandidates[0] ?? null,
    };
  });

  return {
    dir: absoluteDir,
    gates,
    candidates: parsed.candidates,
    settings,
    violations: parsed.violations,
  };
}

/**
 * Reads and validates `<dir>/test-gates.json` for use in a config file.
 * Throws when the manifest has any structural problem: a config derived from a broken list
 * would gate the wrong set of files.
 */
export function loadGates(dir: string = process.cwd()): LoadedManifest {
  const manifest = readManifest(dir);
  if (manifest.violations.length > 0) {
    throw new ManifestError(
      `${MANIFEST_FILE} has problems (run "test-gates check"):\n` +
        manifest.violations.map((violation) => `  - ${violation.message}`).join('\n')
    );
  }
  return manifest;
}

/**
 * Specs the gate run executes: the spec of every gate, minus the one `test-gates selfcheck`
 * asks to leave out through TEST_GATES_EXCLUDE_SPEC.
 */
export function gateSpecs(
  manifest: LoadedManifest,
  env: Record<string, string | undefined> = process.env
): string[] {
  const excluded = excludedSpecs(env);
  return manifest.gates
    .map((gate) => gate.spec)
    .filter((spec): spec is string => spec !== null && !excluded.includes(spec));
}

/**
 * Gates the gate run measures: every gate, or the one `test-gates selfcheck` names through
 * TEST_GATES_MEASURE.
 * @throws when that names no gate: a run that measures nothing must not look like a control.
 */
export function measuredGates(
  manifest: LoadedManifest,
  env: Record<string, string | undefined> = process.env
): LoadedManifest['gates'] {
  const only = env[MEASURE_ENV];
  if (only === undefined || only === '') {
    return manifest.gates;
  }
  const found = manifest.gates.filter((gate) => gate.path === only);
  if (found.length === 0) {
    throw new Error(
      `test-gates: ${MEASURE_ENV} names ${only}, which is no gate of ${MANIFEST_FILE}`
    );
  }
  return found;
}

/**
 * A pattern that matches no file. Jest treats an empty `testMatch` as "use the default", which
 * would run every test of the project, so a run with no spec left needs a pattern of its own.
 */
export const NO_SPEC_PATTERN = '__test_gates_no_spec_left__';
