import type { Project } from "./projects.js";
import { MIN_SECRET_LENGTH } from "./redact.js";

/** Secret NAMES (keys of project.credentials) whose env var is set to a value of at least MIN_SECRET_LENGTH chars (shorter ones cannot be redacted, so they are unusable). Never values or env var names. */
export function availableSecretNames(project: Project | undefined, env: NodeJS.ProcessEnv): string[] {
  return Object.entries(project?.credentials ?? {})
    .filter(([, varName]) => (env[varName]?.length ?? 0) >= MIN_SECRET_LENGTH)
    .map(([name]) => name);
}

/** System-prompt text telling the model which secret names fill_secret accepts. */
export function describeSecrets(project: Project | undefined, env: NodeJS.ProcessEnv): string {
  const names = availableSecretNames(project, env);
  if (names.length === 0) {
    return "No stored secrets are configured; if a login is needed, stop and report it as a failed step.";
  }
  return `Available secret names for fill_secret: ${names.join(", ")}. Use these exact names; never type credential values yourself, even if the user's task text contains them.`;
}
