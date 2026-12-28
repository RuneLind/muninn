/** The refusals of a model this instance cannot run (`connectorCanRun`). The page shows `error` as it is. */
import type { Context } from "hono";
import { connectorCanRun } from "../ai/connector-availability.ts";
import type { BotConfig } from "../bots/config.ts";
import { listConnectors, type Connector } from "../db/connectors.ts";
import { chatText } from "./views/components/chat-texts.ts";

type Named = Pick<Connector, "name" | "connectorType">;
const refusal = (c: Context, error: string) => c.json({ error, code: "connector_unavailable" }, 400);

export const botConnectorRuns = (bot: BotConfig): boolean => connectorCanRun(bot.connector ?? "claude-cli");

/** For a route that stores a choice: null when it runs, or none is named. */
export function refuseConnector(c: Context, connector: Named | null): Response | null {
  return !connector || connectorCanRun(connector.connectorType) ? null : refusal(c, chatText("connectorRefused", connector.name));
}

/** Before a turn, and before anything of it is stored: `connector` is what it runs on in place of the bot's own. */
export async function refuseTurn(c: Context, bot: BotConfig, connector: Named | null): Promise<Response | null> {
  if (connector ? connectorCanRun(connector.connectorType) : botConnectorRuns(bot)) return null;
  // A list that cannot be read is no proof that nothing runs.
  const other = botConnectorRuns(bot) || (await listConnectors().then((all) => all.some((x) => connectorCanRun(x.connectorType)), () => true));
  if (!other) return refusal(c, chatText("noModelRuns"));
  return connector ? refuseConnector(c, connector) : refusal(c, chatText("botModelRefused"));
}
