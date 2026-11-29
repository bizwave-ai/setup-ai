import { describe, expect, it } from 'vitest';
import { type Machine, recommendModel, setModelCommand } from './embedding.ts';

const linux = (cpus: number, memoryGb: number): Machine => ({
  platform: 'linux',
  arch: 'x64',
  cpus,
  memoryGb,
});

describe('recommendModel', () => {
  it.each([
    [
      'Apple Silicon',
      { platform: 'darwin', arch: 'arm64', cpus: 12, memoryGb: 24 },
      false,
      'local/embeddinggemma-300m',
      'metal',
    ],
    ['a 1 GB VPS, multilingual', linux(1, 1), true, 'local/potion-code-16m-v2', undefined],
    ['a small VPS, English only', linux(2, 4), false, 'local/potion-code-16m-v2', undefined],
    ['a small VPS, multilingual', linux(2, 4), true, 'local/potion-multilingual-128m', undefined],
    ['a roomy server, multilingual', linux(8, 16), true, 'local/embeddinggemma-300m', undefined],
    [
      '2 cores with 16 GB, multilingual',
      linux(2, 16),
      true,
      'local/potion-multilingual-128m',
      undefined,
    ],
    ['a 2 GB VPS, multilingual', linux(2, 2), true, 'local/potion-multilingual-128m', undefined],
    [
      'an Intel Mac, English only',
      { platform: 'darwin', arch: 'x64', cpus: 8, memoryGb: 16 },
      false,
      'local/potion-code-16m-v2',
      undefined,
    ],
    [
      'an Intel Mac, multilingual',
      { platform: 'darwin', arch: 'x64', cpus: 8, memoryGb: 16 },
      true,
      'local/embeddinggemma-300m',
      undefined,
    ],
  ] as const)('picks for %s', (_, machine, multilingual, model, device) => {
    expect(recommendModel(machine, multilingual)).toMatchObject({ model, device });
  });

  it('says why the smallest model is a compromise for non-English text', () => {
    expect(recommendModel(linux(1, 1), true).why).toContain('non-English text ranks poorly');
  });
});

describe('setModelCommand', () => {
  it('sets the default model, with a device only when given', () => {
    expect(setModelCommand({ model: 'local/potion-code-16m-v2' }).args).toEqual([
      '--config',
      'model',
      'set',
      'local/potion-code-16m-v2',
      '--default',
    ]);
    expect(setModelCommand({ model: 'm', device: 'metal' }).args).toContain('metal');
  });
});
