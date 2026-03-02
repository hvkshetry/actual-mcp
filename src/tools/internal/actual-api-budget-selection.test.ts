import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  hasRemoteBudgetMirror,
  isRemoteOnlyBudget,
  resolveSelectedBudgetRecord,
  selectRemoteBackedBudgetCandidate,
  sanitizeBudgetMetadataFiles,
  selectBudgetDownloadId,
  shouldLoadBudgetLocally,
  shouldRetryWithGroupId,
} from '../../actual-api.js';
import type { BudgetFile } from '../../types.js';

function makeBudget(overrides: Partial<BudgetFile> = {}): BudgetFile {
  return {
    name: 'My Budget',
    ...overrides,
  };
}

describe('selectBudgetDownloadId', () => {
  it('prefers explicit ACTUAL_BUDGET_SYNC_ID when provided', () => {
    const selection = selectBudgetDownloadId([makeBudget({ groupId: 'group-1' })], ' explicit-id ');

    expect(selection).toEqual({ id: 'explicit-id', source: 'env' });
  });

  it('prefers groupId over cloudFileId and id', () => {
    const selection = selectBudgetDownloadId([
      makeBudget({
        groupId: 'group-1',
        cloudFileId: 'cloud-1',
        id: 'local-1',
      }),
    ]);

    expect(selection).toEqual({ id: 'group-1', source: 'groupId' });
  });

  it('falls back to cloudFileId when groupId is missing', () => {
    const selection = selectBudgetDownloadId([makeBudget({ cloudFileId: 'cloud-1', id: 'local-1' })]);

    expect(selection).toEqual({ id: 'cloud-1', source: 'cloudFileId' });
  });

  it('falls back to local id when only id is available', () => {
    const selection = selectBudgetDownloadId([makeBudget({ id: 'local-1' })]);

    expect(selection).toEqual({ id: 'local-1', source: 'id' });
  });

  it('throws when no budget ids are available', () => {
    expect(() => selectBudgetDownloadId([makeBudget()])).toThrow(
      'Unable to determine budget sync id. Set ACTUAL_BUDGET_SYNC_ID explicitly.'
    );
  });
});

describe('resolveSelectedBudgetRecord', () => {
  it('returns first budget when explicit sync id is not provided', () => {
    const budgets = [makeBudget({ id: 'local-1' }), makeBudget({ id: 'local-2' })];

    expect(resolveSelectedBudgetRecord(budgets)).toEqual(budgets[0]);
  });

  it('returns matching budget when explicit sync id matches groupId', () => {
    const budgets = [
      makeBudget({ id: 'local-1', groupId: 'group-1' }),
      makeBudget({ id: 'local-2', groupId: 'group-2' }),
    ];

    expect(resolveSelectedBudgetRecord(budgets, 'group-2')).toEqual(budgets[1]);
  });

  it('falls back to first budget when explicit sync id does not match', () => {
    const budgets = [
      makeBudget({ id: 'local-1', groupId: 'group-1' }),
      makeBudget({ id: 'local-2', groupId: 'group-2' }),
    ];

    expect(() => resolveSelectedBudgetRecord(budgets, 'missing')).toThrow(
      'ACTUAL_BUDGET_SYNC_ID "missing" did not match any known budget identifiers.'
    );
  });
});

describe('remote/local budget detection', () => {
  it('treats state=remote records as remote-only', () => {
    expect(isRemoteOnlyBudget(makeBudget({ state: 'remote', groupId: 'group-1' }))).toBe(true);
  });

  it('detects remote mirror by matching groupId', () => {
    const local = makeBudget({ id: 'local-1', groupId: 'group-1' });
    const remote = makeBudget({ state: 'remote', groupId: 'group-1' });

    expect(hasRemoteBudgetMirror(local, [local, remote])).toBe(true);
  });

  it('returns false when no remote mirror exists', () => {
    const local = makeBudget({ id: 'local-1', groupId: 'group-1' });

    expect(hasRemoteBudgetMirror(local, [local])).toBe(false);
  });

  it('picks a remote-backed local budget candidate', () => {
    const orphan = makeBudget({ id: 'local-orphan', groupId: 'group-orphan', name: 'My Finances' });
    const household = makeBudget({ id: 'local-house', groupId: 'group-house', name: 'Kshetry-Singh Household' });
    const remote = makeBudget({ state: 'remote', groupId: 'group-house', name: 'Kshetry-Singh Household' });

    expect(selectRemoteBackedBudgetCandidate([orphan, household, remote])).toEqual(household);
  });

  it('returns null when no remote-backed budget candidate exists', () => {
    const orphan = makeBudget({ id: 'local-orphan', groupId: 'group-orphan' });

    expect(selectRemoteBackedBudgetCandidate([orphan])).toBeNull();
  });
});

