#!/bin/sh
# On hosted Linux the test server runs inside a service. Its local host needs a separate scope.
set -eu
rule="polkit.addRule(function(action, subject) { if (action.id === 'org.freedesktop.systemd1.manage-units' && subject.user === '$(id -un)' && /\\.scope$/.test(action.lookup('unit') || '')) { return polkit.Result.YES; } });"
printf '%s\n' "$rule" | sudo tee /etc/polkit-1/rules.d/49-ompweb-fixture-scopes.rules >/dev/null
systemd-run --scope --quiet --collect --no-ask-password true
