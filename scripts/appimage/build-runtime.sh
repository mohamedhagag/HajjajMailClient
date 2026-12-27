#!/usr/bin/env bash
set -euo pipefail

destination=$1
script_dir=$(cd "$(dirname "$0")" && pwd)
revision=fedfad51acc2860b2916a1eef32ba4a500ff31ef
image=localhost/hajjaj-type2-runtime-builder
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

if [[ "${GITHUB_ACTIONS:-}" != true ]] && command -v podman >/dev/null; then
  container=podman
  user_options=(--userns=keep-id)
else
  container=docker
  user_options=(--user "$(id -u):$(id -g)")
fi

curl -fsSL "https://codeload.github.com/AppImage/type2-runtime/tar.gz/$revision" |
  tar -xz --strip-components=1 -C "$work"
patch --directory="$work" -p1 < "$script_dir/auto-extract.patch"
printf '%s\n' "$revision" > "$work/src/runtime/version"
# Only build the static FUSE library. No device or helper installation is needed.
sed -i 's@meson setup --prefix=/usr \.\.@meson setup --prefix=/usr -Dutils=false -Dexamples=false -Dtests=false ../@' "$work/scripts/common/install-dependencies.sh"
"$container" build -t "$image" -f "$work/scripts/docker/Dockerfile" "$work"
"$container" run --rm "${user_options[@]}" --volume "$work:/work:Z" --workdir /work "$image" bash scripts/build-runtime.sh
case "$(uname -m)" in
  x86_64) runtime=runtime-x86_64 ;;
  aarch64) runtime=runtime-aarch64 ;;
  *) printf >&2 'Unsupported AppImage build architecture.\n'; exit 1 ;;
esac
install -m 755 "$work/out/$runtime" "$destination"
