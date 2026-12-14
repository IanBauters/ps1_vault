#!/bin/sh
# Starts the console. Updates from the vault land in /data/app (the system itself is read-only);
# the newest of the two copies runs.
BASE=/opt/ps1console
APP=$BASE
if [ -f /data/app/index.js ] && /usr/bin/node -e '
  const v = (d) => require(d + "/package.json").version.split(".").map(Number);
  const [a, b] = [v("/data/app"), v(process.argv[1])];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) process.exit(a[i] > b[i] ? 0 : 1);
  process.exit(1);
' "$BASE" 2>/dev/null; then
  APP=/data/app
fi
export NODE_PATH=$BASE/node_modules
export PS1CONSOLE_APP_DIR=/data/app
exec /usr/bin/node "$APP/index.js"
