/** A child process is not a security sandbox. This prevents accidental ambient
 * credential inheritance; host capabilities are separately restricted. */
const OS_ENVIRONMENT_KEYS = new Set([
  'PATH', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT',
  'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
]);

export function createDshHostEnvironment(
  input: { runtimeRoot: string; sessionRoot: string; apiKey: string; baseUrl?: string; model?: string },
  ambient: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  // Windows names are case-insensitive. Canonicalize them so duplicate Path/PATH
  // keys cannot select an unintended executable search path.
  for (const [name, value] of Object.entries(ambient)) {
    const key = name.toUpperCase();
    if (OS_ENVIRONMENT_KEYS.has(key) && value !== undefined) env[key] = value;
  }
  return {
    ...env,
    DSH_RUNTIME_ROOT: input.runtimeRoot,
    DSH_SESSION_ROOT: input.sessionRoot,
    DEEPSEEK_API_KEY: input.apiKey,
    ...(input.baseUrl ? { OPENAI_BASE_URL: input.baseUrl, DEEPSEEK_BASE_URL: input.baseUrl } : {}),
    ...(input.model ? { DEEPSEEK_MODEL: input.model } : {}),
  };
}