describe('shouldLoadBudgetLocally', () => {
  it('loads locally when no server URL is configured', () => {
    const local = makeBudget({ id: 'local-1', groupId: 'group-1' });

    expect(shouldLoadBudgetLocally(local, [local], undefined)).toBe(true);
  });

  it('loads locally when local budget has no remote mirror', () => {
    const local = makeBudget({ id: 'local-1', groupId: 'group-1' });

    expect(shouldLoadBudgetLocally(local, [local], 'https://example.com')).toBe(true);
  });

  it('does not load locally for remote-only budgets', () => {
    const remoteOnly = makeBudget({ state: 'remote', groupId: 'group-1' });

    expect(shouldLoadBudgetLocally(remoteOnly, [remoteOnly], 'https://example.com')).toBe(false);
  });

  it('does not load locally when a remote mirror exists', () => {
    const local = makeBudget({ id: 'local-1', groupId: 'group-1' });
    const remote = makeBudget({ state: 'remote', groupId: 'group-1' });

    expect(shouldLoadBudgetLocally(local, [local, remote], 'https://example.com')).toBe(false);
  });
});

describe('shouldRetryWithGroupId', () => {
  it('retries on not-found errors when groupId differs and no explicit env override is set', () => {
    const retry = shouldRetryWithGroupId(
      new Error(
        'Budget “cloud-1” not found. Check the sync id of your budget in the Advanced section of the settings page.'
      ),
      'cloud-1',
      makeBudget({ groupId: 'group-1', cloudFileId: 'cloud-1' })
    );

    expect(retry).toBe(true);
  });

  it('does not retry when explicit sync id is provided', () => {
    const retry = shouldRetryWithGroupId(
      new Error('Budget “group-1” not found.'),
      'group-1',
      makeBudget({ groupId: 'group-2' }),
      'group-1'
    );

    expect(retry).toBe(false);
  });

  it('does not retry for non not-found errors', () => {
    const retry = shouldRetryWithGroupId(
      new Error('Request timeout'),
      'cloud-1',
      makeBudget({ groupId: 'group-1', cloudFileId: 'cloud-1' })
    );

    expect(retry).toBe(false);
  });

  it('retries when API returns a blank error message', () => {
    const retry = shouldRetryWithGroupId(
      new Error(''),
      'cloud-1',
      makeBudget({ groupId: 'group-1', cloudFileId: 'cloud-1' })
    );

    expect(retry).toBe(true);
  });
});

describe('sanitizeBudgetMetadataFiles', () => {
  it('renames empty metadata files and reports warnings', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'actual-mcp-metadata-'));
    const budgetDir = path.join(root, 'My-Finances-test');
    fs.mkdirSync(budgetDir, { recursive: true });
    const metadataPath = path.join(budgetDir, 'metadata.json');
    fs.writeFileSync(metadataPath, '');

    const warnings = sanitizeBudgetMetadataFiles(root);

    const renamed = fs.readdirSync(budgetDir).some((name) => name.startsWith('metadata.json.invalid-'));
    expect(renamed).toBe(true);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.code).toBe('invalid_metadata');

    fs.rmSync(root, { recursive: true, force: true });
  });

  it('keeps valid metadata untouched', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'actual-mcp-metadata-'));
    const budgetDir = path.join(root, 'My-Finances-test');
    fs.mkdirSync(budgetDir, { recursive: true });
    const metadataPath = path.join(budgetDir, 'metadata.json');
    fs.writeFileSync(metadataPath, JSON.stringify({ id: 'abc', budgetName: 'Demo' }));

    const warnings = sanitizeBudgetMetadataFiles(root);

    expect(fs.existsSync(metadataPath)).toBe(true);
    expect(warnings).toEqual([]);

    fs.rmSync(root, { recursive: true, force: true });
  });
});
