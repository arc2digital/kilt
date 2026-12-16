#!/bin/sh
set -eu

input=$(cat)
tool_name=$(printf '%s' "$input" | jq -r '.toolName // .name // empty')
command=$(printf '%s' "$input" | jq -r '.toolInput.command // .input.command // empty')

case "$tool_name" in
  bash|run_in_terminal|terminal)
    ;;
  *)
    exit 0
    ;;
esac

case "$command" in
  *"bun test"*|*"bun x vitest"*|*"npx vitest"*|*"npm exec vitest"*)
    printf '%s\n' '{
      "hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": "Use the repository test policy: run `bun run test` (or `bun run test -- <selector>`) so Vitest applies the Vite/Svelte transform."
      }
    }'
    ;;
esac
