#!/bin/sh
# Starts Encore Server as the user in PUID and PGID (1000 by default), after making the data folder theirs.
#
# A data folder mounted from the host usually belongs to whoever made it: root when Docker makes it, or Unraid's
# nobody:users (99:100) under appdata. The server couldn't write its library there and stopped on first run. Starting
# as root just long enough to hand the data folder over fixes that, the way most NAS images do it. The music folder
# is never changed, since it's the person's own files.
set -eu

data_dir="${ENCORE_DATA_DIR:-/data}"

# Started with `--user` or `user:` instead: nothing can be changed, so it runs as that user as it is.
if [ "$(id -u)" != "0" ]; then
  exec node /app/index.mjs "$@"
fi

puid="${PUID:-1000}"
pgid="${PGID:-1000}"
for id in "$puid" "$pgid"; do
  case "$id" in
    '' | *[!0-9]*)
      echo "PUID and PGID must be numbers, like 99 and 100 on Unraid, not \"$puid\" and \"$pgid\"." >&2
      exit 1
      ;;
  esac
done

mkdir -p "$data_dir"
# Only what isn't theirs already, so a big covers folder isn't gone over on every start. -h changes a link itself,
# never what it points to, so a link in the data folder can't hand some other file to the user.
# Some folders can't be handed over, like an NFS share that treats root as nobody. Encore still tries to start
# there, and says so itself if it can't write.
find "$data_dir" \( ! -user "$puid" -o ! -group "$pgid" \) -exec chown -h "$puid:$pgid" {} + \
  || echo "Couldn't make everything in $data_dir belong to $puid:$pgid, so starting anyway." >&2

# Root's home folder isn't the user's to write in, so anything that keeps files in a home folder uses /tmp.
export HOME=/tmp
exec setpriv --reuid="$puid" --regid="$pgid" --clear-groups node /app/index.mjs "$@"
