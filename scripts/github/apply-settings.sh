#!/usr/bin/env bash
#
# Applies the GitHub repository settings this project relies on, from the
# committed sources of truth (design D9 in
# openspec/changes/archive/2026-10-18-ci-release-pipeline/design.md):
#
#   1. repository merge settings: rebase merging only, merged branches deleted
#   2. Actions permissions: enabled, all actions allowed, SHA pinning required;
#      the default workflow token is read-only and may create pull requests
#      (release-please needs that for its release pull request)
#   3. vulnerability alerts: on (Renovate turns them into fix(deps) PRs)
#   4. secret scanning and push protection: on (the extra modes stay off, A9)
#   5. CodeQL default setup: code scanning on, GitHub's default query suite
#   6. the `main` ruleset, from .github/rulesets/main.json
#   7. the `production` environment: custom branch policy limited to `main`,
#      and the deploy credential names reported as set or missing
#      (CLOUDFLARE_API_TOKEN and NEON_MIGRATOR_URL secrets,
#      CLOUDFLARE_ACCOUNT_ID variable)
#   8. the repository-level CI database credential names reported as set or
#      missing (NEON_CI_API_KEY secret, NEON_CI_PROJECT_ID variable)
#   9. the `backups` environment: the same branch policy as `production`, and
#      the backup credential names reported as set or missing (NEON_BACKUP_URL,
#      R2_BACKUP_ACCESS_KEY_ID and R2_BACKUP_SECRET_ACCESS_KEY secrets,
#      R2_BACKUP_ENDPOINT and R2_BACKUP_BUCKET variables)
#
# Usage:
#   scripts/github/apply-settings.sh           apply drift (idempotent)
#   scripts/github/apply-settings.sh --check   report drift, change nothing,
#                                              exit non-zero when any exists
#
# Every step compares the current value with the desired one: a step that
# already matches prints `unchanged`, and the others print `updated` (or
# `drifted`, under --check). `gh` must be authenticated as a repository
# admin; these are admin-only settings.

set -euo pipefail

REPO="ycmcuenca/ycmcuenca-core"
RULESET_NAME="main"

README_USAGE="usage: $0 [--check]"

mode="apply"
case "${1:-}" in
  --check) mode="check" ;;
  "") ;;
  *)
    printf '%s\n' "$README_USAGE" >&2
    exit 2
    ;;
esac

# The committed ruleset body, resolved relative to this script so the script
# works from any working directory.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
RULESET_FILE="$REPO_ROOT/.github/rulesets/$RULESET_NAME.json"

# Set when any step differs; only --check turns it into a non-zero exit.
drift_found=0

die() {
  printf '%s\n' "$*" >&2
  exit 1
}

# handle_step <name> <drift-detail> <apply-command> [argument...]
# An empty detail means the step already matches. Otherwise the detail names
# exactly what differs: shown (and counted as drift) under --check, applied
# and reported as `updated` otherwise.
handle_step() {
  local name="$1" detail="$2"
  shift 2
  if [ -z "$detail" ]; then
    printf '%s: unchanged\n' "$name"
  elif [ "$mode" = "check" ]; then
    printf '%s: drifted (%s)\n' "$name" "$detail"
    drift_found=1
  else
    "$@"
    printf '%s: updated (%s)\n' "$name" "$detail"
  fi
}

# --- Admin check ------------------------------------------------------------
# Most of these settings are admin-only, so fail before touching anything.

command -v gh >/dev/null 2>&1 || die "gh (the GitHub CLI) is required"
gh auth status >/dev/null 2>&1 || die "gh is not authenticated; run 'gh auth login' first"
if [ "$(gh api "repos/$REPO" --jq '.permissions.admin')" != "true" ]; then
  die "the authenticated gh user is not an admin of $REPO; these settings are admin-only"
fi

# --- 1. Merge settings ------------------------------------------------------
# Rebase merging only and delete merged head branches (D9). `-F` sends real
# booleans.

apply_merge_settings() {
  gh api --method PATCH "repos/$REPO" \
    -F allow_rebase_merge=true \
    -F allow_squash_merge=false \
    -F allow_merge_commit=false \
    -F delete_branch_on_merge=true >/dev/null
}

