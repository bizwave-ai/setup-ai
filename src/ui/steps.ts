/** The steps of an interactive run, in the order the user goes through them. */
const WIZARD_STEPS = [
  'agents',
  'scope',
  'catalog',
  'requirements',
  'configuration',
  'review',
  'installation',
  'summary',
] as const;

export type WizardStep = (typeof WIZARD_STEPS)[number];

export const stepProgress = (step: WizardStep) =>
  `${WIZARD_STEPS.indexOf(step) + 1}/${WIZARD_STEPS.length}`;
