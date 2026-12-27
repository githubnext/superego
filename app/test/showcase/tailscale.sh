#!/bin/bash
# A stand-in for `tailscale` (test/look.sh web): status from $SUPEREGO_HOME/tailscale-status.json, and serve's config
# kept in $SUPEREGO_HOME/tailscale-serve.json.
status="$SUPEREGO_HOME/tailscale-status.json"
serve="$SUPEREGO_HOME/tailscale-serve.json"
[ -e "$serve" ] || echo '{}' > "$serve"
# Another tailscaled than the default (the machine's own at /run/tailscale-<name>, which the daemon finds there): not
# the stub's to answer for, so not reachable.
case "$1" in --socket=*) echo "failed to connect to local tailscaled (${1#--socket=})" >&2; exit 1 ;; esac
case "$1 $2" in
  "status --json") cat "$status" ;;
  "serve status") cat "$serve" ;;
  # The owner's phone, at 100.64.0.7 (none else is on the tailnet).
  "whois --json") [ "$3" = 100.64.0.7 ] || { echo "peer not found" >&2; exit 1; }
    echo '{"Node":{"StableID":"nPhone1","Name":"iphone.tail1234.ts.net.","Hostinfo":{"OS":"iOS","Hostname":"iphone"}},"UserProfile":{"LoginName":"me@example.com"}}' ;;
  *) for last; do :; done
     # Serve refusing, as it can (what $SUPEREGO_HOME/tailscale-serve-fails says, on stderr).
     if [ "$last" != off ] && [ -e "$SUPEREGO_HOME/tailscale-serve-fails" ]; then cat "$SUPEREGO_HOME/tailscale-serve-fails" >&2; exit 1; fi
     if [ "$last" = off ]; then echo '{}' > "$serve"
     else printf '{"Web":{"studio.tail1234.ts.net:443":{"Handlers":{"/":{"Proxy":"%s"}}}}}' "$last" > "$serve"; fi ;;
esac
