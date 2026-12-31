const CREDENTIAL_NAME = /TOKEN|KEY|SECRET|PASSWORD/i;

/** Removes credentials before command output reaches the TUI or a terminal log. */
export function redactCredentials(text: string, env: NodeJS.ProcessEnv): string {
  let redacted = text;
  for (const [name, value] of Object.entries(env)) {
    if (value && CREDENTIAL_NAME.test(name)) redacted = redacted.replaceAll(value, '[redacted]');
  }
  return redacted
    .replace(/sk-ant-[\w-]+/g, '[redacted]')
    .replace(/(Bearer\s+)[^\s"']+/gi, '$1[redacted]');
}
