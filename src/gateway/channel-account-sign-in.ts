import { isChannelAccountExplicitlyDisabled } from "../channels/account-config-enabled.js";
import {
  readChannelAccountConfigured,
  resolveChannelAccountEnabled,
} from "../channels/account-configuration.js";
import { getLoadedChannelPluginForRead } from "../channels/plugins/registry-loaded.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { normalizeAccountId } from "../routing/account-id.js";
import { findActiveDegradedSecretOwner } from "../secrets/runtime-degraded-state.js";

/**
 * Whether the Gateway would start this chat account, by the rules channel startup uses.
 * An account that cannot be checked counts as usable: callers end access on false.
 */
export async function canSignInThroughChannelAccount(
  cfg: OpenClawConfig,
  channel: string,
  accountId: string,
): Promise<boolean> {
  if (isChannelAccountExplicitlyDisabled({ cfg, channel, accountId })) {
    return false;
  }
  const plugin = getLoadedChannelPluginForRead(channel);
  if (!plugin) {
    return true;
  }
  const id = normalizeAccountId(accountId);
  try {
    const listed = plugin.config
      .listAccountIds(cfg)
      .find((entry) => normalizeAccountId(entry) === id);
    if (listed === undefined) {
      return false;
    }
    if (findActiveDegradedSecretOwner("account", `${channel}:${id}`)) {
      return true;
    }
    const account: unknown = plugin.config.resolveAccount(cfg, listed);
    return (
      resolveChannelAccountEnabled({ plugin, account, cfg }) &&
      (await readChannelAccountConfigured({ plugin, account, cfg }))
    );
  } catch {
    return true;
  }
}