merge_detail=""
repo_json="$(gh api "repos/$REPO")"
for field in allow_rebase_merge allow_squash_merge allow_merge_commit delete_branch_on_merge; do
  case "$field" in
    allow_rebase_merge | delete_branch_on_merge) desired="true" ;;
    *) desired="false" ;;
  esac
  current="$(printf '%s' "$repo_json" | jq -r ".$field")"
  if [ "$current" != "$desired" ]; then
    merge_detail="${merge_detail}${merge_detail:+; }$field: $current -> $desired"
  fi
done
handle_step "merge settings" "$merge_detail" apply_merge_settings

# --- 2. Actions permissions -------------------------------------------------
# Actions enabled, all actions allowed, but every `uses:` reference must be a
# full commit SHA, enforced by the platform as well as by CI (D9, D10).

apply_actions_permissions() {
  gh api --method PUT "repos/$REPO/actions/permissions" \
    -F enabled=true \
    -f allowed_actions=all \
    -F sha_pinning_required=true >/dev/null
}

actions_detail=""
actions_json="$(gh api "repos/$REPO/actions/permissions")"
for field in enabled allowed_actions sha_pinning_required; do
  case "$field" in
    allowed_actions) desired="all" ;;
    *) desired="true" ;;
  esac
  current="$(printf '%s' "$actions_json" | jq -r ".$field")"
  if [ "$current" != "$desired" ]; then
    actions_detail="${actions_detail}${actions_detail:+; }$field: $current -> $desired"
  fi
done
handle_step "actions permissions" "$actions_detail" apply_actions_permissions

# The token every workflow starts from: read-only, and allowed to create pull
# requests, which release-please needs for its release pull request. The first
# release needed the gate enabled by hand before that request could open; the
# script now manages it.

apply_workflow_permissions() {
  gh api --method PUT "repos/$REPO/actions/permissions/workflow" \
    -f default_workflow_permissions=read \
    -F can_approve_pull_request_reviews=true >/dev/null
}

workflow_detail=""
workflow_json="$(gh api "repos/$REPO/actions/permissions/workflow")"
for field in default_workflow_permissions can_approve_pull_request_reviews; do
  case "$field" in
    default_workflow_permissions) desired="read" ;;
    *) desired="true" ;;
  esac
  current="$(printf '%s' "$workflow_json" | jq -r ".$field")"
  if [ "$current" != "$desired" ]; then
    workflow_detail="${workflow_detail}${workflow_detail:+; }$field: $current -> $desired"
  fi
done
handle_step "workflow permissions" "$workflow_detail" apply_workflow_permissions

# --- 3. Vulnerability alerts ------------------------------------------------
# Dependabot vulnerability alerts feed Renovate's `vulnerabilityAlerts` (D11);
# Dependabot's own security updates stay off. The endpoint answers 204 when
# the alerts are on and 404 when they are off. gh prints the response status
# line even for the 404; anything that is neither 204 nor 404 - a network or
# auth failure - is an error, never "off".

apply_vulnerability_alerts() {
  gh api --method PUT "repos/$REPO/vulnerability-alerts" >/dev/null
}

vulnerability_detail=""
vuln_probe="$(gh api -i "repos/$REPO/vulnerability-alerts" 2>&1 || true)"
vuln_status="$(printf '%s\n' "$vuln_probe" | awk '/^HTTP\// { print $2; exit }')"
case "$vuln_status" in
  204) ;;
  404) vulnerability_detail="disabled" ;;
  *)
    die "vulnerability alerts check failed (HTTP '${vuln_status:-no response}')" \
      "only a 404 means the alerts are off, so this is an error"
    ;;
esac
handle_step "vulnerability alerts" "$vulnerability_detail" apply_vulnerability_alerts

# --- 4. Secret scanning and push protection --------------------------------
# The repository is public, so credentials must never reach its history:
# secret scanning finds them, push protection blocks them before they are
# pushed. Only these two are managed (A9 keeps the non-provider patterns
# and the validity checks off).

apply_secret_scanning() {
  gh api --method PATCH "repos/$REPO" --input - >/dev/null <<'JSON'
{
  "security_and_analysis": {
    "secret_scanning": { "status": "enabled" },
    "secret_scanning_push_protection": { "status": "enabled" }
  }
}
JSON
}

