import { describe, it, expect } from "vitest";
import { describeSecrets } from "./secretsPrompt.js";
import type { Project } from "./projects.js";

const project = { credentials: { SAUCE_USER: "ENV_U_X", SAUCE_PASS: "ENV_P_X", UNSET: "ENV_NONE_X" } } as unknown as Project;
const env = { ENV_U_X: "val-user-1", ENV_P_X: "val-pass-2" };

describe("describeSecrets", () => {
  it("lists configured names", () => {
    const t = describeSecrets(project, env);
    expect(t).toContain("SAUCE_USER, SAUCE_PASS");
    expect(t).toContain("never type credential values yourself");
  });
  it("omits names whose env var is unset or empty", () => {
    expect(describeSecrets(project, { ...env, ENV_P_X: "" })).not.toContain("SAUCE_PASS");
    expect(describeSecrets(project, env)).not.toContain("UNSET");
  });
  it("omits names whose value is shorter than the redaction minimum", () => {
    const t = describeSecrets(project, { ...env, ENV_P_X: "abc" });
    expect(t).not.toContain("SAUCE_PASS");
    expect(t).toContain("SAUCE_USER");
  });
  it("never includes values or env var names", () => {
    const t = describeSecrets(project, env);
    for (const s of ["val-user-1", "val-pass-2", "ENV_U_X", "ENV_P_X", "ENV_NONE_X"]) expect(t).not.toContain(s);
  });
  it("handles empty credentials / no project / nothing set", () => {
    const none = "No stored secrets are configured";
    expect(describeSecrets({ credentials: {} } as unknown as Project, env)).toContain(none);
    expect(describeSecrets(undefined, env)).toContain(none);
    expect(describeSecrets(project, {})).toContain(none);
  });
});
