import { arch, availableParallelism, totalmem } from 'node:os';
import type { Command } from './catalog/types.ts';

export interface Machine {
  platform: NodeJS.Platform;
  arch: string;
  cpus: number;
  memoryGb: number;
}

export interface EmbeddingChoice {
  model: string;
  /** Passed as `--device`; omitted lets zg pick. */
  device?: string;
}

export interface Recommendation extends EmbeddingChoice {
  why: string;
}

export const EMBEDDING_MODELS: readonly { model: string; hint: string }[] = [
  {
    model: 'local/embeddinggemma-300m',
    hint: 'multilingual, good ranking; fast on a GPU (Metal), slow on a CPU',
  },
  {
    model: 'local/qwen3-embedding-0.6b',
    hint: 'multilingual, best ranking; builds about 5 times slower than Gemma',
  },
  {
    model: 'local/potion-multilingual-128m',
    hint: 'multilingual, fast on a CPU (model2vec), weaker ranking',
  },
  {
    model: 'local/potion-code-16m-v2',
    hint: 'English code only, smallest and fastest on a CPU, weakest ranking',
  },
];

export function detectMachine(): Machine {
  return {
    platform: process.platform,
    arch: arch(),
    cpus: availableParallelism(),
    memoryGb: totalmem() / 1024 ** 3,
  };
}

const prefersGpu = (model: string) => /embeddinggemma|qwen3-embedding/.test(model);

const isAppleSilicon = (machine: Machine) =>
  machine.platform === 'darwin' && machine.arch === 'arm64';

export function embeddingChoiceFor(model: string, machine: Machine): EmbeddingChoice {
  return { model, device: prefersGpu(model) && isAppleSilicon(machine) ? 'metal' : undefined };
}

/** Thresholds are rough: llama-cpp models on a CPU need spare RAM and cores to build in reasonable time. */
export function recommendModel(machine: Machine, multilingual: boolean): Recommendation {
  const pick = (model: string, why: string): Recommendation => ({
    ...embeddingChoiceFor(model, machine),
    why,
  });
  if (isAppleSilicon(machine)) {
    return pick('local/embeddinggemma-300m', 'Apple Silicon runs Gemma on the GPU');
  }
  if (machine.memoryGb < 2) {
    return pick(
      'local/potion-code-16m-v2',
      `${machine.memoryGb.toFixed(1)} GB RAM fits only the smallest model${multilingual ? '; non-English text ranks poorly' : ''}`,
    );
  }
  if (!multilingual) {
    return pick('local/potion-code-16m-v2', 'English-only repositories on a CPU');
  }
  if (machine.memoryGb >= 8 && machine.cpus >= 4) {
    return pick(
      'local/embeddinggemma-300m',
      `${machine.cpus} cores and ${Math.round(machine.memoryGb)} GB RAM handle Gemma on a CPU, slowly`,
    );
  }
  return pick('local/potion-multilingual-128m', 'multilingual text on a small CPU machine');
}

export function setModelCommand({ model, device }: EmbeddingChoice): Command {
  return {
    cmd: 'zg',
    args: ['--config', 'model', 'set', model, ...(device ? ['--device', device] : []), '--default'],
  };
}
