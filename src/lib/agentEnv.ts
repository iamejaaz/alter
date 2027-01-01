import { Connection, Connector, connectorLine, isCodexUrl, isLocalAgentUrl, profileOf } from "./store";
import { connectorForm, protectConnector, typedValues, valuesProblem } from "./systemKeys";

export interface EnvForm { env: string; system: boolean }

const wrap = (env = ""): Connector => ({ id: "env", name: "env", kind: "command", env, enabled: true });
const typed = (form: EnvForm, saved?: string) => typedValues({ ...wrap(form.env), system: form.system }, wrap(saved));

export function envForm(saved?: string): EnvForm {
  const form = connectorForm(wrap(saved));
  return { env: form.env ?? "", system: !!form.system };
}

function envMap(env = "") {
  const values: Record<string, string> = {};
  for (const line of env.split("\n")) {
    const pair = line.match(connectorLine.env);
    if (pair) values[pair[1]] = pair[2].trim();
  }
  return values;
}

export const hasOwnKey = (env?: string) => {
  const values = envMap(env);
  return !!(values.ANTHROPIC_AUTH_TOKEN || values.ANTHROPIC_API_KEY);
};

export const ownAddress = (env?: string) => !!envMap(env).ANTHROPIC_BASE_URL;

const account = (c: Connection) => JSON.stringify([c.baseUrl, profileOf(c), !!c.apiKey]);

export function envProblem(form: EnvForm, c: Connection, all: Connection[] = []) {
  const values = envMap(form.env);
  const reserved = Object.keys(values).find((name) => /^(PATH|HOME|USERPROFILE|CLAUDE_CONFIG_DIR|CLAUDE_CODE_REMOTE_MEMORY_DIR|CODEX_HOME|(GIT|DYLD|LD)_.*)$/i.test(name));
  if (reserved) return `Alter sets ${reserved} itself. Remove that line.`;
  if (!isCodexUrl(c.baseUrl) && values.ANTHROPIC_BASE_URL && !c.apiKey && !hasOwnKey(form.env))
    return "Add ANTHROPIC_AUTH_TOKEN for this address too. Without it your Claude sign in would be sent there.";
  const same = form.env.trim() && all.find((other) => other.id !== c.id && account(other) === account(c));
  if (same) return `"${same.name}" uses the same sign in and would get these settings too. Keep only one of the two connections first.`;
  return valuesProblem(typed(form, c.env), form.system, wrap(c.env));
}

export async function savedEnv(form: EnvForm, before?: string) {
  const next = typed(form, before);
  return (form.system ? await protectConnector(next) : next).env?.trim() || undefined;
}

export const envHolders = (connections: Connection[] = []) => connections.filter((c) => c.env).map((c) => wrap(c.env));

export const agentEnvs = (connections: Connection[] = []) => connections
  .filter((c) => c.env && isLocalAgentUrl(c.baseUrl))
  .map((c) => ({ codex: isCodexUrl(c.baseUrl), alterProfile: profileOf(c), apiKey: !!c.apiKey && !isCodexUrl(c.baseUrl), env: envMap(c.env) }));
