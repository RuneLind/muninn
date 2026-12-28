/**
 * Can this instance run a turn on a connector of this type? For the model menu and the routes that store
 * a choice. It says no only on evidence, so a personal instance keeps what works there:
 *
 * - `claude-cli`: the shared (`nais`) image has no CLI (`WITH_CLI=false`), the rule of `assertHaikuCliAvailable`.
 * - `claude-sdk`: no credential in the environment, on any instance; the connector itself refuses then.
 * - `copilot-sdk`: no token in the environment of the shared instance. Elsewhere the login can be
 *   `gh auth login`'s, which muninn cannot see, so it is never refused.
 * - `openai-compat`: never refused. Only asking the server tells whether it answers.
 */
import type { ConnectorType } from "../bots/config.ts";
import { resolveServingProfile, resolveVertexConfig, type MuninnProfile } from "../config.ts";
import { hasHaikuDirectAuth } from "./haiku-direct.ts";

/** Env names that, when set, authenticate the Copilot runtime ahead of the CLI login. */
export const COPILOT_TOKEN_ENV = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const;

/** An Anthropic credential, or Vertex, which needs none (see `assertHaveAuth`). */
export const hasClaudeSdkAuth = (): boolean => hasHaikuDirectAuth() || resolveVertexConfig().enabled;

export function connectorCanRun(type: ConnectorType, profile: MuninnProfile = resolveServingProfile()): boolean {
  if (type === "claude-sdk") return hasClaudeSdkAuth();
  if (profile !== "nais") return true;
  if (type === "copilot-sdk") return COPILOT_TOKEN_ENV.some((name) => !!process.env[name]);
  return type !== "claude-cli";
}