secret_scanning_detail=""
security_and_analysis_json="$(gh api "repos/$REPO" --jq '.security_and_analysis')"
for feature in secret_scanning secret_scanning_push_protection; do
  current="$(printf '%s' "$security_and_analysis_json" | jq -r ".${feature}.status // \"unknown\"")"
  if [ "$current" != "enabled" ]; then
    secret_scanning_detail="${secret_scanning_detail}${secret_scanning_detail:+; }$feature: $current -> enabled"
  fi
done
handle_step "secret scanning and push protection" "$secret_scanning_detail" apply_secret_scanning

# --- 5. CodeQL default setup ------------------------------------------------
# Code scanning on, with GitHub's default query suite and its choice of
# languages (D12). Not a required check: findings are triaged, not
# merge-blocking.

apply_code_scanning() {
  gh api --method PATCH "repos/$REPO/code-scanning/default-setup" \
    -f state=configured \
    -f query_suite=default >/dev/null
}

code_scanning_detail=""
code_scanning_json="$(gh api "repos/$REPO/code-scanning/default-setup" 2>/dev/null || printf '{}')"
current_state="$(printf '%s' "$code_scanning_json" | jq -r '.state // "unknown"')"
if [ "$current_state" != "configured" ]; then
  code_scanning_detail="state: $current_state -> configured"
else
  current_suite="$(printf '%s' "$code_scanning_json" | jq -r '.query_suite // "unknown"')"
  if [ "$current_suite" != "default" ]; then
    code_scanning_detail="query_suite: $current_suite -> default"
  fi
fi
handle_step "code scanning default setup" "$code_scanning_detail" apply_code_scanning

# --- 6. The `main` ruleset --------------------------------------------------
# Upsert by name: PUT when it exists, POST when it does not (D9). The
# comparison keeps only the fields the committed file defines - and, per
# rule, only the parameters the file sets - dropping everything the API adds
# (ids, URLs, timestamps, defaulted parameters) - but it compares the sorted
# list of rule types in full, so a rule added outside the committed file is
# drift. An applied ruleset therefore compares equal and a re-run changes
# nothing.

