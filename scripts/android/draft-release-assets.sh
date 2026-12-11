#!/usr/bin/env bash

# Shared by the Android signing and download workflows after the exact-main check.
android_draft_metadata() {
  local metadata
  [[ "$ARTIFACT_RELEASE_ID" =~ ^[1-9][0-9]*$ ]] || return 1
  [[ "$DEPLOY_COMMIT" =~ ^[a-f0-9]{40}$ ]] || return 1
  [[ "$(gh api "repos/$GITHUB_REPOSITORY" --jq .private)" == 'true' ]] || return 1
  metadata=$(gh api "repos/$GITHUB_REPOSITORY/releases/$ARTIFACT_RELEASE_ID") || return 1
  jq -e --arg commit "$DEPLOY_COMMIT" --arg prefix "internal-android-3.4.2-156-$DEPLOY_COMMIT-" \
    '.draft == true and .target_commitish == $commit and (.tag_name | startswith($prefix))' \
    <<< "$metadata" >/dev/null || return 1
  printf '%s\n' "$metadata"
}

android_draft_asset() {
  local metadata="$1" name="$2"
  jq -cer --arg name "$name" '
    [.assets[] | select(.name == $name and .state == "uploaded" and .size > 0
      and (.digest // "" | test("^sha256:[a-f0-9]{64}$")))]
    | if length == 1 then .[0] else error("Expected one uploaded asset named " + $name) end
  ' <<< "$metadata"
}

android_draft_upload() {
  local file name digest uploaded
  for file in "$@"; do
    name=${file##*/}
    [[ "$name" =~ ^[A-Za-z0-9.-]+$ && -s "$file" ]] || return 1
    digest="sha256:$(sha256sum -- "$file" | cut -d' ' -f1)" || return 1
    uploaded=$(curl --fail-with-body --silent --show-error \
      --connect-timeout 30 --max-time 1200 \
      -H "Authorization: Bearer ${GH_TOKEN:?}" -H 'Content-Type: application/octet-stream' \
      --data-binary "@$file" \
      "https://uploads.github.com/repos/$GITHUB_REPOSITORY/releases/$ARTIFACT_RELEASE_ID/assets?name=$name") || return 1
    jq -e --arg name "$name" --arg digest "$digest" \
      '.state == "uploaded" and .name == $name and .digest == $digest' \
      <<< "$uploaded" >/dev/null || return 1
  done
}

android_draft_download() {
  local metadata="$1" name="$2" destination="$3" asset id digest
  asset=$(android_draft_asset "$metadata" "$name") || return 1
  id=$(jq -er '.id | select(type == "number")' <<< "$asset") || return 1
  digest=$(jq -er .digest <<< "$asset") || return 1
  gh api -H 'Accept: application/octet-stream' \
    "repos/$GITHUB_REPOSITORY/releases/assets/$id" > "$destination" || return 1
  [[ "sha256:$(sha256sum -- "$destination" | cut -d' ' -f1)" == "$digest" ]]
}
