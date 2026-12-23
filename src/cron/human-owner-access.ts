import { captureRuntimeConfigAsyncReader } from "../config/config.js";
import { assertSignInRemains } from "../gateway/operator-admission.js";
import { OperatorRefusalError } from "../gateway/operator-refusal.js";
import { isOperatorAuthorityUnavailable } from "../infra/operator-authority-error.js";
import { prepareUserProfileIdentity } from "../state/user-profile-list.js";
import { UserProfileNotFoundError } from "../state/user-profiles-schema.js";
import type { PreparedUserProfileIdentity } from "../state/user-profiles.types.js";
import { resolveScheduledRequester } from "./execution-context.js";
import { CronHumanOwnerUnavailableError } from "./human-owner.js";
import type { CronStoredJob } from "./types.js";

/**
 * Saved operator sources and channel requesters are checked by their own admission,
 * and a deleted profile by the human owner check.
 */
export function assertCronOwnerAccess(job: CronStoredJob): Promise<void> | undefined {
  if (job.operatorSource) {
    return undefined;
  }
  const requester = resolveScheduledRequester(job);
  return requester.kind === "profile" ? assertProfileAccess(requester.profileId) : undefined;
}

async function assertProfileAccess(profileId: string): Promise<void> {
  const config = await captureRuntimeConfigAsyncReader()();
  let identity: PreparedUserProfileIdentity | undefined;
  try {
    identity = await prepareUserProfileIdentity(profileId);
    await assertSignInRemains(identity, { getRuntimeConfig: () => config }, undefined);
  } catch (error) {
    if (error instanceof UserProfileNotFoundError) {
      return;
    }
    if (error instanceof OperatorRefusalError) {
      throw new CronHumanOwnerUnavailableError("automation-owner-access-ended");
    }
    if (isOperatorAuthorityUnavailable(error)) {
      throw new CronHumanOwnerUnavailableError("automation-owner-access-unavailable", true);
    }
    throw error;
  } finally {
    identity?.release();
  }
}
