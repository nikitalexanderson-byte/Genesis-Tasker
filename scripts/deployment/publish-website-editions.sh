#!/usr/bin/env bash
set -euo pipefail

root=/home/u531952483/domains/genesiscalendar.com
host=u531952483@82.198.232.224
port=65002
[[ "$EXPECTED_CURRENT_COMMIT" =~ ^[a-f0-9]{40}$ ]]
[[ "$GITHUB_SHA" =~ ^[a-f0-9]{40}$ ]]
test -n "$HOSTINGER_DEPLOY_KEY"

umask 077
identity=$(mktemp "$RUNNER_TEMP/genesis-hostinger-XXXXXX")
trap 'rm -f -- "$identity"' EXIT
printf '%s\n' "$HOSTINGER_DEPLOY_KEY" > "$identity"
unset HOSTINGER_DEPLOY_KEY

ssh_options=(-p "$port" -i "$identity" -o BatchMode=yes -o IdentitiesOnly=yes
  -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$RUNNER_TEMP/genesis-deploy-known-hosts"
  -o GlobalKnownHostsFile=/dev/null -o UpdateHostKeys=no -o ConnectTimeout=20)
remote_dir=$(ssh "${ssh_options[@]}" "$host" bash -s -- "$root" "$EXPECTED_CURRENT_COMMIT" <<'REMOTE'
set -euo pipefail
root=$1
expected=$2
test "$(readlink -f "$root")" = "$root"
for path in ops public_html public_html/deploy-meta.json public_html/downloads; do
  test ! -L "$root/$path"
done
test -d "$root/public_html/downloads"
php -r '$m=json_decode(file_get_contents($argv[1]),true,512,JSON_THROW_ON_ERROR); if(($m["commit"]??null)!==$argv[2])exit(1);' \
  "$root/public_html/deploy-meta.json" "$expected"
mktemp -d "$root/ops/.android-editions-XXXXXXXX"
REMOTE
)
[[ "$remote_dir" =~ ^$root/ops/\.android-editions-[a-zA-Z0-9]{8}$ ]]
printf -v rsync_transport '%q ' ssh "${ssh_options[@]}"
rsync -rltO --delay-updates -e "$rsync_transport" dist-editions/ "$host:$remote_dir/"

ssh "${ssh_options[@]}" "$host" bash -s -- "$root" "$remote_dir" "$EXPECTED_CURRENT_COMMIT" "$GITHUB_SHA" <<'REMOTE'
set -euo pipefail
root=$1
staging=$2
expected=$3
source=$4
downloads=$root/public_html/downloads

test "$(readlink -f "$root")" = "$root"
test "$(readlink -f "$staging")" = "$staging"
for path in public_html public_html/deploy-meta.json public_html/downloads; do
  test ! -L "$root/$path"
done
php -r '$m=json_decode(file_get_contents($argv[1]),true,512,JSON_THROW_ON_ERROR); if(($m["commit"]??null)!==$argv[2])exit(1);' \
  "$root/public_html/deploy-meta.json" "$expected"

(cd "$staging/apk" && sha256sum --check "$staging/apk-sha256.txt")
test ! -L "$downloads/index.html"
if test -e "$downloads/index.html"; then
  grep -Fq '<meta name="genesis-page" content="android-downloads">' "$downloads/index.html"
fi

for edition in tasker sunna orthodox; do
  case "$edition" in
    tasker) apk=GENESIS-Tasker-Android-1.0.0.apk; code=165 ;;
    sunna) apk=GENESIS-Sunna-Android-1.0.1.apk; code=162 ;;
    orthodox) apk=GENESIS-Orthodox-Android-1.0.0.apk; code=163 ;;
  esac
  directory=$downloads/$edition
  current=$directory/android-update.json
  candidate=$staging/metadata/$edition/android-update.json
  for path in "$directory" "$current" "$downloads/$apk"; do
    test ! -L "$path"
  done
  sha=$(sha256sum "$staging/apk/$apk" | cut -d' ' -f1)
  if test -e "$downloads/$apk"; then
    test "$(sha256sum "$downloads/$apk" | cut -d' ' -f1)" = "$sha"
  fi
  php -r '
    [$script,$candidate,$current,$code,$sha,$source]=$argv;
    $read=static fn($file)=>json_decode(file_get_contents($file),true,512,JSON_THROW_ON_ERROR);
    $next=$read($candidate);
    if(($next["commit"]??null)!==$source || ($next["sha256"]??null)!==$sha || ($next["versionCode"]??null)!==(int)$code)exit(1);
    if(is_file($current)){
      $old=$read($current);
      if(!is_int($old["versionCode"]??null) || $old["versionCode"]>$next["versionCode"])exit(1);
      if($old["versionCode"]===$next["versionCode"] && ($old["sha256"]??null)!==$sha)exit(1);
      if(($old["minimumSupportedVersionCode"]??0)!==($next["minimumSupportedVersionCode"]??0))exit(1);
    }
  ' "$candidate" "$current" "$code" "$sha" "$source"
done

# First make every immutable APK available, then update the manifests and catalog.
for artifact in "$staging"/apk/*.apk; do
  name=$(basename "$artifact")
  if ! test -e "$downloads/$name"; then
    ln "$artifact" "$downloads/$name"
  fi
done
for edition in tasker sunna orthodox; do
  mkdir -p "$downloads/$edition"
  mv -fT "$staging/metadata/$edition/android-update.json" "$downloads/$edition/android-update.json"
done
mv -fT "$staging/catalog/index.html" "$downloads/index.html"

for edition in tasker sunna orthodox; do
  rmdir "$staging/metadata/$edition"
done
for artifact in "$staging"/apk/*.apk; do
  rm -- "$artifact"
done
rm -- "$staging/apk-sha256.txt"
rmdir "$staging"/apk "$staging"/metadata "$staging"/catalog "$staging"
REMOTE
