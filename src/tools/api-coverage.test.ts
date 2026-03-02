import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { ACTUAL_API_METHOD_COVERAGE, EXCLUDED_PUBLIC_METHODS } from './api-coverage-map.js';

function getPublicMethods(): string[] {
  const methodsFile = path.resolve(process.cwd(), 'node_modules/@actual-app/api/@types/methods.d.ts');
  const contents = fs.readFileSync(methodsFile, 'utf8');
  const matches = [...contents.matchAll(/^export declare function\s+([A-Za-z0-9_]+)/gm)];
  return matches.map((match) => match[1]);
}

describe('Actual API Coverage', () => {
  it('covers all in-scope public @actual-app/api methods', () => {
    const methods = getPublicMethods();
    const uncovered = methods.filter(
      (method) =>
        !Object.prototype.hasOwnProperty.call(ACTUAL_API_METHOD_COVERAGE, method) &&
        !EXCLUDED_PUBLIC_METHODS.includes(method as never)
    );

    expect(uncovered).toEqual([]);
  });

  it('does not include stale methods in coverage map', () => {
    const methods = new Set(getPublicMethods());
    const stale = Object.keys(ACTUAL_API_METHOD_COVERAGE).filter((method) => !methods.has(method));
    expect(stale).toEqual([]);
  });

  it('keeps excluded methods disjoint from covered methods', () => {
    const overlap = EXCLUDED_PUBLIC_METHODS.filter((method) =>
      Object.prototype.hasOwnProperty.call(ACTUAL_API_METHOD_COVERAGE, method)
    );
    expect(overlap).toEqual([]);
  });

  it('keeps excluded methods list deterministic', () => {
    expect([...EXCLUDED_PUBLIC_METHODS]).toEqual(['runQuery', 'aqlQuery']);
  });
});
