#!/usr/bin/env bash
# Good-bot challenge-exemption rig for the bot-challenge eval VM.
#
# Proves two MatchKnownBot exemption legs end to end, each with a same-client
# browser-UA control that MUST stay challenged (UA-gated discrimination):
#   (a) exact client IP + bot UA        -> exempt (legit-bots file, "ips" field)
#   (b) forward-confirmed reverse DNS   -> exempt (legit-bots file, "rdns" field)
#   + funnel counters cs_appsec_challenge_exempt_total{reason=...}
#
# Leg (b) uses a throwaway `rig-bot` container attached to the deployment's own
# docker network: docker's embedded resolver serves its name as a PTR/A pair
# (forward-confirmed by construction), and probes from that container reach
# nginx with its IP preserved — no host DNS fixtures, no source spoofing.
#
# Run ON the eval VM as the deploy user (needs sudo docker). Modes:
#   rig.sh setup | assert | teardown | all
# Prereqs (set by the Phase 2 rehearsal): /opt/npmplus deployment with crowdsec +
# npmplus containers healthy, appsec bot-challenge acquisition at
# /opt/crowdsec/conf/acquis.d/npmplus.yaml containing the anchor line
# "  - npmplus/phase2-custom", and the challenge page verified live for
# RIG_HOST. Host-origin probes appear to the bouncer as RIG_CLIENT_IP.
set -euo pipefail

HOST_NAME="${RIG_HOST:-browser.phase2.test}"
PROBE_VIP="${RIG_VIP:-127.0.0.1}"        # published-port address probes hit
CLIENT_IP="${RIG_CLIENT_IP:-172.18.0.1}" # client IP the bouncer reports for host-origin probes
BOT_UA_EXACT=lan-rig
BOT_UA_RDNS=rdns-rig
RIG_CONTAINER=rig-bot
CONF_DIR=/opt/crowdsec/conf
DATA_DIR=/opt/crowdsec/data # = /var/lib/crowdsec/data in the crowdsec container
ACQUIS="$CONF_DIR/acquis.d/npmplus.yaml"

log() { printf '[rig] %s\n' "$*"; }
fail() { printf '[rig] FAIL: %s\n' "$*" >&2; exit 1; }

gate() { # gate <container>
	local n=0 s
	for _ in $(seq 1 15); do
		sleep 12
		s=$(sudo docker inspect --format '{{.State.Health.Status}}' "$1") 2>/dev/null || s=none
		[ "$s" = healthy ] && n=$((n + 1)) || n=0
		[ "$n" -ge 2 ] && { log "$1 healthy x2"; return 0; }
	done
	fail "$1 never reached healthy twice"
}

probe() { # probe <user-agent> [container] -> "code size mark"
	local ua="$1" ctr="${2:-}"
	if [ -n "$ctr" ]; then
		sudo docker exec "$ctr" sh -c \
			"apk add --no-cache curl >/dev/null 2>&1; b=\$(mktemp); curl -s -H 'Host: $HOST_NAME' -m 10 -A '$ua' -o \$b -w '%{http_code} %{size_download} ' http://npmplus/; grep -ci 'CrowdSec Challenge' \$b || true; rm -f \$b"
		return
	fi
	local body out
	body=$(mktemp)
	out=$(curl -s --resolve "$HOST_NAME:80:$PROBE_VIP" -m 10 -A "$ua" -o "$body" -w '%{http_code} %{size_download} ' "http://$HOST_NAME/") || out="000 0 "
	printf '%s%s\n' "$out" "$(grep -ci 'CrowdSec Challenge' "$body" || true)"
	rm -f "$body"
}

