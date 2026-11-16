import * as p from '@clack/prompts';

export const COMPONENTS = [
  { value: 'hooks', label: 'Hooks' },
  { value: 'rules', label: 'Rules' },
  { value: 'skills', label: 'Skills' },
] as const;

export type Component = (typeof COMPONENTS)[number]['value'];

export interface RunOptions {
  interactive: boolean;
  dryRun: boolean;
}

export async function run({ interactive, dryRun }: RunOptions): Promise<Component[]> {
  p.intro('setup-ai');

  let selected: Component[] = COMPONENTS.map((c) => c.value);
  if (interactive) {
    const answer = await p.multiselect<Component>({
      message: 'What should be set up?',
      options: [...COMPONENTS],
      initialValues: selected,
      required: false,
    });
    if (p.isCancel(answer)) {
      p.cancel('Cancelled.');
      process.exit(130);
    }
    selected = answer;
  }

  p.outro(`${dryRun ? 'Would set up' : 'Selected'}: ${selected.join(', ') || 'nothing'}`);
  return selected;
}
