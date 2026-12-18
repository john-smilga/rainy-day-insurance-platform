#!/usr/bin/env bash
# PreToolUse hook for Bash: keep secrets out of the terminal and the session transcript.
#
# .gitignore protects a secret on disk. It does nothing once the value is printed,
# because the output is kept in scrollback and in the transcript.
#
# Three checks, in order:
#   1. The command would print a secret file (env files, Terraform state and
#      variable files, AWS credentials, SSH keys).
#   2. The command would print the whole environment, or one variable from it.
#   3. The command contains the literal value of a variable from a local env file.
#
# Naming a secret file without printing it is allowed (ls, node --env-file=...).
# If jq is missing or the input cannot be read, the hook allows the command.
set -uo pipefail

command -v jq >/dev/null 2>&1 || exit 0

payload="$(cat)" || exit 0
cmd="$(printf '%s' "$payload" | jq -r '.tool_input.command // ""' 2>/dev/null)" || exit 0
[ -z "$cmd" ] && exit 0

cwd="$(printf '%s' "$payload" | jq -r '.cwd // ""' 2>/dev/null)"
[ -n "$cwd" ] && [ -d "$cwd" ] || cwd="$PWD"

deny() {
  jq -cn --arg reason "$1" \
    '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$reason}}'
  exit 0
}

has() { printf '%s' "$cmd" | grep -Eq -- "$1"; }

# ---- check 1: printing a secret file ---------------------------------------

Q="\"'"
LEFT="(^|[/[:space:]${Q}=<])"
RIGHT="([[:space:]${Q};|&)]|\$)"

secret_file="${LEFT}(\.env(\.[A-Za-z0-9_-]+)?|[A-Za-z0-9_.-]*\.tfvars(\.json)?|[A-Za-z0-9_.-]*\.tfstate(\.backup)?|\.aws/credentials|\.npmrc|\.netrc|\.pgpass|credentials\.json|id_rsa|id_ed25519|id_ecdsa)${RIGHT}"
example_file="\.env\.example"
readers="cat|bat|less|more|head|tail|nl|tac|strings|xxd|od|hexdump|base64|grep|egrep|fgrep|rg|ag|awk|sed|cut|tr|diff|tee|dd|pbcopy|source|jq"
reader="${LEFT}(${readers})${RIGHT}"

if has "$secret_file" && ! has "$example_file"; then
  if has "$reader" || has "<[[:space:]]*[^[:space:]]*(\.env|\.tfvars|\.tfstate)"; then
    deny "Blocked: this command would print a secret file (an env file, Terraform state or variables, or a credentials file) into the terminal and the transcript. Load it inside the process instead (node --env-file, or let Terraform and the AWS CLI read it themselves). If one value is truly needed, ask the user for it."
  fi
fi

# Terraform can print state and secret outputs without naming a file.
if has "${LEFT}terraform[[:space:]]+(state[[:space:]]+(show|pull)|show|output[[:space:]]+(-raw|-json))"; then
  deny "Blocked: this Terraform command can print secret values from the state. Use 'terraform plan' or 'terraform state list', which show names and not secret values, or ask the user to run it."
fi

# ---- check 2: printing the environment -------------------------------------

if has "${LEFT}printenv${RIGHT}" ||
   has "(^|[;&|][[:space:]]*)[[:space:]]*env[[:space:]]*(\$|[|>;&])" ||
   has "${LEFT}export[[:space:]]+-p${RIGHT}" ||
   has "(console\.(log|error|info)|process\.stdout\.write)[[:space:]]*\([^)]*process\.env" ||
   has "${LEFT}(echo|printf)[[:space:]][^;|&]*\\\$\{?(AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|[A-Z0-9_]*(SECRET|TOKEN|PASSWORD|PRIVATE_KEY|DATABASE_URL|DB_URL)[A-Z0-9_]*)"; then
  deny "Blocked: this command prints environment variables, which can hold secrets. Setting a variable is fine; printing one is not. To test whether a variable is set, use the exit code and print nothing: node -e 'process.exit(process.env.NAME ? 0 : 1)'."
fi

# ---- check 3: a literal secret value in the command -------------------------

MIN_LEN=12
MAX_BYTES=65536

pairs="$(mktemp -t secret-guard)" || exit 0
trap 'rm -f "$pairs"' EXIT

dir="$cwd"
for _ in 1 2 3; do
  for f in "$dir"/.env "$dir"/.env.*; do
    [ -f "$f" ] || continue
    case "$f" in *.example) continue ;; esac
    size=$(wc -c <"$f" 2>/dev/null || echo 0)
    [ "$size" -gt "$MAX_BYTES" ] && continue
    grep -E '^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*[[:space:]]*=' "$f" >>"$pairs" 2>/dev/null
  done
  parent="$(dirname "$dir")"
  [ "$parent" = "$dir" ] && break
  dir="$parent"
done

# Ordinary settings are not secrets: matching them would block normal commands.
is_plain_setting() {
  case "$1" in
    development|production|staging|test|local|true|false) return 0 ;;
    http://localhost*|https://localhost*|http://127.0.0.1*) return 0 ;;
    us-east-*|us-west-*|eu-*|ap-*) return 0 ;;
  esac
  case "$1" in
    *[!0-9]*) return 1 ;;
    *) return 0 ;;
  esac
}

check_value() {
  [ ${#1} -lt $MIN_LEN ] && return
  is_plain_setting "$1" && return
  if printf '%s' "$cmd" | grep -qF -- "$1" 2>/dev/null; then
    deny "Blocked: this command contains the literal value of ${2} from an env file. Refer to the variable by name, or have the script load it inside the process. Never paste a credential into a command."
  fi
}

# The loop reads from a file, not a pipe, so the first deny ends the script.
while IFS= read -r line; do
  key="$(printf '%s' "${line%%=*}" | tr -d '[:space:]')"
  val="${line#*=}"
  case "$val" in
    \"*\") val="${val#\"}"; val="${val%\"}" ;;
    \'*\') val="${val#\'}"; val="${val%\'}" ;;
  esac
  [ -n "$val" ] || continue
  check_value "$val" "$key"
  # In a connection URL the password alone is the secret.
  case "$val" in
    *://*:*@*)
      creds="${val#*://}"; creds="${creds%%@*}"
      [ -n "${creds#*:}" ] && check_value "${creds#*:}" "${key} (password)"
      ;;
  esac
done <"$pairs"

exit 0