rig_ip() { sudo docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$RIG_CONTAINER"; }

setup() {
	log "backups"
	if [ -e "$ACQUIS" ] && [ ! -e "$ACQUIS.rigbak" ]; then
		sudo cp "$ACQUIS" "$ACQUIS.rigbak"
	fi

	log "legit-bots data files (persistent volume; ips are BARE addresses, not CIDR)"
	sudo mkdir -p "$DATA_DIR/legit_bots"
	printf '{"name":"lan-rig","user_agent":"%s","ips":["%s"]}\n' "$BOT_UA_EXACT" "$CLIENT_IP" |
		sudo tee "$DATA_DIR/legit_bots/lan-rig.json" >/dev/null

	log "bot appsec configs (a data: declaration is MANDATORY or files are silently never loaded)"
	sudo tee "$CONF_DIR/appsec-configs/npmplus-good-bot-rig.yaml" >/dev/null <<'EOF'
name: npmplus/good-bot-rig
inband:
  pre_eval:
    - filter: MatchKnownBot(req.RemoteAddr, req.UserAgent(), req.URL.Path, "legit_bots/lan-rig.json")
      apply:
        - ExemptFromChallenge("lan-rig")
data:
  - source_url: https://hub-data.crowdsec.net/whitelists/benign_bots/legit_bots/lan-rig.json
    dest_file: legit_bots/lan-rig.json
    type: bots
EOF

	log "rig-bot container on the deployment network (its docker DNS name = FCrDNS rig)"
	local net
	net=$(sudo docker network ls --format '{{.Name}}' | grep -i 'npmplus' | head -1)
	[ -n "$net" ] || fail "no npmplus docker network found"
	sudo docker rm -f "$RIG_CONTAINER" 2>/dev/null || true
	sudo docker run -d --name "$RIG_CONTAINER" --network "$net" alpine:3.20 sh -c 'sleep 3600' >/dev/null
	local rip
	rip=$(rig_ip)
	[ -n "$rip" ] || fail "rig-bot got no IP"
	log "rig-bot IP: $rip"
	printf '{"name":"rdns-rig","user_agent":"%s","rdns":["(^|\\\\.)%s(\\\\.|$)"]}\n' "$BOT_UA_RDNS" "$RIG_CONTAINER" |
		sudo tee "$DATA_DIR/legit_bots/rdns-rig.json" >/dev/null
	sudo tee "$CONF_DIR/appsec-configs/npmplus-rdns-rig.yaml" >/dev/null <<'EOF'
name: npmplus/rdns-rig
inband:
  pre_eval:
    - filter: MatchKnownBot(req.RemoteAddr, req.UserAgent(), req.URL.Path, "legit_bots/rdns-rig.json")
      apply:
        - ExemptFromChallenge("rdns-rig")
data:
  - source_url: https://hub-data.crowdsec.net/whitelists/benign_bots/legit_bots/rdns-rig.json
    dest_file: legit_bots/rdns-rig.json
    type: bots
EOF

	log "acquisition lines (idempotent)"
	grep -q 'npmplus/good-bot-rig' "$ACQUIS" ||
		sudo sed -i 's|^  - npmplus/phase2-custom|  - npmplus/phase2-custom\n  - npmplus/good-bot-rig|' "$ACQUIS"
	grep -q 'npmplus/rdns-rig' "$ACQUIS" ||
		sudo sed -i 's|^  - npmplus/good-bot-rig|  - npmplus/good-bot-rig\n  - npmplus/rdns-rig|' "$ACQUIS"

	log "restart crowdsec to load configs + data"
	sudo docker restart crowdsec >/dev/null
	gate crowdsec
}

assert() {
	local rip code size mark out
	rip=$(rig_ip)

	log "assert 1: exact-IP bot matches"
	out=$(sudo docker exec crowdsec cscli bot match --ip "$CLIENT_IP" --user-agent "$BOT_UA_EXACT/1.0")
	grep -q "matches bot 'lan-rig' (ip: $CLIENT_IP)" <<<"$out" ||
		fail "exact-IP match missing: $out"

	log "assert 2: same IP + browser UA does NOT match (UA-gated)"
	out=$(sudo docker exec crowdsec cscli bot match --ip "$CLIENT_IP" --user-agent 'Mozilla/5.0')
	grep -q 'no match' <<<"$out" || fail "UA-miss control unexpectedly matched: $out"

	log "assert 3: rdns bot matches via forward-confirmed PTR"
	out=$(sudo docker exec crowdsec cscli bot match --ip "$rip" --user-agent "$BOT_UA_RDNS/2.0")
	grep -q "matches bot 'rdns-rig' (rdns: " <<<"$out" || fail "rdns match missing: $out"

	log "assert 4: live host control (browser UA) IS challenged"
	read -r code size mark <<<"$(probe 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0')"
	[ "$mark" -ge 1 ] || fail "host control not challenged (code=$code size=$size)"

	log "assert 5: live exact-IP bot probe is EXEMPT"
	read -r code size mark <<<"$(probe "$BOT_UA_EXACT/1.0 (+https://rig.example)")"
	[ "$mark" -eq 0 ] || fail "exact-IP bot still challenged (code=$code size=$size)"

	log "assert 6: live rig-container control (browser UA) IS challenged"
	read -r code size mark <<<"$(probe 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0' "$RIG_CONTAINER")"
	[ "$mark" -ge 1 ] || fail "rig control not challenged (code=$code size=$size)"

	log "assert 7: live rdns bot probe (from rig container) is EXEMPT"
	read -r code size mark <<<"$(probe "$BOT_UA_RDNS/2.0 (compatible)" "$RIG_CONTAINER")"
	[ "$mark" -eq 0 ] || fail "rdns bot still challenged (code=$code size=$size)"

	log "assert 8: funnel carries both exempt reasons"
	local m
	m=$(curl -s http://127.0.0.1:6060/metrics)
	grep -q 'cs_appsec_challenge_exempt_total{.*reason="lan-rig"' <<<"$m" || fail "lan-rig exempt counter missing"
	grep -q 'cs_appsec_challenge_exempt_total{.*reason="rdns-rig"' <<<"$m" || fail "rdns-rig exempt counter missing"

	log "ALL ASSERTIONS PASS"
}

teardown() {
	log "remove rig configs, data files, rig container, acquisition lines"
	sudo rm -f "$CONF_DIR/appsec-configs/npmplus-good-bot-rig.yaml" \
		"$CONF_DIR/appsec-configs/npmplus-rdns-rig.yaml" \
		"$DATA_DIR/legit_bots/lan-rig.json" "$DATA_DIR/legit_bots/rdns-rig.json"
	sudo docker rm -f "$RIG_CONTAINER" 2>/dev/null || true
	if [ -f "$ACQUIS.rigbak" ]; then
		sudo cp "$ACQUIS.rigbak" "$ACQUIS"
	else
		sudo sed -i '/^  - npmplus\/good-bot-rig$/d; /^  - npmplus\/rdns-rig$/d' "$ACQUIS"
	fi

	sudo docker restart crowdsec >/dev/null
	gate crowdsec

	log "canary: challenge is back for a browser UA"
	local code size mark
	read -r code size mark <<<"$(probe 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0')"
	[ "$mark" -ge 1 ] || fail "challenge canary down after teardown (code=$code size=$size)"
	log "TEARDOWN CLEAN"
}

case "${1:-all}" in
	setup) setup ;;
	assert) assert ;;
	teardown) teardown ;;
	all)
		setup
		assert
		teardown
		;;
	*) fail "usage: $0 [setup|assert|teardown|all]" ;;
esac
