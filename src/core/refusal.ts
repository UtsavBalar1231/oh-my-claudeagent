/** What a worker does after a denial. */
export const REFUSAL_RULE =
  "When a permission check denies a call or the user declines it, that decides the outcome the call was after. Do not get there through another tool, command, path or host. Report what stays undone and carry on with the rest. Retry only when the denial's own message says to wait and try again.";

/** The same rule for a main session, which can start agents. */
export const MAIN_REFUSAL_RULE = REFUSAL_RULE.replace("path or host", "path, host or child agent");
