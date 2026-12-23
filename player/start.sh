#!/bin/sh
# Starts the console. Updates from the vault land in /data/app (the system itself is read-only);
# the newest of the two copies runs. An update that stops within a minute, three starts in a row,
# is set aside and the copy on the image runs again.
BASE=/opt/ps1console
APP=$BASE
FAILS=/data/app.fails
if [ -f /data/app/index.js ] && /usr/bin/node -e '
  const v = (d) => require(d + "/package.json").version.split(".").map(Number);
  const [a, b] = [v("/data/app"), v(process.argv[1])];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) process.exit(a[i] > b[i] ? 0 : 1);
  process.exit(1);
' "$BASE" 2>/dev/null; then
  APP=/data/app
fi
if [ "$APP" = /data/app ]; then
  n=$(cat "$FAILS" 2>/dev/null || echo 0)
  if [ "$n" -ge 3 ]; then
    echo "[console] the update in /data/app stopped 3 times at start: set aside, the image's own copy runs"
    rm -rf /data/app.bad && mv /data/app /data/app.bad
    rm -f "$FAILS"
    APP=$BASE
  else
    echo $((n + 1)) > "$FAILS"
    # the console removes this mark after it has run for a minute (see index.js)
  fi
fi
# the copy that runs brings its own packages; the image's packages are the fallback
export NODE_PATH="$APP/node_modules:$BASE/node_modules"
export PS1CONSOLE_APP_DIR=/data/app
export PS1CONSOLE_FAILS="$FAILS"
exec /usr/bin/node "$APP/index.js"