canonical_ruleset() { # canonical_ruleset <json> <desired-json>
  jq -S --argjson desired "$2" '
    {
      name: .name,
      target: .target,
      enforcement: .enforcement,
      bypass_actors: .bypass_actors,
      conditions: (.conditions | .ref_name.exclude = (.ref_name.exclude // [])),
      rules: (
        [
          $desired.rules[] as $desired_rule |
          (.rules[] | select(.type == $desired_rule.type)) as $current_rule |
          {
            type: $current_rule.type,
            parameters: (
              ($current_rule.parameters // {}) as $current_parameters |
              ($desired_rule.parameters // {}) as $desired_parameters |
              $current_parameters |
              with_entries(select(.key as $key | $desired_parameters | has($key)))
            )
          }
        ] | sort_by(.type)
      ),
      rule_types: ([.rules[].type] | sort)
    }
  ' <<< "$1"
}

apply_ruleset() {
  if [ -n "$ruleset_id" ]; then
    gh api --method PUT "repos/$REPO/rulesets/$ruleset_id" --input "$RULESET_FILE" >/dev/null
  else
    gh api --method POST "repos/$REPO/rulesets" --input "$RULESET_FILE" >/dev/null
  fi
}

ruleset_id="$(gh api --paginate "repos/$REPO/rulesets" \
  --jq ".[] | select(.name == \"$RULESET_NAME\") | .id" | sed -n '1p')"
ruleset_detail=""
if [ -z "$ruleset_id" ]; then
  ruleset_detail="not present"
else
  current_ruleset="$(gh api "repos/$REPO/rulesets/$ruleset_id")"
  if [ "$(canonical_ruleset "$current_ruleset" "$(cat "$RULESET_FILE")")" != \
    "$(canonical_ruleset "$(cat "$RULESET_FILE")" "$(cat "$RULESET_FILE")")" ]; then
    ruleset_detail="differs from .github/rulesets/$RULESET_NAME.json"
  fi
fi
handle_step "$RULESET_NAME ruleset" "$ruleset_detail" apply_ruleset

# --- 7. The `production` environment ----------------------------------------
# The deploy job runs in this environment, so the Cloudflare credentials and
# the migrator's database URL are scoped to it and only `main` may use them
# (design D3 in
# openspec/changes/archive/2026-10-18-edge-infrastructure/design.md; design D9
# and D10 in openspec/changes/content-store/design.md). Step 9 runs the same
# functions for the `backups` environment. Each environment is upserted, never
# recreated, and its branch policies converge to exactly `main`. A missing
# credential can only be reported by name - the script cannot set the secret's
# value - so it counts as drift under --check and stays a note otherwise (the
# owner sets it once).

# environment_branch_policies <name>: the environment's custom branch policies,
# one `id<TAB>name` line each. Empty when it has none. These helpers run inside
# command substitutions, where bash turns `set -e` off, so each failed read ends
# the call explicitly.
environment_branch_policies() {
  local environment_name="$1" policies_json
  policies_json="$(gh api "repos/$REPO/environments/$environment_name/deployment-branch-policies")" \
    || die "could not read the branch policies of $environment_name"
  printf '%s' "$policies_json" | jq -r '.branch_policies[]? | "\(.id)\t\(.name)"'
}

# apply_environment <name>: upserts the environment, then converges its custom
# branch policies to exactly `main`. It reads the policies itself, so no state
# is shared between environments.
apply_environment() {
  local environment_name="$1" policies_tsv main_policy_id policy_id policy_name
  gh api --method PUT "repos/$REPO/environments/$environment_name" --input - >/dev/null <<'JSON'
{
  "deployment_branch_policy": {
    "protected_branches": false,
    "custom_branch_policies": true
  }
}
JSON
  policies_tsv="$(environment_branch_policies "$environment_name")"
  main_policy_id="$(printf '%s' "$policies_tsv" | awk -F'\t' '$2 == "main" { print $1; exit }')"
  if [ -z "$main_policy_id" ]; then
    gh api --method POST "repos/$REPO/environments/$environment_name/deployment-branch-policies" \
      -f name=main -f type=branch >/dev/null
  fi
  while IFS=$'\t' read -r policy_id policy_name; do
    if [ -n "$policy_id" ] && [ "$policy_name" != "main" ]; then
      gh api --method DELETE "repos/$REPO/environments/$environment_name/deployment-branch-policies/$policy_id" >/dev/null
    fi
  done <<< "$policies_tsv"
}

# environment_drift <name>: prints what differs from the committed environment,
# or `not present` when it does not exist. Prints nothing when it matches.
environment_drift() {
  local environment_name="$1" probe status environment_json policies_tsv policy_names policy_mode detail=""
  # gh prints the 404's JSON body even though the call failed, so the absence
  # of the environment is a status check, never an empty response (step 3 uses
  # the same probe).
  probe="$(gh api -i "repos/$REPO/environments/$environment_name" 2>&1 || true)"
  status="$(printf '%s\n' "$probe" | awk '/^HTTP\// { print $2; exit }')"
  case "$status" in
    200)
      environment_json="$(gh api "repos/$REPO/environments/$environment_name")" \
        || die "could not read the $environment_name environment"
      policies_tsv="$(environment_branch_policies "$environment_name")" || exit 1
      policy_names="$(printf '%s' "$policies_tsv" | cut -f2 | paste -sd, -)"
      if [ "$policy_names" != "main" ]; then
        detail="branch policies: ${policy_names:-none} -> main"
      fi
      policy_mode="$(printf '%s' "$environment_json" | jq -r '
        .deployment_branch_policy as $policy |
        if $policy == null then "all branches"
        elif $policy.protected_branches == true then "protected branches"
        elif $policy.custom_branch_policies == true then "custom"
        else "none" end')"
      if [ "$policy_mode" != "custom" ]; then
        detail="${detail}${detail:+; }branch policy mode: $policy_mode -> custom"
      fi
      ;;
    404)
      detail="not present"
      ;;
    *)
      die "environment check failed (HTTP '${status:-no response}')" \
        "only a 404 means the environment does not exist, so this is an error"
      ;;
  esac
  printf '%s' "$detail"
}

# environment_credentials <name> <drift-detail> <README-section> <kind:NAME>...
# Reports the credential names the environment lacks, in the order given; kind
# is `secret` or `variable`. Names only, never values: naming a missing one
# cannot leak anything, and without the environment none can exist.
environment_credentials() {
  local environment_name="$1" environment_detail="$2" section="$3"
  local secret_names="" variable_names="" missing="" entry kind credential_name names
  shift 3
  if [ "$environment_detail" != "not present" ]; then
    secret_names="$(gh api "repos/$REPO/environments/$environment_name/secrets" --jq '.secrets[].name')"
    variable_names="$(gh api "repos/$REPO/environments/$environment_name/variables" --jq '.variables[].name')"
  fi
  for entry in "$@"; do
    kind="${entry%%:*}"
    credential_name="${entry#*:}"
    if [ "$kind" = "secret" ]; then
      names="$secret_names"
    else
      names="$variable_names"
    fi
    if ! grep -qx "$credential_name" <<< "$names"; then
      missing="${missing}${missing:+; }$credential_name ($kind) not set"
    fi
  done
  if [ -z "$missing" ]; then
    printf '%s: unchanged\n' "$environment_name credentials"
  elif [ "$mode" = "check" ]; then
    printf '%s: drifted (%s)\n' "$environment_name credentials" "$missing"
    drift_found=1
  else
    printf '%s: missing (%s); set them by hand (see README, "%s")\n' \
      "$environment_name credentials" "$missing" "$section"
  fi
}

# manage_environment <name> <README-section> <kind:NAME>...: the step that the
# `production` and `backups` environments share. Its state is all local, so one
# environment never overwrites another's.
manage_environment() {
  local environment_name="$1" section="$2" environment_detail
  shift 2
  environment_detail="$(environment_drift "$environment_name")"
  handle_step "$environment_name environment" "$environment_detail" \
    apply_environment "$environment_name"
  environment_credentials "$environment_name" "$environment_detail" "$section" "$@"
}

manage_environment production Deploying \
  secret:CLOUDFLARE_API_TOKEN variable:CLOUDFLARE_ACCOUNT_ID secret:NEON_MIGRATOR_URL

# --- 8. The CI database credentials -----------------------------------------
# The `database` job in .github/workflows/ci.yml creates a branch of the
# project that only CI may reach (design D7 and D10 in
# openspec/changes/content-store/design.md). Both live at repository level, not
# in an environment, because a pull-request job reads them without one; the key
# is scoped to the CI project, so a leak of a fork runner's environment could
# still not touch production. As in step 7, only names are read.

repository_secret_names="$(gh api "repos/$REPO/actions/secrets" --jq '.secrets[].name')"
repository_variable_names="$(gh api "repos/$REPO/actions/variables" --jq '.variables[].name')"
ci_credentials_detail=""
if ! grep -qx 'NEON_CI_API_KEY' <<< "$repository_secret_names"; then
  ci_credentials_detail="NEON_CI_API_KEY (secret) not set"
fi
if ! grep -qx 'NEON_CI_PROJECT_ID' <<< "$repository_variable_names"; then
  ci_credentials_detail="${ci_credentials_detail}${ci_credentials_detail:+; }NEON_CI_PROJECT_ID (variable) not set"
fi
if [ -z "$ci_credentials_detail" ]; then
  printf '%s: unchanged\n' "ci database credentials"
elif [ "$mode" = "check" ]; then
  printf '%s: drifted (%s)\n' "ci database credentials" "$ci_credentials_detail"
  drift_found=1
else
  printf '%s: missing (%s); set them by hand (see README)\n' \
    "ci database credentials" "$ci_credentials_detail"
fi

# --- 9. The `backups` environment -------------------------------------------
# The backup and restore-drill workflows run in this environment, so the backup
# credentials are scoped to it, and only `main` may use them (the
# repository-governance spec, "Backups deployment environment"). As in step 7,
# only names are read: the owner sets the values once.

manage_environment backups "Backups (owner)" \
  secret:NEON_BACKUP_URL secret:R2_BACKUP_ACCESS_KEY_ID secret:R2_BACKUP_SECRET_ACCESS_KEY \
  variable:R2_BACKUP_ENDPOINT variable:R2_BACKUP_BUCKET

# --- Result -----------------------------------------------------------------

if [ "$mode" = "check" ]; then
  if [ "$drift_found" -ne 0 ]; then
    printf '\n%s\n' "Drift found: re-run without --check to update." >&2
    exit 1
  fi
  printf '\n%s\n' "Everything matches the committed settings."
fi
