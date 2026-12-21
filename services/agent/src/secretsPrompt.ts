import type { Project } from "./projects.js";

/** Secret NAMES (keys of project.credentials) whose env var is currently set to a non-empty value. Never values or env var names. */
export function availableSecretNames(project: Project | undefined, env: NodeJS.ProcessEnv): string[] {
  return Object.entries(project?.credentials ?? {})
    .filter(([, varName]) => Boolean(env[varName]))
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
