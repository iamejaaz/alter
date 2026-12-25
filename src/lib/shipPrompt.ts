export type Ship = "commit" | "push" | "pr";

export const shipLabel = (action: Ship, clean: boolean) => ({
  commit: "Commit",
  push: clean ? "Push" : "Commit and push",
  pr: clean ? "Open a pull request" : "Commit and open a pull request",
})[action];

export interface ShipPlace { repo?: string; repos: string[] }

export function shipPrompt(action: Ship, clean: boolean, where?: ShipPlace) {
  const steps = [];
  const named = (name: string) => name || "the chat folder itself";
  if (where?.repo !== undefined) steps.push(where.repo ? `Work only in the repository ${where.repo}, which is below the chat folder.` : "Work only in the repository of the chat folder itself, not in the ones below it.");
  else if (where) steps.push(`This folder holds several Git repositories. Do the steps below separately in ${where.repos.length ? `each repository with changes: ${where.repos.map(named).join(", ")}` : "each repository that needs them"}.`);
  if (!clean) steps.push(
    "Look at the current changes with git status and git diff. Leave out files that do not belong to this work, build output and anything that looks like a secret, and tell me what you left out.",
    ...(action === "pr" ? ["If the current branch is the default branch, create a new branch with a short fitting name first."] : []),
    "Commit the changes. Write the message in the style of the recent commits here and follow the project's own rules. Use one commit per concern.");
  else steps.push("Check git status and which commits are not on the remote yet. If there is nothing to send, say so and stop. Leave uncommitted changes as they are and mention them.");
  if (action === "push") steps.push("Push the current branch to its remote.");
  if (action === "pr") steps.push(
    ...(clean ? ["If those commits are on the default branch, create a new branch with a short fitting name for them first and leave the default branch as it is."] : []),
    "Push the branch. If it already has an open pull request, that updates it, so do not open a second one.",
    "Otherwise open a pull request with gh pr create. If the remote is not on GitHub, stop after the push and say so. Follow the project's pull request template, with a short title and a description of what changes for the user.");
  steps.push(`Never force push, never skip hooks and never rewrite existing commits. If a step fails or needs a decision, stop and say what happened.${action === "commit" ? " Do not push." : ""}`,
    action === "pr" ? "Finish with the link to the pull request." : "Finish with one line for each commit.");
  return steps.map((step, i) => `${i + 1}. ${step}`).join("\n");
}
