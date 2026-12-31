#!/bin/sh
set -eu

data=/data
account=node

if [ "$(id -u)" = 0 ]; then
  find "$data" -depth ! -user "$account" -exec chown -h "$account:$account" {} + \
    || echo "GitQuire could not give every file in $data to the $account user." >&2

  as_account="setpriv --reuid=$account --regid=$account --init-groups"
  secrets=/run/gitquire
  for name in $(env | sed -n 's/^\(GITQUIRE_[A-Z0-9_]*_FILE\)=.*/\1/p'); do
    path=$(printenv "$name")
    if [ -f "$path" ] && ! $as_account test -r "$path"; then
      install -d -m 0700 -o "$account" -g "$account" "$secrets"
      install -m 0400 -o "$account" -g "$account" "$path" "$secrets/$name"
      export "$name=$secrets/$name"
    fi
  done

  HOME=$(getent passwd "$account" | cut -d: -f6)
  export HOME
  exec $as_account "$0" "$@"
fi

if [ -z "$(git config --global user.name || true)" ]; then
  git config --global user.name "${GITQUIRE_GIT_NAME:-GitQuire}"
fi
if [ -z "$(git config --global user.email || true)" ]; then
  git config --global user.email "${GITQUIRE_GIT_EMAIL:-gitquire@localhost}"
fi

exec gitquire front-door "$data"
