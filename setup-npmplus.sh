#!/bin/bash
# Interactive NPMplus deployment and maintenance script (Debian 12/13 and Ubuntu 22.04+)
# Generates a compose.yaml with only the extras you pick (crowdsec, appsec, firewall
# bouncer, anubis, caddy), wires them together, optionally configures UFW, and starts
# everything. Run as root on the Linux docker host.
#
# deliberately only covers the common path; anything fancier -> edit the
# generated compose.yaml yourself afterwards, every option is commented in there.

set -euo pipefail

# bump this on every meaningful change - the script compares it against the
# copy on github at startup and tells the operator when theirs is stale
SCRIPT_VERSION="1.80"

DATA_DIR="/opt/npmplus"
CROWDSEC_DIR="/opt/crowdsec"
COMPOSE_FILE="$DATA_DIR/compose.yaml"
ADMIN_SECRET_FILE="/run/npmplus-initial-admin-password"
SELF_URL="https://raw.githubusercontent.com/mangyan1/NPMplus/develop/setup-npmplus.sh"
NPMPLUS_IMAGE_CHANNEL="ghcr.io/mangyan1/npmplus:develop"
CADDY_IMAGE_CHANNEL="ghcr.io/mangyan1/npmplus:caddy"
CROWDSEC_IMAGE_CHANNEL="ghcr.io/mangyan1/npmplus:crowdsec"
ANUBIS_IMAGE_CHANNEL="ghcr.io/mangyan1/npmplus:anubis"
DOCKER_INSTALL_URL="https://get.docker.com"
DOCKER_INSTALL_SHA256="c9e2607b313b7a208027fa225b9d0454e72c9ff4cd0e2c5f7a9edd8eb6a890e4"
PACKAGECLOUD_INSTALL_URL="https://packagecloud.io/install/repositories/crowdsec/crowdsec/script.deb.sh"
# Reviewed 2026-10-26: CrowdSec repository setup, bounded apt-lock retries and OS validation.
PACKAGECLOUD_INSTALL_SHA256="47a7376bf6dedfa6573d7724a3c8951dccb5d2d51bcf10ab534f658d3d048ff2"

say() { printf '\n\033[1;32m== %s\033[0m\n' "$*"; }
ask() { # ask "question" "default" -> answer on stdout, default on empty enter
	local q="$1" def="$2" answer
	read -r -p "$(printf '\033[1m%s\033[0m [%s]: ' "$q" "$def")" answer || true
	echo "${answer:-$def}"
}
askpw() { # askpw "question" "default" -> answer, no default echoed for passwords
	local q="$1" def="$2" answer
	read -rs -p "$(printf '\033[1m%s\033[0m%s: ' "$q" "${def:+ [$def]}")" answer || true
	echo >&2
	echo "${answer:-$def}"
}
confirm() { # confirm "question" "y|n" -> 0 if yes
	local answer
	answer=$(ask "$1" "$2")
	[[ "$answer" == "y" || "$answer" == "Y" || "$answer" == "yes" ]]
}

package_is_installed() { # package_is_installed PACKAGE
	# `dpkg -s` also succeeds for packages that were removed but left their
	# configuration files behind. Only this exact state means a daemon/package
	# is still installed and capable of conflicting with the container stack.
	[[ "$(dpkg-query -W -f='${Status}' "$1" 2>/dev/null || true)" == "install ok installed" ]]
}

default_ipv4_interface() {
	ip -o -4 route show to default 2>/dev/null |
		awk '{ for (i = 1; i <= NF; i++) if ($i == "dev") { print $(i + 1); exit } }'
}

detect_private_lan_ipv4() {
	local interface
	interface=$(default_ipv4_interface)
	[[ -n "$interface" ]] || return 1
	ip -o -4 addr show dev "$interface" scope global 2>/dev/null |
		awk '{ split($4, address, "/"); ip = address[1]
			if (ip ~ /^10\./ || ip ~ /^192\.168\./ || ip ~ /^172\.(1[6-9]|2[0-9]|3[01])\./) { print ip; exit } }'
}

detect_private_lan_cidr() {
	local interface
	interface=$(default_ipv4_interface)
	[[ -n "$interface" ]] || return 1
	ip -o -4 route show dev "$interface" scope link 2>/dev/null |
		awk '{ network = $1
			if (network ~ /^10\./ || network ~ /^192\.168\./ || network ~ /^172\.(1[6-9]|2[0-9]|3[01])\./) { print network; exit } }'
}

valid_ipv4() {
	local address="$1" octet
	local -a octets
	[[ "$address" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
	IFS=. read -r -a octets <<<"$address"
	for octet in "${octets[@]}"; do
		[[ "$octet" =~ ^[0-9]+$ ]] && ((10#$octet <= 255)) || return 1
	done
}

private_ipv4() {
	local address="$1" first second _rest
	valid_ipv4 "$address" || return 1
	IFS=. read -r first second _rest <<<"$address"
	((10#$first == 10 || (10#$first == 172 && 10#$second >= 16 && 10#$second <= 31) || (10#$first == 192 && 10#$second == 168)))
}

valid_private_ipv4_cidr() {
	local value="$1" address prefix
	[[ "$value" == */* ]] || return 1
	address=${value%/*}
	prefix=${value##*/}
	private_ipv4 "$address" && [[ "$prefix" =~ ^[0-9]+$ ]] && ((10#$prefix >= 8 && 10#$prefix <= 32))
}

[[ $EUID -eq 0 ]] || { echo "run as root (sudo)" >&2; exit 1; }

# Generated host helpers may be refreshed by an update while an older copy is
# still executing. Replacing the directory entry atomically keeps that running
# process on its original inode instead of truncating its script underneath it.
write_root_file() { # write_root_file target mode < content
	local target="$1" mode="$2" tmp
	tmp=$(mktemp "${target}.tmp.XXXXXX")
	if ! cat >"$tmp"; then
		rm -f -- "$tmp"
		return 1
	fi
	chown root:root "$tmp"
	chmod "$mode" "$tmp"
	mv -f -- "$tmp" "$target"
}

remove_crs_control() {
	systemctl disable --now npmplus-crs-control.socket npmplus-crs-control.service >/dev/null 2>&1 || true
	rm -f /etc/systemd/system/npmplus-crs-control.socket /etc/systemd/system/npmplus-crs-control.service
	rm -f /usr/local/lib/npmplus-crs-control.py /usr/local/lib/npmplus-crs-enable
	# state.json, the pre-change snapshot, and the 0700 directory are all ours
	rm -rf /var/lib/npmplus/crs-control
	rmdir /run/npmplus-crs-control >/dev/null 2>&1 || true
	systemctl daemon-reload >/dev/null 2>&1 || true
}

remove_admin_lan_proxy() {
	command -v systemctl >/dev/null || return 0
	systemctl disable --now npmplus-admin-lan.socket npmplus-admin-lan.service >/dev/null 2>&1 || true
	rm -f /etc/systemd/system/npmplus-admin-lan.socket /etc/systemd/system/npmplus-admin-lan.service
	systemctl daemon-reload >/dev/null 2>&1 || true
}

configure_admin_lan_proxy() { # configure_admin_lan_proxy PRIVATE_IP
	local listen_ip="$1" proxy_binary candidate
	proxy_binary=$(command -v systemd-socket-proxyd || true)
	if [[ -z "$proxy_binary" ]]; then
		for candidate in /usr/lib/systemd/systemd-socket-proxyd /lib/systemd/systemd-socket-proxyd; do
			if [[ -x "$candidate" ]]; then
				proxy_binary="$candidate"
				break
			fi
		done
	fi
	[[ -n "$proxy_binary" ]] || {
		echo "systemd-socket-proxyd is unavailable; refusing to expose the admin UI" >&2
		return 1
	}
	remove_admin_lan_proxy
	write_root_file /etc/systemd/system/npmplus-admin-lan.socket 0644 <<EOF
[Unit]
Description=NPMplus private-LAN admin listener
Wants=network-online.target
After=network-online.target

[Socket]
ListenStream=$listen_ip:81
NoDelay=true
FreeBind=true

[Install]
WantedBy=sockets.target
EOF
	write_root_file /etc/systemd/system/npmplus-admin-lan.service 0644 <<EOF
[Unit]
Description=NPMplus private-LAN admin relay
Requires=docker.service npmplus-admin-lan.socket
After=docker.service npmplus-admin-lan.socket

[Service]
Type=notify
ExecStart=$proxy_binary 127.0.0.1:81
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
NoNewPrivileges=true
EOF
	systemctl daemon-reload
	systemctl enable --now npmplus-admin-lan.socket >/dev/null
}

repair_admin_lan_proxy() {
	local socket_file=/etc/systemd/system/npmplus-admin-lan.socket listen_ip
	[[ -s "$socket_file" ]] || return 0
	listen_ip=$(sed -n 's/^ListenStream=\([0-9][0-9.]*\):81$/\1/p' "$socket_file" | head -1)
	if ! private_ipv4 "$listen_ip"; then
		echo "existing private-LAN admin listener has an invalid address; leaving it unchanged" >&2
		return 1
	fi
	configure_admin_lan_proxy "$listen_ip"
}

install_firewall_bouncer_boot_gate() {
	command -v systemctl >/dev/null || return 0
	write_root_file /usr/local/sbin/npmplus-wait-for-crowdsec-lapi 0755 <<'EOF'
#!/bin/sh
# The host firewall bouncer depends on the containerized CrowdSec LAPI. Docker
# being active does not mean that the LAPI is ready yet, so use a bounded gate.
if [ -s /opt/npmplus/compose.yaml ] && \
	docker compose -f /opt/npmplus/compose.yaml config --services 2>/dev/null | grep -qx crowdsec; then
	timeout --kill-after=5s 30s docker compose -f /opt/npmplus/compose.yaml up -d crowdsec
fi
read -r started _ </proc/uptime
deadline=$((${started%%.*} + 180))
while :; do
	code=$(curl -sS --connect-timeout 1 --max-time 2 -o /dev/null -w '%{http_code}' \
		http://127.0.0.1:8080/v1/decisions?limit=1 2>/dev/null || true)
	case "$code" in
		200|401|403) exit 0 ;;
	esac
	read -r now _ </proc/uptime
	[ "${now%%.*}" -lt "$deadline" ] || break
	sleep 1
done
echo "npmplus: CrowdSec LAPI did not become ready within 180 seconds" >&2
exit 1
EOF
	mkdir -p /etc/systemd/system/crowdsec-firewall-bouncer.service.d
	write_root_file /etc/systemd/system/crowdsec-firewall-bouncer.service.d/10-npmplus-container-lapi.conf 0644 <<'EOF'
[Unit]
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target
PartOf=docker.service
Before=npmplus-public.service

[Service]
ExecStartPre=/usr/local/sbin/npmplus-wait-for-crowdsec-lapi
TimeoutStartSec=240
TimeoutStopSec=30
Restart=on-failure
RestartSec=5s
EOF
	systemctl daemon-reload
}

firewall_bouncer_covers_public_paths() {
	local rules
	rules=$(iptables-save 2>/dev/null || true)
	grep -Eq '^-A INPUT .*--match-set crowdsec-blacklists src.* -j (DROP|REJECT)$' <<<"$rules" &&
		grep -Eq '^-A FORWARD .*--match-set crowdsec-blacklists src.* -j (DROP|REJECT)$' <<<"$rules"
}

normalize_firewall_bouncer_config() {
	local config=/etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml tmp disable_ipv6=true
	[[ -s "$config" ]] || return 1
	# Ubuntu's package writes a .yaml.local overlay that forces nftables even
	# after the installer replaces the main file. This config is installer-owned
	# whenever the marker exists, so remove the stale package overlay explicitly.
	rm -f -- "${config}.local"
	if command -v ip >/dev/null && grep -q 'inet6 ' <<< "$(ip -6 address show scope global)"; then
		disable_ipv6=false
	fi
	tmp=$(mktemp "${config}.tmp.XXXXXX")
	if ! awk -v disable_ipv6="$disable_ipv6" '
		/^mode:/ { print "mode: iptables"; mode=1; next }
		/^disable_ipv6:/ { print "disable_ipv6: " disable_ipv6; disable_ipv6_seen=1; next }
		/^iptables_chains:/ {
			in_chains_seen=1
			print "iptables_chains:"
			print "  - INPUT"
			print "  - FORWARD"
			in_chains=1
			next
		}
		in_chains && /^  - / { next }
		in_chains { in_chains=0 }
		/^pid_dir:/ { pid_dir=1 }
		/^daemonize:/ { daemonize=1 }
		/^log_mode:/ { log_mode=1 }
		/^log_dir:/ { log_dir=1 }
		/^log_level:/ { log_level=1 }
		/^log_compression:/ { log_compression=1 }
		/^log_max_size:/ { log_max_size=1 }
		/^log_max_backups:/ { log_max_backups=1 }
		/^log_max_age:/ { log_max_age=1 }
		{ print }
		END {
			if (!mode) print "mode: iptables"
			if (!disable_ipv6_seen) print "disable_ipv6: " disable_ipv6
			if (!in_chains_seen) {
				print "iptables_chains:"
				print "  - INPUT"
				print "  - FORWARD"
			}
			if (!pid_dir) print "pid_dir: /var/run/"
			if (!daemonize) print "daemonize: true"
			if (!log_mode) print "log_mode: file"
			if (!log_dir) print "log_dir: /var/log/"
			if (!log_level) print "log_level: info"
			if (!log_compression) print "log_compression: true"
			if (!log_max_size) print "log_max_size: 100"
			if (!log_max_backups) print "log_max_backups: 3"
			if (!log_max_age) print "log_max_age: 30"
		}
	' "$config" >"$tmp"; then
		rm -f -- "$tmp"
		return 1
	fi
	chown root:root "$tmp"
	chmod 0600 "$tmp"
	mv -f -- "$tmp" "$config"
}

repair_installer_firewall_bouncer() {
	[[ -f /var/lib/npmplus/installed-firewall-bouncer ]] || return 0
	command -v crowdsec-firewall-bouncer >/dev/null || return 0
	# the sources entry may point at an unpublished suite (trixie), which
	# breaks apt update for every later host operation - repair it first
	local suite
	suite=$(crowdsec_repo_suite) || true
	[[ -z "$suite" ]] || repair_crowdsec_sources_suite "$suite"
	DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ipset iptables
	normalize_firewall_bouncer_config
	install_firewall_bouncer_boot_gate
	if ! crowdsec-firewall-bouncer -c /etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml -t; then
		echo "the installer-managed CrowdSec firewall bouncer config is invalid" >&2
		return 1
	fi
	systemctl enable crowdsec-firewall-bouncer >/dev/null
	# Do not spend three minutes waiting during preflight when CrowdSec itself is
	# down. The post-deployment call will start the bouncer once its LAPI answers.
	if curl -sS --connect-timeout 1 --max-time 2 -o /dev/null \
		http://127.0.0.1:8080/v1/decisions?limit=1 2>/dev/null; then
		systemctl restart crowdsec-firewall-bouncer
		# rule insertion is asynchronous: the bouncer must reach LAPI and
		# create its ipset before the iptables rules appear, and systemctl
		# returns before any of that. poll briefly instead of judging the
		# rule set in the same instant the restart returns.
		local waited=0
		until firewall_bouncer_covers_public_paths || ((waited >= 10)); do
			sleep 1
			waited=$((waited + 1))
		done
		firewall_bouncer_covers_public_paths || {
			echo "CrowdSec firewall bouncer is not protecting both INPUT and FORWARD" >&2
			return 1
		}
	fi
}

adopt_legacy_installer_firewall_bouncer() {
	local config=/etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml
	[[ ! -f /var/lib/npmplus/installed-firewall-bouncer ]] || return 0
	package_is_installed crowdsec-firewall-bouncer || package_is_installed crowdsec-firewall-bouncer-iptables || return 0
	command -v crowdsec-firewall-bouncer >/dev/null || return 0
	[[ -s "$COMPOSE_FILE" && -s "$config" ]] || return 0
	grep -q 'container_name: crowdsec' "$COMPOSE_FILE" || return 0
	grep -Fq '# generated by setup-npmplus.sh' "$config" || return 0
	grep -Eq '^api_url:[[:space:]]*http://127\.0\.0\.1:8080/?[[:space:]]*$' "$config" || return 0
	say "adopting legacy installer-managed firewall bouncer"
	mkdir -p /var/lib/npmplus
	touch /var/lib/npmplus/installed-firewall-bouncer
}

activate_installer_firewall_bouncer() {
	[[ -f /var/lib/npmplus/installed-firewall-bouncer ]] || return 0
	say "activating CrowdSec firewall enforcement"
	repair_installer_firewall_bouncer
	systemctl restart crowdsec-firewall-bouncer
	systemctl is-active --quiet crowdsec-firewall-bouncer || {
		systemctl status crowdsec-firewall-bouncer --no-pager -l >&2 || true
		return 1
	}
	firewall_bouncer_covers_public_paths || {
		echo "CrowdSec firewall bouncer started without INPUT + FORWARD enforcement" >&2
		return 1
	}
}

set_public_restart_policy() { # set_public_restart_policy POLICY
	local policy="$1" tmp
	[[ -s "$COMPOSE_FILE" ]] || return 1
	tmp=$(mktemp "${COMPOSE_FILE}.tmp.XXXXXX")
	awk -v policy="$policy" '
		/^  [A-Za-z0-9_-]+:$/ {
			service=$1
			sub(/:$/, "", service)
			managed=(service == "npmplus" || service == "anubis" || service == "npmplus-caddy")
		}
		managed && /^    restart:/ { print "    restart: " policy; next }
		{ print }
	' "$COMPOSE_FILE" >"$tmp"
	chown root:root "$tmp"
	chmod 0600 "$tmp"
	mv -f -- "$tmp" "$COMPOSE_FILE"
}

remove_strict_boot_protection() {
	command -v systemctl >/dev/null || return 0
	systemctl disable --now npmplus-public.service >/dev/null 2>&1 || true
	systemctl disable --now npmplus-boot-guard.service >/dev/null 2>&1 || true
	[[ ! -x /usr/local/sbin/npmplus-boot-guard ]] || \
		/usr/local/sbin/npmplus-boot-guard remove >/dev/null 2>&1 || true
	rm -f /etc/systemd/system/npmplus-public.service /usr/local/sbin/npmplus-start-protected \
		/etc/systemd/system/npmplus-boot-guard.service /usr/local/sbin/npmplus-boot-guard \
		/var/lib/npmplus/strict-boot-protection
	systemctl daemon-reload >/dev/null 2>&1 || true
}

configure_boot_guard() {
	write_root_file /usr/local/sbin/npmplus-boot-guard 0755 <<'EOF'
#!/bin/bash
# A pre-Docker raw-table guard. Local/private maintenance stays reachable, but
# public web traffic cannot reach an early container until protected startup
# verifies CrowdSec and application health, then removes these owned rules.
set -euo pipefail

remove_jump() { # remove_jump BINARY PROTOCOL PORTS
	local binary="$1" protocol="$2" ports="$3"
	while "$binary" -t raw -C PREROUTING -p "$protocol" -m multiport --dports "$ports" -j NPMPLUS-BOOT >/dev/null 2>&1; do
		"$binary" -t raw -D PREROUTING -p "$protocol" -m multiport --dports "$ports" -j NPMPLUS-BOOT
	done
}

apply_family() { # apply_family BINARY PRIVATE_CIDRS...
	local binary="$1"; shift
	local cidr
	"$binary" -t raw -N NPMPLUS-BOOT >/dev/null 2>&1 || true
	"$binary" -t raw -F NPMPLUS-BOOT
	for cidr in "$@"; do
		"$binary" -t raw -A NPMPLUS-BOOT -s "$cidr" -j RETURN
	done
	"$binary" -t raw -A NPMPLUS-BOOT -j DROP
	remove_jump "$binary" tcp 80,443
	remove_jump "$binary" udp 443
	"$binary" -t raw -I PREROUTING 1 -p udp -m multiport --dports 443 -j NPMPLUS-BOOT
	"$binary" -t raw -I PREROUTING 1 -p tcp -m multiport --dports 80,443 -j NPMPLUS-BOOT
}

remove_rules() {
	local binary
	for binary in iptables ip6tables; do
		command -v "$binary" >/dev/null || continue
		remove_jump "$binary" tcp 80,443
		remove_jump "$binary" udp 443
		"$binary" -t raw -F NPMPLUS-BOOT >/dev/null 2>&1 || true
		"$binary" -t raw -X NPMPLUS-BOOT >/dev/null 2>&1 || true
	done
}

ipv6_enabled() {
	[[ ! -r /proc/sys/net/ipv6/conf/all/disable_ipv6 ]] ||
		[[ "$(< /proc/sys/net/ipv6/conf/all/disable_ipv6)" == 0 ]]
}

case "${1:-apply}" in
	apply)
		apply_family iptables 127.0.0.0/8 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16
		if ipv6_enabled; then
			apply_family ip6tables ::1/128 fc00::/7 fe80::/10
		fi
		;;
	remove) remove_rules ;;
	status)
		iptables -t raw -C PREROUTING -p tcp -m multiport --dports 80,443 -j NPMPLUS-BOOT
		if ipv6_enabled; then
			ip6tables -t raw -C PREROUTING -p tcp -m multiport --dports 80,443 -j NPMPLUS-BOOT
		fi
		;;
	*) echo "usage: $0 {apply|remove|status}" >&2; exit 2 ;;
esac
EOF
	write_root_file /etc/systemd/system/npmplus-boot-guard.service 0644 <<'EOF'
[Unit]
Description=Keep NPMplus public ports blocked until protected startup succeeds
Before=docker.service
PartOf=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/npmplus-boot-guard apply
ExecStop=/usr/local/sbin/npmplus-boot-guard apply

[Install]
RequiredBy=docker.service
EOF
	systemctl daemon-reload
	systemctl enable npmplus-boot-guard.service >/dev/null
}

configure_strict_boot_protection() {
	[[ -f /var/lib/npmplus/installed-firewall-bouncer ]] || {
		echo "strict boot protection requires the installer-managed firewall bouncer" >&2
		return 1
	}
	set_public_restart_policy "on-failure"
	mkdir -p /var/lib/npmplus
	touch /var/lib/npmplus/strict-boot-protection
	configure_boot_guard
	write_root_file /usr/local/sbin/npmplus-start-protected 0755 <<'EOF'
#!/bin/bash
# Starts public listeners only after the containerized LAPI and host packet
# bouncer are ready. Public services use on-failure, so Docker cannot race this
# gate when the daemon starts after a reboot.
set -euo pipefail
COMPOSE=/opt/npmplus/compose.yaml

/usr/local/sbin/npmplus-boot-guard apply
timeout --kill-after=5s 30s docker compose -f "$COMPOSE" up -d crowdsec
/usr/local/sbin/npmplus-wait-for-crowdsec-lapi
# The bouncer unit can still be activating when this script runs, and the host
# bouncer installs its crowdsec-blacklists rules asynchronously after that, so
# wait for both readiness signals instead of probing them once: under set -e a
# single early probe aborts protected startup ("control process exited").
for _ in $(seq 1 120); do
	systemctl is-active --quiet crowdsec-firewall-bouncer.service && break
	sleep 1
done
if ! systemctl is-active --quiet crowdsec-firewall-bouncer.service; then
	echo "npmplus: crowdsec-firewall-bouncer.service not active within 120s; boot guard remains active" >&2
	exit 1
fi

wait_bouncer_rules() { # $1 = chain (INPUT|FORWARD), $2 = budget in seconds
	local chain="$1" budget="$2" deadline rules
	deadline=$((SECONDS + budget))
	while :; do
		rules=$(iptables-save)
		if grep -Eq "^-A ${chain} .*--match-set crowdsec-blacklists src.* -j (DROP|REJECT)\$" <<<"$rules"; then
			return 0
		fi
		((SECONDS < deadline)) || break
		sleep 1
	done
	echo "npmplus: crowdsec-blacklists ${chain} rules were not installed within ${budget}s; boot guard remains active" >&2
	return 1
}
wait_bouncer_rules INPUT 120
wait_bouncer_rules FORWARD 120
# The v0.0.25 bouncer reports READY after starting its decision-stream goroutine.
# Keep listeners closed for a short initial-stream grace period, then prove the
# rules remain installed.
sleep 2
rules=$(iptables-save)
grep -Eq '^-A INPUT .*--match-set crowdsec-blacklists src.* -j (DROP|REJECT)$' <<<"$rules"
grep -Eq '^-A FORWARD .*--match-set crowdsec-blacklists src.* -j (DROP|REJECT)$' <<<"$rules"

if [[ -f /var/lib/npmplus/cloudflare-origin-lock ]]; then
	systemctl start npmplus-cloudflare-origin-lock.service
	systemctl is-active --quiet npmplus-cloudflare-origin-lock.service
fi

mapfile -t configured_services < <(docker compose -f "$COMPOSE" config --services)
services=()
for service in "${configured_services[@]}"; do
	[[ "$service" == crowdsec ]] || services+=("$service")
done
(( ${#services[@]} > 0 )) || { echo "npmplus: Compose has no public services" >&2; exit 1; }
# Docker can briefly retain a published port while (re)programming a
# container's networking - the same release race the update path retries.
# Give protected startup one bounded retry; a real port conflict still
# fails here and trips the health gate below.
if ! timeout --kill-after=5s 60s docker compose -f "$COMPOSE" up -d --no-deps "${services[@]}"; then
	echo "npmplus: protected startup did not come up cleanly - retrying once after Docker releases ports" >&2
	sleep 3
	timeout --kill-after=5s 60s docker compose -f "$COMPOSE" up -d --no-deps "${services[@]}"
fi

deadline=$((SECONDS + 300))
while ((SECONDS < deadline)); do
	ready=true
	for service in "${services[@]}"; do
		cid=$(docker compose -f "$COMPOSE" ps -a -q "$service" 2>/dev/null || true)
		[[ -n "$cid" && "$(docker inspect --format '{{.State.Status}}' "$cid")" == running ]] || { ready=false; break; }
		health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid")
		if [[ "$health" == unhealthy ]]; then
			echo "npmplus: $service became unhealthy; protected startup failed, boot guard remains active" >&2
			exit 1
		fi
		[[ "$health" == none || "$health" == healthy ]] || { ready=false; break; }
	done
	if [[ "$ready" == true ]] && \
		timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/443' && \
		curl -fkSs --connect-timeout 2 --max-time 5 https://127.0.0.1:81/api | \
			grep -qE '"status"[[:space:]]*:[[:space:]]*"OK"'; then
		/usr/local/sbin/npmplus-boot-guard remove
		exit 0
	fi
	sleep 1
done
echo "npmplus: public services did not become healthy; boot guard remains active" >&2
exit 1
EOF
	write_root_file /etc/systemd/system/npmplus-public.service 0644 <<'EOF'
[Unit]
Description=Start NPMplus public listeners after CrowdSec enforcement
Requires=docker.service crowdsec-firewall-bouncer.service npmplus-boot-guard.service
After=docker.service crowdsec-firewall-bouncer.service npmplus-boot-guard.service npmplus-cloudflare-origin-lock.service network-online.target
Wants=network-online.target
PartOf=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/npmplus-start-protected
TimeoutStartSec=600
TimeoutStopSec=30

[Install]
WantedBy=docker.service
EOF
	systemctl daemon-reload
	systemctl enable npmplus-public.service >/dev/null
}

remove_cloudflare_origin_lock() {
	command -v systemctl >/dev/null || return 0
	systemctl disable --now npmplus-cloudflare-origin-lock.service >/dev/null 2>&1 || true
	[[ ! -x /usr/local/sbin/npmplus-cloudflare-origin-lock ]] || \
		/usr/local/sbin/npmplus-cloudflare-origin-lock stop >/dev/null 2>&1 || true
	rm -f /etc/systemd/system/npmplus-cloudflare-origin-lock.service \
		/etc/cron.d/npmplus-cloudflare-origin-lock \
		/usr/local/sbin/npmplus-cloudflare-origin-lock \
		/var/lib/npmplus/cloudflare-origin-lock
	rm -f /var/lib/npmplus/cloudflare-ips-v4 /var/lib/npmplus/cloudflare-ips-v6
	systemctl daemon-reload >/dev/null 2>&1 || true
}

configure_cloudflare_origin_lock() {
	DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ipset iptables
	mkdir -p /var/lib/npmplus
	touch /var/lib/npmplus/cloudflare-origin-lock
	write_root_file /usr/local/sbin/npmplus-cloudflare-origin-lock 0755 <<'EOF'
#!/bin/bash
# Allows public web traffic from Cloudflare and private/local networks only.
# The owned raw-table pre-routing chain runs before host INPUT, Docker FORWARD,
# UFW, and destination NAT. CrowdSec rules still run after an allowed source.
set -euo pipefail
STATE=/var/lib/npmplus
exec 9>/run/lock/npmplus-cloudflare-origin-lock.lock
flock 9

valid_list() { # valid_list 4|6 FILE
	local family="$1" file="$2" validation="npcf-check-${1}-$$" network rc=0
	[[ -s "$file" ]] || return 1
	if [[ "$family" == 4 ]]; then
		awk -F'[./]' '
			NF != 5 { bad=1 }
			$1 > 255 || $2 > 255 || $3 > 255 || $4 > 255 || $5 > 32 { bad=1 }
			END { exit bad || NR < 10 || NR > 100 }
		' "$file" || return 1
		grep -qx '0.0.0.0/0' "$file" && return 1
	else
		awk -F/ '
			NF != 2 || $1 !~ /^[0-9A-Fa-f:]+$/ || $2 !~ /^[0-9]+$/ || $2 > 128 { bad=1 }
			END { exit bad || NR < 5 || NR > 100 }
		' "$file" || return 1
		grep -qx '::/0' "$file" && return 1
	fi
	ipset destroy "$validation" >/dev/null 2>&1 || true
	ipset create "$validation" hash:net family "$([[ "$family" == 4 ]] && echo inet || echo inet6)" maxelem 100
	while IFS= read -r network; do
		ipset add "$validation" "$network" || { rc=1; break; }
	done <"$file"
	ipset destroy "$validation" >/dev/null 2>&1 || true
	return "$rc"
}

refresh() {
	local v4tmp v6tmp
	v4tmp=$(mktemp "$STATE/cloudflare-ips-v4.tmp.XXXXXX")
	v6tmp=$(mktemp "$STATE/cloudflare-ips-v6.tmp.XXXXXX")
	trap 'rm -f -- "$v4tmp" "$v6tmp"' RETURN
	curl -fsSL --retry 4 --connect-timeout 10 --max-time 60 https://www.cloudflare.com/ips-v4 -o "$v4tmp"
	curl -fsSL --retry 4 --connect-timeout 10 --max-time 60 https://www.cloudflare.com/ips-v6 -o "$v6tmp"
	valid_list 4 "$v4tmp"
	valid_list 6 "$v6tmp"
	chmod 0644 "$v4tmp" "$v6tmp"
	mv -f -- "$v4tmp" "$STATE/cloudflare-ips-v4"
	mv -f -- "$v6tmp" "$STATE/cloudflare-ips-v6"
	trap - RETURN
}

load_set() { # load_set NAME FAMILY FILE
	local name="$1" family="$2" file="$3" tmp
	tmp="${name}-new"
	ipset destroy "$tmp" >/dev/null 2>&1 || true
	ipset create "$tmp" hash:net family "$family" maxelem 100000
	while IFS= read -r network; do
		[[ -n "$network" ]] && ipset add "$tmp" "$network"
	done <"$file"
	if ipset list "$name" >/dev/null 2>&1; then
		ipset swap "$tmp" "$name"
		ipset destroy "$tmp"
	else
		ipset rename "$tmp" "$name"
	fi
}

remove_jump() { # remove_jump BINARY PROTOCOL PORTS
	local binary="$1" protocol="$2" ports="$3"
	while "$binary" -t raw -C PREROUTING -p "$protocol" -m multiport --dports "$ports" -j NPMPLUS-CF >/dev/null 2>&1; do
		"$binary" -t raw -D PREROUTING -p "$protocol" -m multiport --dports "$ports" -j NPMPLUS-CF
	done
}

apply_family() { # apply_family BINARY SET PRIVATE_CIDRS...
	local binary="$1" set_name="$2"; shift 2
	local cidr
	"$binary" -t raw -N NPMPLUS-CF >/dev/null 2>&1 || true
	"$binary" -t raw -F NPMPLUS-CF
	"$binary" -t raw -A NPMPLUS-CF -m set --match-set "$set_name" src -j RETURN
	for cidr in "$@"; do
		"$binary" -t raw -A NPMPLUS-CF -s "$cidr" -j RETURN
	done
	"$binary" -t raw -A NPMPLUS-CF -j DROP
	remove_jump "$binary" tcp 80,443
	remove_jump "$binary" udp 443
	"$binary" -t raw -I PREROUTING 1 -p udp -m multiport --dports 443 -j NPMPLUS-CF
	"$binary" -t raw -I PREROUTING 1 -p tcp -m multiport --dports 80,443 -j NPMPLUS-CF
}

stop_rules() {
	local binary
	for binary in iptables ip6tables; do
		command -v "$binary" >/dev/null || continue
		remove_jump "$binary" tcp 80,443
		remove_jump "$binary" udp 443
		"$binary" -t raw -F NPMPLUS-CF >/dev/null 2>&1 || true
		"$binary" -t raw -X NPMPLUS-CF >/dev/null 2>&1 || true
	done
	ipset destroy npcf4 >/dev/null 2>&1 || true
	ipset destroy npcf6 >/dev/null 2>&1 || true
}

start_rules() {
	if ! refresh; then
		echo "Cloudflare list refresh failed; using the last validated copy" >&2
	fi
	valid_list 4 "$STATE/cloudflare-ips-v4"
	valid_list 6 "$STATE/cloudflare-ips-v6"
	load_set npcf4 inet "$STATE/cloudflare-ips-v4"
	load_set npcf6 inet6 "$STATE/cloudflare-ips-v6"
	apply_family iptables npcf4 127.0.0.0/8 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16
	apply_family ip6tables npcf6 ::1/128 fc00::/7 fe80::/10
}

case "${1:-start}" in
	start) start_rules ;;
	refresh) start_rules ;;
	stop) stop_rules ;;
	status)
		iptables -t raw -C PREROUTING -p tcp -m multiport --dports 80,443 -j NPMPLUS-CF
		ip6tables -t raw -C PREROUTING -p tcp -m multiport --dports 80,443 -j NPMPLUS-CF
		;;
	*) echo "usage: $0 {start|refresh|stop|status}" >&2; exit 2 ;;
esac
EOF
	write_root_file /etc/systemd/system/npmplus-cloudflare-origin-lock.service 0644 <<'EOF'
[Unit]
Description=Restrict NPMplus public web ports to Cloudflare and private LANs
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target
PartOf=docker.service
Before=npmplus-public.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/npmplus-cloudflare-origin-lock start
TimeoutStartSec=180
TimeoutStopSec=30
ExecStop=/usr/local/sbin/npmplus-cloudflare-origin-lock stop

[Install]
WantedBy=docker.service
EOF
	printf '19 3 * * * root /usr/local/sbin/npmplus-cloudflare-origin-lock refresh >>/var/log/npmplus-cloudflare-origin-lock.log 2>&1\n' \
		>/etc/cron.d/npmplus-cloudflare-origin-lock
	chmod 0644 /etc/cron.d/npmplus-cloudflare-origin-lock
	systemctl daemon-reload
	systemctl enable npmplus-cloudflare-origin-lock.service >/dev/null
}

run_crowdsec_doctor() (
	# Keep diagnostics best-effort. A failed individual probe should be reported,
	# not terminate the entire doctor before the remaining checks have run.
	set +e
	set -uo pipefail

	local key="$DATA_DIR/crowdsec/lapi-ui.key"
	local machine_key="$DATA_DIR/crowdsec/lapi-ui-machine.key"
	local lapi="http://127.0.0.1:8080"
	local fail=0 code kcode mcode auth_errors db_files answer container state state_error state_exit npmplus_state="missing"

	doctor_header() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
	doctor_ok() { printf ' \033[32m[ok]\033[0m %s\n' "$*"; }
	doctor_bad() { printf ' \033[31m[FAIL]\033[0m %s\n' "$*"; }
	doctor_note() { printf '        %s\n' "$*"; }
	doctor_bouncer_http_code() {
		local value
		value=$(cat "$1" 2>/dev/null || true)
		[[ -n $value ]] || { echo 000; return; }
		local code
		code=$(printf 'header = "X-Api-Key: %s"\n' "$value" | \
			curl -sS -m 5 -o /dev/null -w '%{http_code}' --config - \
			"$lapi/v1/decisions?limit=1" 2>/dev/null || true)
		[[ -n $code ]] || code=000
		echo "$code"
	}
	doctor_machine_http_code() {
		[[ -n $1 ]] || { echo 000; return; }
		local code
		code=$(printf '{"machine_id":"npmplus-ui","password":"%s"}' "$1" | \
			curl -sS -m 5 -o /dev/null -w '%{http_code}' -H "Content-Type: application/json" \
			--data-binary @- "$lapi/v1/watchers/login" 2>/dev/null || true)
		[[ -n $code ]] || code=000
		echo "$code"
	}

	doctor_header "1. containers"
	for container in crowdsec npmplus; do
		if docker inspect "$container" >/dev/null 2>&1; then
			state=$(docker inspect --format '{{.State.Status}}' "$container" 2>/dev/null || echo unknown)
			state_exit=$(docker inspect --format '{{.State.ExitCode}}' "$container" 2>/dev/null || echo unknown)
			[[ "$container" != "npmplus" ]] || npmplus_state="$state"
			if [[ "$state" == "running" ]]; then
				doctor_ok "$container running"
			else
				doctor_bad "$container state is $state (exit $state_exit)"
				state_error=$(docker inspect --format '{{.State.Error}}' "$container" 2>/dev/null || true)
				[[ -z "$state_error" ]] || doctor_note "Docker error: $state_error"
				if [[ "$container" == "npmplus" ]] && npmplus_uses_bootstrap_secret_mount && [[ ! -e "$ADMIN_SECRET_FILE" ]]; then
					doctor_note "cause: the container retains a deleted one-time administrator secret mount"
					doctor_note "repair: rerun this current setup script with --update"
				fi
				fail=1
			fi
		else
			doctor_bad "$container does not exist"
			fail=1
		fi
	done

	doctor_header "2. LAPI answers on $lapi (no key - 401/403 expected)"
	code=$(curl -sS -m 5 -o /dev/null -w '%{http_code}' "$lapi/v1/decisions?limit=1" 2>/dev/null || true)
	[[ -n $code ]] || code=000
	case $code in
		401 | 403) doctor_ok "LAPI up (no-key answer: $code)" ;;
		000) doctor_bad "LAPI unreachable - is the 127.0.0.1:8080 port publish up?"; fail=1 ;;
		*) doctor_bad "unexpected no-key answer: $code"; fail=1 ;;
	esac

	doctor_header "2b. is the port the container's? (native crowdsec steals it)"
	if package_is_installed crowdsec; then
		doctor_bad "native crowdsec package is installed on the host"
		doctor_note "its daemon binds 127.0.0.1:8080 before the container can, and"
		doctor_note "then rejects every key the container's cscli ever registered"
		doctor_note "fix: sudo apt remove crowdsec; docker compose -f $COMPOSE_FILE up -d crowdsec"
		fail=1
	elif command -v ss >/dev/null && grep -qv docker-proxy <<< "$(ss -ltnp 2>/dev/null | grep ':8080')"; then
		doctor_bad "port 8080 is owned by something other than docker:"
		ss -ltnp 2>/dev/null | grep ':8080' | sed 's/^/        /'
		fail=1
	else
		doctor_ok "no native crowdsec, docker owns the port"
	fi

	doctor_header "3. bouncer key file ($key)"
	if [[ ! -s "$key" ]]; then
		doctor_bad "missing or empty"
		fail=1
	else
		doctor_ok "present ($(wc -c <"$key") bytes, mode $(stat -c %a "$key"))"
		if grep -q $'\r' "$key"; then
			doctor_bad "contains CR (crlf) - the LAPI will never accept it"
			fail=1
		else
			doctor_ok "no line-ending junk"
		fi
	fi

	doctor_header "4. the key the UI backend uses"
	kcode=$(doctor_bouncer_http_code "$key")
	if [[ $kcode == 200 ]]; then
		doctor_ok "LAPI accepts the key (200)"
	else
		doctor_bad "LAPI rejects the key: HTTP $kcode"
		fail=1
	fi

	doctor_header "5. registration known to crowdsec"
	if grep -qi "npmplus-ui" <<< "$(docker exec crowdsec cscli bouncers list 2>/dev/null)"; then
		doctor_ok "npmplus-ui bouncer exists"
		docker exec crowdsec cscli bouncers list 2>/dev/null | grep -iE "name|npmplus" | head -3 | sed 's/^/        /'
	else
		doctor_bad "npmplus-ui is NOT in the bouncer list"
		doctor_note "the registration was lost - classic cause: crowdsec's sqlite rolled"
		doctor_note "back on an unclean shutdown"
		fail=1
	fi

	doctor_header "6. what the npmplus container sees (/data/crowdsec/lapi-ui.key)"
	if [[ "$npmplus_state" != "running" ]]; then
		doctor_bad "cannot inspect the key because npmplus is $npmplus_state"
		doctor_note "fix the container startup failure reported in step 1 first"
	elif docker exec npmplus sh -c '[ -s /data/crowdsec/lapi-ui.key ]' 2>/dev/null; then
		local host_hash container_hash
		host_hash=$(sha256sum "$key" | cut -d' ' -f1)
		container_hash=$(docker exec npmplus sha256sum /data/crowdsec/lapi-ui.key 2>/dev/null | cut -d' ' -f1)
		if [[ $host_hash == "$container_hash" ]]; then
			doctor_ok "container sees the same key"
		else
			doctor_bad "container sees a DIFFERENT key"
			fail=1
		fi
	else
		doctor_bad "missing inside the npmplus container - check the $DATA_DIR:/data mount"
		fail=1
	fi

	doctor_header "7. machine key (unban + alert context only)"
	mcode=$(doctor_machine_http_code "$(cat "$machine_key" 2>/dev/null || true)")
	if [[ $mcode == 200 ]]; then
		doctor_ok "machine login works"
	else
		doctor_bad "machine login: HTTP $mcode (unban/alerts will fail; the ban list itself still works)"
		fail=1
	fi

	doctor_header "8. self-heal"
	if [[ -f /etc/cron.d/npmplus-crowdsec-heal ]]; then
		doctor_ok "heal cron installed"
	else
		doctor_bad "heal cron NOT installed - choose Safe update from the main menu"
		doctor_note "it installs /usr/local/bin/npmplus-crowdsec-heal and the daily cron"
	fi
	if [[ -s /var/log/npmplus-crowdsec-heal.log ]]; then
		doctor_note "last heal log lines:"
		tail -5 /var/log/npmplus-crowdsec-heal.log | sed 's/^/        /'
	fi

	doctor_header "8b. host firewall bouncer"
	if [[ -f /var/lib/npmplus/installed-firewall-bouncer ]]; then
		if ! command -v crowdsec-firewall-bouncer >/dev/null; then
			doctor_bad "installer marker exists, but the firewall bouncer binary is missing"
			fail=1
		elif ! crowdsec-firewall-bouncer -c /etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml -t >/dev/null 2>&1; then
			doctor_bad "configuration is invalid - run Safe update to repair it"
			fail=1
		elif systemctl is-active --quiet crowdsec-firewall-bouncer; then
			if firewall_bouncer_covers_public_paths; then
				doctor_ok "firewall bouncer protects host INPUT and Docker FORWARD traffic"
			else
				doctor_bad "firewall bouncer is active but Docker FORWARD protection is missing"
				doctor_note "run Safe update to migrate the installer-managed rules"
				fail=1
			fi
		else
			doctor_bad "firewall bouncer service is not active"
			doctor_note "run Safe update to repair its boot ordering and restart it"
			fail=1
		fi
	else
		doctor_note "not installed by setup-npmplus.sh"
	fi

	doctor_header "8c. protected startup"
	if [[ -f /var/lib/npmplus/strict-boot-protection ]]; then
		if systemctl is-enabled --quiet npmplus-public.service && systemctl is-active --quiet npmplus-public.service && \
			systemctl is-enabled --quiet npmplus-boot-guard.service && \
			systemctl is-active --quiet npmplus-boot-guard.service && \
			[[ -x /usr/local/sbin/npmplus-boot-guard ]]; then
			doctor_ok "public listeners are gated behind CrowdSec at boot"
		else
			doctor_bad "strict boot marker exists but its public/guard services are incomplete"
			if /usr/local/sbin/npmplus-boot-guard status >/dev/null 2>&1; then
				doctor_note "the boot guard is active, so external ports 80/443 remain blocked"
			fi
			fail=1
		fi
		for container in npmplus npmplus-anubis npmplus-caddy; do
			docker inspect "$container" >/dev/null 2>&1 || continue
			if [[ "$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$container")" == "on-failure" ]]; then
				doctor_ok "$container cannot bypass the boot gate after Docker restarts"
			else
				doctor_bad "$container has a restart policy that can bypass the boot gate"
				fail=1
			fi
		done
	else
		doctor_note "not enabled; public containers may start before the host bouncer after reboot"
	fi
	if [[ -f /var/lib/npmplus/cloudflare-origin-lock ]]; then
		if systemctl is-active --quiet npmplus-cloudflare-origin-lock.service && \
			/usr/local/sbin/npmplus-cloudflare-origin-lock status >/dev/null 2>&1; then
			doctor_ok "Cloudflare origin lock filters host and Docker traffic before routing"
		else
			doctor_bad "Cloudflare origin lock is configured but its packet rules are missing"
			fail=1
		fi
	else
		doctor_note "Cloudflare origin lock is not enabled"
	fi

	doctor_header "9. recent crowdsec auth errors (2h)"
	auth_errors=$(docker logs crowdsec --since 2h 2>&1 | grep -iE "api key|bouncer|403" | tail -8)
	if [[ -n $auth_errors ]]; then
		printf '        %s\n' "${auth_errors//$'\n'/$'\n        '}"
	else
		doctor_note "none found"
	fi

	doctor_header "10. CrowdSec SQLite files (WAL/SHM are normal while running)"
	db_files=$(find "$CROWDSEC_DIR/data" -maxdepth 1 -type f -name '*.db*' -print 2>/dev/null)
	if [[ -n $db_files ]]; then
		printf '        %s\n' "${db_files//$'\n'/$'\n        '}"
	else
		doctor_note "no db files found at $CROWDSEC_DIR/data"
	fi

	doctor_header "11. prometheus metrics (the community blocklist count source)"
	# the backend fetches these from inside the npmplus container (the compose
	# service hostname is only resolvable there), so probe the same way
	metrics_env=$(docker exec npmplus printenv CROWDSEC_METRICS_URL 2>/dev/null || true)
	metrics_body=$(docker exec npmplus sh -c 'curl -sS -m 5 "$CROWDSEC_METRICS_URL"' 2>/dev/null || true)
	if [[ -n $metrics_env ]]; then
		doctor_ok "CROWDSEC_METRICS_URL is set: $metrics_env"
	else
		doctor_note "CROWDSEC_METRICS_URL is not set in the npmplus container;"
		doctor_note "the backend falls back to the LAPI host with port 6060"
	fi
	if [[ -z $metrics_body ]]; then
		doctor_bad "metrics fetch failed from inside the npmplus container"
		doctor_note "if crowdsec was just restarted, its metrics listener may still be starting"
		doctor_note "is the 127.0.0.1:6060:6060 port publish up on the crowdsec service?"
		doctor_note "updates from setup v1.18 add it automatically via --update"
		fail=1
	elif grep -q '^cs_active_decisions{.*origin=' <<<"$metrics_body"; then
		doctor_ok "cs_active_decisions carries origin labels (community count works)"
	elif grep -q '^cs_active_decisions' <<<"$metrics_body"; then
		doctor_bad "cs_active_decisions has no origin labels: set prometheus level to full"
		doctor_note "edit $CROWDSEC_DIR/conf/config.yaml -> prometheus: { enabled: true, level: full }"
		doctor_note "then restart: docker restart crowdsec"
		fail=1
	else
		doctor_bad "cs_active_decisions is missing from the metrics output"
		doctor_note "current prometheus settings:"
		if [[ -f "$CROWDSEC_DIR/conf/config.yaml.local" ]]; then
			doctor_note "WARNING: $CROWDSEC_DIR/conf/config.yaml.local overrides the main config"
			grep -A4 '^prometheus' "$CROWDSEC_DIR/conf/config.yaml.local" 2>/dev/null | sed 's/^/          /'
		fi
		grep -A4 '^prometheus' "$CROWDSEC_DIR/conf/config.yaml" 2>/dev/null | sed 's/^/          /'
		doctor_note "level must be: full (enabled alone is not enough), then: docker restart crowdsec"
		fail=1
	fi

	if [[ $fail -eq 0 ]]; then
		doctor_header "everything checks out"
		doctor_note "if the UI still shows the error: hard-refresh the page (ctrl-shift-r),"
		doctor_note "and log out/in once - a stale browser session can also break the page"
		exit 0
	fi

	doctor_header "fix"
	if [[ $kcode == 200 && $mcode == 200 ]]; then
		doctor_note "both keys are already accepted - nothing to re-register"
		doctor_note "follow the notes above for the remaining findings"
		exit 1
	fi
	if [[ "$code" == "000" ]]; then
		doctor_note "the LAPI is unreachable, so the keys could not be tested at all;"
		doctor_note "re-registering now could overwrite working keys for no reason."
		doctor_note "wait for the LAPI to answer, then rerun this doctor."
		exit 1
	fi
	read -r -p "re-register the rejected keys now? [y/N] " answer || answer=""
	if [[ $answer != "y" ]]; then
		exit 0
	fi

	if [[ $kcode != 200 ]]; then
		local new_key
		docker exec crowdsec cscli bouncers delete npmplus-ui >/dev/null 2>&1 || true
		new_key=$(docker exec crowdsec cscli bouncers add npmplus-ui -o raw 2>/dev/null)
		printf '%s\n' "$new_key" >"$key"
		chmod 600 "$key"
		code=$(doctor_bouncer_http_code "$key")
		if [[ $code == 200 ]]; then
			doctor_ok "bouncer re-registered, verified against the LAPI (200)"
		else
			doctor_bad "still rejected ($code) - run by hand and compare:"
			doctor_note "docker exec crowdsec cscli bouncers add npmplus-ui -o raw"
		fi
	fi

	if [[ $mcode != 200 ]]; then
		local password
		password=$(docker exec crowdsec cscli machines add npmplus-ui -a -f - --force 2>&1 | sed -n 's/^password:[[:space:]]*//p' | head -1)
		if [[ -n $password ]]; then
			printf '%s\n' "$password" >"$machine_key"
			chmod 600 "$machine_key"
			code=$(doctor_machine_http_code "$password")
			if [[ $code == 200 ]]; then
				doctor_ok "machine re-registered, verified (200)"
			else
				doctor_bad "machine login still rejected ($code)"
			fi
		fi
	fi
)

run_boot_trace() (
	set +e
	set -uo pipefail

	local output
	local boot_time now service cid
	if [[ -n ${1:-} ]]; then
		output=$1
		umask 077
		if ! (set -o noclobber; : >"$output") 2>/dev/null; then
			echo "refusing to overwrite diagnostic report: $output" >&2
			exit 1
		fi
	else
		output=$(mktemp "/tmp/npmplus-boot-trace-$(date +%Y%m%d-%H%M%S).XXXXXX.log")
	fi
	boot_time=$(date -d "$(uptime -s)" --iso-8601=seconds)
	now=$(date --iso-8601=seconds)

	chmod 600 "$output"
	exec > >(tee "$output") 2>&1

	trace_section() { printf '\n========== %s ==========' "$*"; printf '\n'; }
	trace_run() {
		printf '\n$'
		printf ' %q' "$@"
		printf '\n'
		"$@" || true
	}

	trace_section "HOST AND BOOT"
	trace_run date --iso-8601=seconds
	trace_run uptime
	trace_run systemd-analyze time
	trace_run systemd-analyze critical-chain docker.service
	trace_run bash -c 'systemd-analyze blame --no-pager | head -50'

	trace_section "DOCKER SERVICE"
	trace_run systemctl is-enabled docker.service
	trace_run systemctl status docker.service --no-pager -l
	trace_run systemctl show docker.service \
		--property=ActiveState,SubState,Result,ExecMainStatus,ActiveEnterTimestamp,After,Wants
	trace_run systemctl cat docker.service
	trace_run systemctl list-dependencies --all docker.service

	trace_section "NPMPLUS HOST SERVICES"
	for unit in npmplus-admin-lan.socket npmplus-admin-lan.service crowdsec-firewall-bouncer.service \
		npmplus-public.service npmplus-boot-guard.service npmplus-cloudflare-origin-lock.service; do
		trace_run systemctl status "$unit" --no-pager -l
		trace_run systemctl cat "$unit"
	done
	trace_run iptables-save
	trace_run ip6tables-save
	trace_run ipset list

	trace_section "NETWORK AND DNS"
	for unit in \
		network-online.target \
		systemd-networkd.service \
		systemd-networkd-wait-online.service \
		NetworkManager.service \
		NetworkManager-wait-online.service \
		systemd-resolved.service; do
		trace_run systemctl status "$unit" --no-pager -l
	done

	trace_run ip -brief address
	trace_run readlink -f /etc/resolv.conf
	trace_run cat /etc/resolv.conf
	trace_run getent ahosts ghcr.io
	if command -v resolvectl >/dev/null; then
		trace_run resolvectl query ghcr.io
		trace_run resolvectl status
	fi

	trace_section "CURRENT-BOOT JOURNAL"
	trace_run journalctl -b --no-pager -n 500 \
		-u docker.service \
		-u containerd.service \
		-u npmplus-admin-lan.socket \
		-u npmplus-admin-lan.service \
		-u crowdsec-firewall-bouncer.service \
		-u npmplus-public.service \
		-u npmplus-boot-guard.service \
		-u npmplus-cloudflare-origin-lock.service \
		-u systemd-networkd-wait-online.service \
		-u NetworkManager-wait-online.service \
		-u systemd-resolved.service

	trace_section "BOOT WARNINGS"
	trace_run journalctl -b --no-pager -p warning..alert -n 250

	trace_section "CONTAINERS"
	trace_run docker info --format \
		'Docker={{.ServerVersion}} started={{.SystemTime}} containers={{.Containers}} running={{.ContainersRunning}}'

	if [[ -s "$COMPOSE_FILE" ]]; then
		trace_run docker compose -f "$COMPOSE_FILE" config --services
		trace_run docker compose -f "$COMPOSE_FILE" config --images
		trace_run docker compose -f "$COMPOSE_FILE" ps -a

		mapfile -t services < <(docker compose -f "$COMPOSE_FILE" config --services 2>/dev/null)
		for service in "${services[@]}"; do
			trace_section "CONTAINER: $service"
			cid=$(docker compose -f "$COMPOSE_FILE" ps -a -q "$service" 2>/dev/null || true)
			if [[ -z $cid ]]; then
				echo "No container exists for service $service."
				continue
			fi

			trace_run docker inspect --format \
				'name={{.Name}} state={{.State.Status}} exit={{.State.ExitCode}} error={{printf "%q" .State.Error}} started={{.State.StartedAt}} finished={{.State.FinishedAt}} restart={{.HostConfig.RestartPolicy.Name}} health={{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' \
				"$cid"
			if [[ $service == "npmplus" ]]; then
				trace_run docker exec "$cid" cat /etc/resolv.conf
			fi
			trace_run docker logs --since "$boot_time" --tail 200 "$cid"
		done
	else
		echo "$COMPOSE_FILE is missing."
	fi

	trace_section "CONTAINER EVENTS SINCE BOOT"
	trace_run docker events \
		--since "$boot_time" \
		--until "$now" \
		--filter type=container \
		--format '{{.Time}} {{.Action}} {{.Actor.Attributes.name}} {{.Actor.Attributes.exitCode}}'

	trace_section "PORTS AND RESOURCES"
	trace_run bash -c "ss -lntp | grep -E ':(80|81|443|7422|8080|8923)([[:space:]]|$)' || true"
	trace_run df -h / /var/lib/docker
	trace_run free -h

	trace_section "QUICK INTERPRETATION"
	echo "If critical-chain stops at *-wait-online.service, networking is delaying Docker."
	echo "If Docker is active but no container exists, compose down probably removed it."
	echo "If restart=unless-stopped and exit=0, the container may have been manually stopped."
	echo "Look for DNS/resolver errors in the npmplus logs."
	echo "Look for port conflicts when a container repeatedly exits."
	echo
	echo "Report saved to: $output"
	echo "Review it for hostnames and IP addresses before sharing it."
)

# crowdsec key helpers: these must be defined before run_restore - the
# early --restore dispatch calls them during post-restore key healing
register_bouncer() { # $1 = name -> key on stdout (empty on failure)
	local key="" _
	# a heal can hit a name that still exists in the lapi while its key is dead
	# (rolled-back sqlite); cscli add refuses duplicates, so clear the corpse first
	docker exec crowdsec cscli bouncers delete "$1" >/dev/null 2>&1 || true
	for _ in $(seq 1 30); do
		key=$(docker exec crowdsec cscli bouncers add "$1" -o raw 2>/dev/null || true)
		# cscli without -o raw support: pull the key out of the human table
		[[ -n "$key" ]] || key=$(docker exec crowdsec cscli bouncers add "$1" 2>/dev/null | grep -oE '[[:alnum:]]{20,}' || true)
		[[ -n "$key" ]] && { echo "$key"; return 0; }
		sleep 2
	done
	return 1
}

# a key file can exist and still be dead: an unclean shutdown can roll back or
# corrupt crowdsec's sqlite, and then the lapi no longer knows the registration.
# verify = ask the lapi, so a heal only fires on a key it actually rejects.
bouncer_key_works() { # $1 = bouncer key -> 0 when the lapi accepts it
	[[ -n "$1" ]] || return 1
	grep -q '^200' <<< "$(printf 'header = "X-Api-Key: %s"\n' "$1" | \
		curl -sS -m 5 -o /dev/null -w '%{http_code}' --config - \
		"http://127.0.0.1:8080/v1/decisions?limit=1" 2>/dev/null)"
}

machine_key_works() { # $1 = machine id, $2 = password -> 0 on a working login
	[[ -n "$2" ]] || return 1
	grep -q '^200' <<< "$(printf '{"machine_id":"%s","password":"%s"}' "$1" "$2" | \
		curl -sS -m 5 -o /dev/null -w '%{http_code}' -H "Content-Type: application/json" \
		--data-binary @- "http://127.0.0.1:8080/v1/watchers/login" 2>/dev/null)"
}

register_machine() { # $1 = name -> machine password on stdout (empty on failure)
	local out="" password="" _
	for _ in $(seq 1 30); do
		# -a generates the password, -f - dumps the credentials as yaml;
		# the yaml goes to stderr on newer cscli and stdout on older, so merge
		out=$(docker exec crowdsec cscli machines add "$1" -a -f - --force 2>&1 || true)
		# cscli without --force support: plain add, the machine exists case just fails
		password=$(sed -n 's/^password:[[:space:]]*//p' <<<"$out" | head -1)
		if [[ -z "$password" ]]; then
			out=$(docker exec crowdsec cscli machines add "$1" -a -f - 2>&1 || true)
			password=$(sed -n 's/^password:[[:space:]]*//p' <<<"$out" | head -1)
		fi
		[[ -n "$password" ]] && { echo "$password"; return 0; }
		sleep 2
	done
	return 1
}

run_restore() (
	# Restore application data from a backup produced by the daily backup cron
	# (npmplus-backup) or by hand with the same tar layout. Restores data only:
	# the database (all hosts/ports/IPs/certificates/access lists/settings),
	# the CrowdSec state, and the Anubis policy. The current machine's Compose
	# configuration (image digests, LAN binding, admin secret, ports) is kept,
	# so a restore works across servers: fresh install on the new machine, then
	# restore the old data on top of it.
	set -euo pipefail

	local source="${1:-}" ts staging answer key password picked listing extract
	local services=()
	local -a candidates=()
	local -a restore_items=(tls certs access access-lists custom_nginx htpasswd lets-encrypt crowdsec nginx html)

	# search everywhere an operator plausibly left an archive: the backup dir
	# (daily cron + --backup), /tmp (the documented scp landing spot), and the
	# current directory. a root-only backup dir still lists fine as root.
	collect_candidates() {
		local dir
		for dir in /var/backups/npmplus /tmp "$PWD"; do
			[[ -d "$dir" ]] || continue
			local found
			while IFS= read -r found; do
				[[ -n "$found" ]] || continue
				# dedupe (the same file can be reachable twice)
				local already=0 dup
				for dup in "${candidates[@]}"; do
					[[ "$dup" == "$found" ]] && { already=1; break; }
				done
				((already)) || candidates+=("$found")
			done < <(find "$dir" -maxdepth 1 -type f -size +1k -name 'npmplus-*.tar.gz' -printf '%T@ %p\n' 2>/dev/null | sort -rn | cut -d' ' -f2-)
		done
	}

	resolve_source() { # resolve_source "argument-or-empty"
		local arg="${1:-}"
		# explicit file (any name: the archive layout is validated later, so a
		# renamed or extension-less archive works too)
		if [[ -n "$arg" && -f "$arg" ]]; then
			printf '%s\n' "$(readlink -f -- "$arg" 2>/dev/null || printf '%s' "$arg")"
			return 0
		fi
		# a directory: pick the newest archive inside it
		if [[ -n "$arg" && -d "$arg" ]]; then
			local in_dir
			in_dir=$(find "$arg" -maxdepth 1 -type f -size +1k -name 'npmplus-*.tar.gz' -printf '%T@ %p\n' 2>/dev/null | sort -rn | head -1 | cut -d' ' -f2-)
			if [[ -n "$in_dir" ]]; then
				printf '%s\n' "$in_dir"
				return 0
			fi
		fi
		# a glob the caller did not quote, or several files: use the newest match.
		# the array expansion below performs the globbing intentionally
		local expanded match newest_match=""
		for match in $arg; do
			[[ -f "$match" ]] || continue
			if [[ -z "$newest_match" ]]; then
				newest_match=$match
			elif [[ "$match" -nt "$newest_match" ]]; then
				newest_match=$match
			fi
		done
		expanded=$newest_match
		if [[ -n "$expanded" ]]; then
			printf '%s\n' "$expanded"
			return 0
		fi
		return 1
	}

	if [[ -n "$source" ]]; then
		source=$(resolve_source "$source") || {
			echo "no archive matches: $1" >&2
			echo "run --restore without a file to list every archive found" >&2
			return 1
		}
	else
		collect_candidates
		if ((${#candidates[@]} == 0)); then
			echo "no backup found in /var/backups/npmplus, /tmp, or the current directory" >&2
			echo "copy the archive from the old machine, then run --restore without a file" >&2
			return 1
		fi
		say "available backups (newest first):"
		select picked in "${candidates[@]}" quit; do
			[[ "$picked" == "quit" ]] && { echo "aborted" >&2; return 1; }
			source="$picked"
			break
		done
	fi
	[[ -f "$source" && -s "$source" ]] || { echo "backup not found: $source" >&2; return 1; }
	# Validate and extract the same private copy, even if the supplied archive
	# came from a directory writable by another user.
	local supplied_source="$source" restore_image restore_validator
	ts=$(date +%F-%H%M%S)
	mkdir -p /var/backups/npmplus
	staging=$(mktemp -d "/var/backups/npmplus/pre-restore-$ts.XXXXXX")
	cp -- "$source" "$staging/archive.tar.gz"
	chmod 600 "$staging/archive.tar.gz"
	source="$staging/archive.tar.gz"

	# validate the archive layout before touching anything: it must contain the
	# data dir and a database to be worth applying
	listing=$(tar -tzf "$source" 2>/dev/null) || { echo "cannot read the backup tar: $source" >&2; return 1; }
	grep -qE '^opt/npmplus/$' <<<"$listing" || { echo "backup does not contain opt/npmplus/ - not an npmplus backup?" >&2; return 1; }
	if ! grep -qE '^opt/npmplus/npmplus/(database|database.backup).sqlite$' <<<"$listing"; then
		echo "backup contains no database - nothing to restore" >&2
		return 1
	fi
	local has_crowdsec=0 has_anubis_policy=0
	grep -qE '^opt/crowdsec/' <<<"$listing" && has_crowdsec=1
	grep -qE '^opt/anubis\.yaml$' <<<"$listing" && has_anubis_policy=1
	# the restore runs as root and backups are routinely scp'd through the
	# world-writable /tmp, so the archive itself is untrusted input: plain GNU
	# tar follows `..` members and symlink members out of any staging tree.
	# Every member must stay inside the backup layout the daily backup writes.
	if grep -qE '(^|/)\.\.(/|$)' <<<"$listing"; then
		echo "backup contains a path traversal member - refusing to extract" >&2
		return 1
	fi
	if grep -qvE '^(opt/npmplus/|opt/crowdsec/|opt/anubis\.yaml$)' <<<"$listing"; then
		echo "backup contains unexpected member paths - refusing to extract" >&2
		return 1
	fi
	if [[ ! -s "$COMPOSE_FILE" ]]; then
		echo "no installation found - run --install first, then --restore" >&2
		return 1
	fi
	# NPMplus already ships Python for Certbot. Use the installed immutable
	# image to inspect archive metadata without adding a host dependency.
	restore_image=$(docker inspect --format '{{.Image}}' npmplus) || return 1
	[[ "$restore_image" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "cannot resolve the installed NPMplus image" >&2; return 1; }
	restore_validator=$(cat <<'PYTHON'
import posixpath
import sys
import tarfile

def allowed(name):
    return name in ("opt/npmplus", "opt/crowdsec", "opt/anubis.yaml") or name.startswith(("opt/npmplus/", "opt/crowdsec/"))

try:
    with tarfile.open(fileobj=sys.stdin.buffer, mode="r|gz") as archive:
        members = {}
        for member in archive:
            name = member.name.rstrip("/")
            if not allowed(name) or name != posixpath.normpath(name) or ".." in name.split("/") or name in members:
                raise ValueError("unsafe or duplicate archive path")
            if not (member.isfile() or member.isdir() or member.issym()):
                raise ValueError("unsupported archive member type")
            members[name] = member
        for name, member in members.items():
            parent = posixpath.dirname(name)
            while parent:
                if parent in members and not members[parent].isdir():
                    raise ValueError("archive member has a non-directory ancestor")
                parent = posixpath.dirname(parent)
            if posixpath.basename(name) in ("database.sqlite", "database.backup.sqlite", "database.sqlite-wal", "database.sqlite-shm", "crowdsec.db", "crowdsec.backup.db", "crowdsec.db-wal", "crowdsec.db-shm") and not member.isfile():
                raise ValueError("database snapshots must be regular files")
            if member.issym():
                target = member.linkname
                # cscli may use absolute container paths for hub YAML links.
                config_root = next((root for root in ("opt/crowdsec/conf/", "opt/crowdsec/config/") if name.startswith(root)), None)
                if target.startswith("/etc/crowdsec/hub/") and config_root:
                    target = config_root + target.removeprefix("/etc/crowdsec/")
                elif posixpath.isabs(target):
                    raise ValueError("archive contains an absolute symlink")
                else:
                    target = posixpath.normpath(posixpath.join(posixpath.dirname(name), target))
                if not allowed(target) or target not in members or not members[target].isfile():
                    raise ValueError("symlink must point to a regular file inside the backup")
except (OSError, tarfile.TarError, ValueError) as error:
    print("unsafe backup archive: " + str(error), file=sys.stderr)
    sys.exit(1)
PYTHON
	)
	# Stream the private copy so Docker also works through a remote/socket
	# daemon; no archive path or additional host mount is exposed to it.
	if ! docker run --rm -i --network none --read-only --cap-drop ALL \
		--security-opt no-new-privileges --entrypoint python3 "$restore_image" \
		-c "$restore_validator" <"$source"
	then
		echo "backup metadata validation failed - nothing was changed" >&2
		return 1
	fi

	mapfile -t services < <(docker compose -f "$COMPOSE_FILE" config --services 2>/dev/null)
	((${#services[@]} > 0)) || { echo "cannot list the compose services" >&2; return 1; }

	say "restore $source onto this installation"
	[[ "$has_crowdsec" == 1 ]] && echo "  - CrowdSec state (decisions, alerts, keys)"
	[[ "$has_anubis_policy" == 1 ]] && echo "  - Anubis policy"
	echo "  - the NPMplus database: every proxy host, port, IP, access list, certificate and setting"
	echo "  - the current Compose configuration and this machine's admin secret are kept"
	echo
	echo "  The current database and CrowdSec state will be REPLACED."
	answer=$(ask "type the word restore to continue" "")
	[[ "$answer" == "restore" ]] || { echo "aborted" >&2; return 1; }
	exec 9>/run/lock/npmplus-maintenance.lock
	flock -n 9 || { echo "another NPMplus maintenance job is already running" >&2; return 1; }

	# Unique root-only staging; extraction completes before services are stopped.
	# extract into a staging dir first; only a complete extraction is applied.
	# Only the validated members are extracted, so nothing outside the backup
	# layout is ever written even if the listing check were bypassed.
	extract="$staging/extract"
	mkdir -m 700 "$extract"
	local -a extract_members=(opt/npmplus)
	[[ "$has_crowdsec" == 1 ]] && extract_members+=(opt/crowdsec)
	[[ "$has_anubis_policy" == 1 ]] && extract_members+=(opt/anubis.yaml)
	if ! tar -xzf "$source" -C "$extract" "${extract_members[@]}"; then
		rm -rf "$extract"
		echo "extraction failed - nothing was changed" >&2
		return 1
	fi

	say "stopping the stack"
	local stack_stopped=false restore_started=false restore_complete=false
	# Invoked by the EXIT trap below, including failures under errexit.
	# shellcheck disable=SC2329
	recover_restore() {
		local result=$? item
		trap - EXIT
		if [[ "$restore_complete" != true && "$stack_stopped" == true ]]; then
			if [[ "$restore_started" == true ]]; then
				echo "restore failed - recovering the pre-restore snapshot" >&2
				docker compose -f "$COMPOSE_FILE" stop >/dev/null || return 1
				for item in npmplus "${restore_items[@]}"; do
					rm -rf -- "${DATA_DIR:?}/${item:?}"
					[[ ! -e "$staging/data/$item" ]] || cp -a "$staging/data/$item" "$DATA_DIR/$item" || return 1
				done
				if [[ -d "$staging/crowdsec" ]]; then
					rm -rf -- "${CROWDSEC_DIR:?}"
					cp -a "$staging/crowdsec" "$CROWDSEC_DIR" || return 1
				fi
				[[ ! -f "$staging/anubis.yaml" ]] || cp -a "$staging/anubis.yaml" /opt/anubis.yaml || return 1
				if [[ -f "$staging/firewall-bouncer.yaml" ]]; then
					cp -a "$staging/firewall-bouncer.yaml" /etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml || return 1
					systemctl restart crowdsec-firewall-bouncer || true
				fi
			fi
			docker compose -f "$COMPOSE_FILE" up -d >/dev/null || true
		fi
		return "$result"
	}
	trap recover_restore EXIT
	# Even a partly failed stop must restart the original services on exit.
	stack_stopped=true
	docker compose -f "$COMPOSE_FILE" stop >/dev/null
	mkdir -m 700 "$staging/data"
	# Both SQLite databases are quiescent: include WAL/SHM and all replaced
	# payloads. Refuse to replace anything if a snapshot copy fails.
	local item
	for item in npmplus "${restore_items[@]}"; do
		[[ ! -e "$DATA_DIR/$item" ]] || cp -a "$DATA_DIR/$item" "$staging/data/$item"
	done
	[[ ! -d "$CROWDSEC_DIR" ]] || cp -a "$CROWDSEC_DIR" "$staging/crowdsec"
	[[ ! -f /opt/anubis.yaml ]] || cp -a /opt/anubis.yaml "$staging/anubis.yaml"
	[[ ! -f /etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml ]] || cp -a /etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml "$staging/firewall-bouncer.yaml"
	restore_started=true

	# replace the database: prefer the consistent hot copy from the backup run -
	# sqlite's backup API already folds the WAL content into it. without it, the
	# live main file is stale on a WAL-mode database and its -wal/-shm must
	# travel along, or the newest writes are silently lost on the next open.
	if [[ -f "$extract/opt/npmplus/npmplus/database.backup.sqlite" ]]; then
		mkdir -p "$DATA_DIR/npmplus"
		rm -f "$DATA_DIR/npmplus/database.sqlite"
		rm -f "$DATA_DIR/npmplus/database.sqlite-wal" "$DATA_DIR/npmplus/database.sqlite-shm"
		cp -a "$extract/opt/npmplus/npmplus/database.backup.sqlite" "$DATA_DIR/npmplus/database.sqlite"
	elif [[ -f "$extract/opt/npmplus/npmplus/database.sqlite" ]]; then
		mkdir -p "$DATA_DIR/npmplus"
		rm -f "$DATA_DIR/npmplus/database.sqlite"
		rm -f "$DATA_DIR/npmplus/database.sqlite-wal" "$DATA_DIR/npmplus/database.sqlite-shm"
		cp -a "$extract/opt/npmplus/npmplus/database.sqlite" "$DATA_DIR/npmplus/database.sqlite"
		# replay the write-ahead log from the archive on the next open
		local suffix
		for suffix in wal shm; do
			[[ -f "$extract/opt/npmplus/npmplus/database.sqlite-$suffix" ]] || continue
			cp -a "$extract/opt/npmplus/npmplus/database.sqlite-$suffix" "$DATA_DIR/npmplus/database.sqlite-$suffix"
		done
	fi
	chmod 600 "$DATA_DIR/npmplus/database.sqlite" 2>/dev/null || true

	# The database stores URLs for these images; restore them alongside it.
	# They share the npmplus directory already covered by snapshot/recovery.
	# Discard destination-only caches so reused user IDs cannot show another
	# machine's images when an older backup has no avatar payload.
	for item in avatar gravatar; do
		rm -rf -- "${DATA_DIR:?}/npmplus/${item:?}"
		[[ ! -d "$extract/opt/npmplus/npmplus/$item" ]] || \
			cp -a "$extract/opt/npmplus/npmplus/$item" "$DATA_DIR/npmplus/$item"
	done

	# certificates, access lists and every other /data payload ride along with
	# the data dir; the compose file, admin secret and host helpers are
	# new-machine state and are deliberately NOT restored
	for item in "${restore_items[@]}"; do
		[[ -e "$extract/opt/npmplus/$item" ]] || continue
		rm -rf -- "${DATA_DIR:?}/${item:?}"
		cp -a "$extract/opt/npmplus/$item" "$DATA_DIR/$item"
	done
	# the restored nginx log mount must exist for the crowdsec acquisition
	mkdir -p "$DATA_DIR/nginx/logs"

	# crowdsec state: only when the backup carries it and this install runs it
	if [[ "$has_crowdsec" == 1 && -d "$extract/opt/crowdsec" ]]; then
		if grep -qx crowdsec <<< "$(docker compose -f "$COMPOSE_FILE" config --services)"; then
			rm -rf "$CROWDSEC_DIR"
			cp -a "$extract/opt/crowdsec" "$CROWDSEC_DIR"
			# New archives carry a consistent online copy, never live SQLite/WAL files.
			if [[ -f "$CROWDSEC_DIR/data/crowdsec.backup.db" ]]; then
				rm -f "$CROWDSEC_DIR/data/crowdsec.db-wal" "$CROWDSEC_DIR/data/crowdsec.db-shm" "$CROWDSEC_DIR/data/crowdsec.db-journal"
				mv -f "$CROWDSEC_DIR/data/crowdsec.backup.db" "$CROWDSEC_DIR/data/crowdsec.db"
				chmod 600 "$CROWDSEC_DIR/data/crowdsec.db"
			fi
		else
			echo "note: backup contains CrowdSec but this install does not run it - skipped" >&2
		fi
	fi
	if [[ "$has_anubis_policy" == 1 && -f "$extract/opt/anubis.yaml" ]]; then
		if grep -q "npmplus-anubis" "$COMPOSE_FILE" 2>/dev/null; then
			cp -a "$extract/opt/anubis.yaml" /opt/anubis.yaml
		else
			echo "note: backup contains an Anubis policy but this install does not run Anubis - skipped" >&2
		fi
	fi

	rm -rf "$extract"

	say "starting the stack"
	if ! docker compose -f "$COMPOSE_FILE" up -d >/dev/null; then
		echo "the stack did not start after the restore - check: docker compose logs" >&2
		echo "the replaced state is kept in $staging" >&2
		return 1
	fi

	# a restored crowdsec sqlite can have lost key registrations (the classic
	# rollback case) - re-register anything the LAPI rejects, like --update does
	if grep -qx crowdsec <<< "$(docker compose -f "$COMPOSE_FILE" config --services)"; then
		for _ in $(seq 1 60); do
			docker exec crowdsec cscli lapi status >/dev/null 2>&1 && break
			sleep 2
		done
		if [[ ! -s "$DATA_DIR/crowdsec/lapi-ui.key" ]] || ! bouncer_key_works "$(cat "$DATA_DIR/crowdsec/lapi-ui.key" 2>/dev/null)"; then
			say "re-registering the admin UI bouncer key"
			key=$(register_bouncer npmplus-ui || true)
			[[ -n "$key" ]] && printf '%s\n' "$key" | write_root_file "$DATA_DIR/crowdsec/lapi-ui.key" 600
		fi
		if [[ ! -s "$DATA_DIR/crowdsec/lapi-ui-machine.key" ]] || ! machine_key_works npmplus-ui "$(cat "$DATA_DIR/crowdsec/lapi-ui-machine.key" 2>/dev/null)"; then
			say "re-registering the admin UI machine key"
			password=$(register_machine npmplus-ui || true)
			[[ -n "$password" ]] && printf '%s\n' "$password" | write_root_file "$DATA_DIR/crowdsec/lapi-ui-machine.key" 600
		fi
		# the restored LAPI database has never seen this machine's host firewall
		# bouncer key either, and a dead bouncer keeps the protected boot gate
		# closed after the next reboot - heal it the same way as the UI keys
		local fwconf=/etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml fwkey
		if [[ -f /var/lib/npmplus/installed-firewall-bouncer && -s "$fwconf" ]]; then
			fwkey=$(sed -n 's/^api_key:[[:space:]]*//p' "$fwconf" | head -1)
			if [[ -z "$fwkey" ]] || ! bouncer_key_works "$fwkey"; then
				say "re-registering the host firewall bouncer key"
				fwkey=$(register_bouncer npmplus-firewall || true)
				if [[ -n "$fwkey" ]]; then
					sed -i "s|^api_key:.*|api_key: $fwkey|" "$fwconf"
					chmod 600 "$fwconf"
					systemctl restart crowdsec-firewall-bouncer
				fi
			fi
		fi
	fi

	# npmplus must come back with the restored database. Installs managed by
	# this script publish 443 on the host, so probe the public listener; a
	# compose file without published ports (minimal/dev layouts) is verified
	# through its container state instead.
	local published state
	published=$(docker compose -f "$COMPOSE_FILE" port npmplus 443 2>/dev/null || true)
	for _ in $(seq 1 60); do
		if [[ -n "$published" ]]; then
			if timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/443' && \
				grep -qE '"status"[[:space:]]*:[[:space:]]*"OK"' <<< "$(curl -fkSs --connect-timeout 5 --max-time 10 https://127.0.0.1:81/api)"; then
				restore_complete=true
				say "restore complete"
				echo "  restored from: $supplied_source"
				echo "  a copy of the replaced state is in $staging"
				echo "  log in with the OLD machine's admin account"
				return 0
			fi
		else
			state=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' npmplus 2>/dev/null || true)
			if [[ "$state" == "healthy" ]] && grep -qE '"status"[[:space:]]*:[[:space:]]*"OK"' <<< "$(docker exec npmplus curl -fkSs --connect-timeout 5 --max-time 10 https://127.0.0.1:81/api)"; then
				restore_complete=true
				say "restore complete (no published 443 in this compose - container verified)"
				echo "  restored from: $supplied_source"
				echo "  a copy of the replaced state is in $staging"
				echo "  log in with the OLD machine's admin account"
				return 0
			fi
		fi
		sleep 2
	done
	echo "npmplus did not become healthy after the restore - check: docker logs npmplus" >&2
	echo "the replaced state is kept in $staging" >&2
	return 1
)

run_backup() (
	# Create a backup archive now, using the same helper the daily cron runs.
	# For "I changed something and want a fresh archive" or "I am migrating this
	# server right now and need the newest state" - the daily 02:17 cron otherwise
	# only archives once a day.
	set -uo pipefail

	if [[ ! -x /usr/local/bin/npmplus-backup ]]; then
		echo "the backup helper is not installed - run --install or --update first" >&2
		return 1
	fi
	if [[ ! -s "$COMPOSE_FILE" ]]; then
		echo "no installation found - run --install first" >&2
		return 1
	fi

	say "creating a backup archive now"
	# the helper logs to its own file. Verify success by mtime: the newest
	# archive must have been written after this action started. A same-second
	# filename collision (two backups within one second overwrite the same
	# name) is fine - the archive itself is still fresh.
	local started_at newest newest_mtime
	started_at=$(date +%s)
	if ! /usr/local/bin/npmplus-backup; then
		echo "backup failed - see /var/log/npmplus-backup.log" >&2
		return 1
	fi
	# find prints "<mtime> <path>"; keep the two fields separate instead of
	# re-deriving one from the other (paths contain dots that broke that)
	newest=$(find /var/backups/npmplus -maxdepth 1 -type f -name 'npmplus-*.tar.gz' -printf '%T@ %p\n' 2>/dev/null | sort -rn | head -1)
	newest_mtime=${newest%% *}
	newest_mtime=${newest_mtime%.*}
	newest=${newest#* }
	if [[ -z "$newest" || -z "$newest_mtime" ]] || ! [[ "$newest_mtime" =~ ^[0-9]+$ ]]; then
		echo "backup completed but no new archive was found - see /var/log/npmplus-backup.log" >&2
		return 1
	fi
	if (( newest_mtime < started_at )); then
		echo "backup completed but no new archive was found - see /var/log/npmplus-backup.log" >&2
		return 1
	fi
	say "backup created"
	echo "  archive: $newest ($(du -h "$newest" | cut -f1))"
	echo "  it contains the database, certificates, access lists, CrowdSec state, and the Anubis policy"
	echo
	echo "  to move it to another machine (SSH only - the archive holds your private keys):"
	echo "    sudo scp \"$newest\" user@NEW-MACHINE:/tmp/"
	echo "  then on the new machine (after installing) restore it without typing the name:"
	echo "    sudo bash setup-npmplus.sh --restore"
	local lan_ip
	lan_ip=$(detect_private_lan_ipv4 2>/dev/null || true)
	if [[ -n "$lan_ip" ]]; then
		echo
		echo "  to copy it FROM this machine's LAN instead:"
		echo "    sudo scp root@$lan_ip:\"$newest\" /tmp/"
	fi
	return 0
)

show_usage() {
	cat <<'EOF'
Usage: sudo bash setup-npmplus.sh [option]

With no option in a terminal, a numbered maintenance menu is shown.

Options:
  --install                 install or reconfigure NPMplus
  --update                  safely update with snapshot and rollback
  --update --enable-appsec  enable AppSec during a safe update
  --update --enable-crs     enable AppSec and CRS observation during a safe update
  --update --enable-anubis-catchall
                            make anubis challenge everything its policy does not
                            match on the next policy refresh (breaks non-browser
                            clients on anubis-protected hosts)
  --update --enable-strict-boot
                            keep public ports closed until CrowdSec is enforcing
  --update --enable-cloudflare-origin-lock
                            accept public web traffic only from Cloudflare/LANs
  --doctor                  check and optionally repair CrowdSec
  --boot-trace [FILE]       save a read-only startup diagnostic report
  --backup                  create a backup archive now (for a transfer or a
                            fresh restore point)
  --restore [FILE]          restore data from a backup archive (migration or recovery);
                            without FILE every archive found in the backup dir,
                            /tmp, and the current directory is offered; FILE may
                            also be a directory, a glob, or any renamed archive
  --uninstall               back up and uninstall NPMplus
  --uninstall --no-backup   uninstall only when no final backup is possible
  --help                    show this help
EOF
}

show_main_menu() {
	local choice
	say "NPMplus setup and maintenance"
	if [[ -s "$COMPOSE_FILE" ]]; then
		cat <<'EOF'
  1) Safe update (recommended)
  2) Check or repair CrowdSec
  3) Create a startup/reboot diagnostic report
  4) Reconfigure installation (advanced)
  5) Create a backup now (for a transfer or a fresh restore point)
  6) Restore a backup from an archive
  7) Uninstall
  8) Exit
EOF
		choice=$(ask "Select an option" "1")
		case $choice in
			1) set -- --update ;;
			2) set -- --doctor ;;
			3) set -- --boot-trace ;;
			4) set -- --install ;;
			5) set -- --backup ;;
			6) set -- --restore ;;
			7) set -- --uninstall ;;
			8) exit 0 ;;
			*) echo "invalid selection: $choice" >&2; exit 2 ;;
		esac
	else
		cat <<'EOF'
  1) Install NPMplus (recommended)
  2) Check CrowdSec
  3) Create a startup/reboot diagnostic report
  4) Restore a backup onto this machine (after installing)
  5) Exit
EOF
		choice=$(ask "Select an option" "1")
		case $choice in
			1) set -- --install ;;
			2) set -- --doctor ;;
			3) set -- --boot-trace ;;
			4) set -- --restore ;;
			5) exit 0 ;;
			*) echo "invalid selection: $choice" >&2; exit 2 ;;
		esac
	fi
	MENU_ACTION=("$@")
}

# Human operators get one simple menu. Piped/non-interactive installs retain the
# historical no-argument behavior so automation and unattended tests do not
# consume one of the installer answers as a menu choice.
MENU_ACTION=()
if [[ $# -eq 0 && -t 0 ]]; then
	show_main_menu
	set -- "${MENU_ACTION[@]}"
fi

case "${1:-}" in
	--install)
		shift
		[[ $# -eq 0 ]] || { echo "--install does not accept another option" >&2; exit 2; }
		;;
	--doctor)
		shift
		[[ $# -eq 0 ]] || { echo "--doctor does not accept another option" >&2; exit 2; }
		run_crowdsec_doctor
		exit $?
		;;
	--boot-trace)
		shift
		[[ $# -le 1 ]] || { echo "--boot-trace accepts at most one output file" >&2; exit 2; }
		run_boot_trace "${1:-}"
		exit $?
		;;
	--backup)
		shift
		[[ $# -eq 0 ]] || { echo "--backup does not accept another option" >&2; exit 2; }
		run_backup
		exit $?
		;;
	--restore)
		shift
		[[ $# -le 1 ]] || { echo "--restore accepts at most one backup file" >&2; exit 2; }
		run_restore "${1:-}"
		exit $?
		;;
	--help|-h)
		show_usage
		exit 0
		;;
	--update|--uninstall|"")
		;;
	*)
		echo "unknown option: $1" >&2
		show_usage >&2
		exit 2
		;;
esac

# Existing installs preserve these security choices during an ordinary update.
# Operators can opt in explicitly without rebuilding the stack interactively;
# flags are carried through the transactional safe-update wrapper via env.
ENABLE_APPSEC_ON_UPDATE="${NPMPLUS_ENABLE_APPSEC_ON_UPDATE:-false}"
ENABLE_CRS_ON_UPDATE="${NPMPLUS_ENABLE_CRS_ON_UPDATE:-false}"
ENABLE_ANUBIS_CATCHALL_ON_UPDATE="${NPMPLUS_ENABLE_ANUBIS_CATCHALL_ON_UPDATE:-false}"
ENABLE_STRICT_BOOT_ON_UPDATE="${NPMPLUS_ENABLE_STRICT_BOOT_ON_UPDATE:-false}"
ENABLE_CF_ORIGIN_LOCK_ON_UPDATE="${NPMPLUS_ENABLE_CF_ORIGIN_LOCK_ON_UPDATE:-false}"
if [[ "${1:-}" == "--update" ]]; then
	for update_option in "${@:2}"; do
		case "$update_option" in
			--enable-appsec) ENABLE_APPSEC_ON_UPDATE="true" ;;
			--enable-crs) ENABLE_CRS_ON_UPDATE="true"; ENABLE_APPSEC_ON_UPDATE="true" ;;
			--enable-anubis-catchall) ENABLE_ANUBIS_CATCHALL_ON_UPDATE="true" ;;
			--enable-strict-boot) ENABLE_STRICT_BOOT_ON_UPDATE="true" ;;
			--enable-cloudflare-origin-lock) ENABLE_CF_ORIGIN_LOCK_ON_UPDATE="true" ;;
			*) echo "unknown update option: $update_option" >&2; exit 1 ;;
		esac
	done

elif [[ "${1:-}" == "--uninstall" ]]; then
	if [[ $# -gt 2 || ( -n "${2:-}" && "${2}" != "--no-backup" ) ]]; then
		echo "unknown uninstall option: ${2:-}" >&2
		exit 1
	fi
elif [[ -n "${2:-}" ]]; then
	echo "${2} is only valid with --update" >&2
	exit 1
fi

# --uninstall is deliberately handled before dependency installation, network
# access and docker service changes. Removing an installation must never install
# Docker/curl or rewrite host configuration first.
if [[ "${1:-}" == "--uninstall" ]]; then
	if [[ "${2:-}" != "--no-backup" ]]; then
		if [[ -x /usr/local/bin/npmplus-backup ]]; then
			say "taking one final backup first (kept in /var/backups/npmplus)"
			/usr/local/bin/npmplus-backup || {
				echo "backup failed - uninstall aborted; fix the backup or explicitly use --no-backup" >&2
				exit 1
			}
		elif [[ -d "$DATA_DIR" ]]; then
			echo "backup helper is missing - uninstall aborted; restore the helper or explicitly use --no-backup" >&2
			exit 1
		fi
	fi
	echo "this removes ALL npmplus containers and data (certs, database,"
	echo "crowdsec state) and the crons this script installed. Shared images and"
	echo "unrelated Docker/system packages are left alone."
	read -r -p "type 'uninstall' to confirm: " answer || true
	[[ "${answer:-}" == "uninstall" ]] || { echo "aborted - nothing removed" >&2; exit 1; }
	remove_strict_boot_protection
	remove_cloudflare_origin_lock
	remove_crs_control

	if [[ -s "$COMPOSE_FILE" ]] && command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
		say "stopping and removing containers"
		docker compose -f "$COMPOSE_FILE" down --remove-orphans || true
	elif command -v docker >/dev/null; then
		say "no usable compose file - removing stray containers by name"
		for c in npmplus crowdsec npmplus-anubis npmplus-caddy; do
			docker rm -f "$c" >/dev/null 2>&1 || true
		done
	fi

	say "removing NPMplus data and tooling"
	rm -rf -- "$DATA_DIR" "$CROWDSEC_DIR" /opt/anubis-data /opt/anubis.yaml
	rm -f /etc/cron.d/npmplus-safe-update /etc/cron.d/npmplus-backup \
		/etc/cron.d/npmplus-crowdsec-heal /etc/cron.d/anubis-honeypot /etc/cron.d/npmplus-collect-enforcement /etc/cron.d/npmplus-collect-anubis
	rm -f /usr/local/bin/npmplus-collect-anubis /usr/local/bin/npmplus-collect-enforcement /usr/local/bin/npmplus-safe-update /usr/local/bin/npmplus-backup \
		/usr/local/bin/npmplus-crowdsec-heal /usr/local/bin/anubis-honeypot-ban \
		/usr/local/sbin/npmplus-wait-for-dns /usr/local/sbin/npmplus-wait-for-crowdsec-lapi \
		/usr/local/sbin/npmplus-start-protected /usr/local/sbin/npmplus-cloudflare-origin-lock \
		/usr/local/sbin/npmplus-boot-guard
	rm -f /var/log/npmplus-update.log /var/log/npmplus-backup.log /var/log/npmplus-crowdsec-heal.log
	remove_admin_lan_proxy

	# Remove only the drop-in owned by this script. Other Docker overrides belong
	# to the operator and must survive an NPMplus uninstall.
	rm -f /etc/systemd/system/docker.service.d/10-wait-for-dns.conf
	rmdir /etc/systemd/system/docker.service.d >/dev/null 2>&1 || true
	rm -f /etc/systemd/system/crowdsec-firewall-bouncer.service.d/10-npmplus-container-lapi.conf
	rmdir /etc/systemd/system/crowdsec-firewall-bouncer.service.d >/dev/null 2>&1 || true
	command -v systemctl >/dev/null && systemctl daemon-reload >/dev/null 2>&1 || true

	# Only remove a firewall bouncer that this script recorded as installed by it.
	if [[ -f /var/lib/npmplus/installed-firewall-bouncer ]]; then
		apt-get remove -y crowdsec-firewall-bouncer >/dev/null 2>&1 || true
		rm -f /var/lib/npmplus/installed-firewall-bouncer
		rmdir /var/lib/npmplus >/dev/null 2>&1 || true
	fi
	rm -f /var/lib/npmplus/strict-boot-protection /var/lib/npmplus/cloudflare-origin-lock \
		/var/lib/npmplus/cloudflare-ips-v4 /var/lib/npmplus/cloudflare-ips-v6

	if [[ -d /var/backups/npmplus ]]; then
		say "uninstalled - backups kept in /var/backups/npmplus (delete manually if unwanted)"
	else
		say "uninstalled"
	fi
	echo "container images, unrelated packages and ufw rules were left untouched"
	exit 0
fi

fetch() { # fetch <url> [curl args] -> stdout, retries to survive network blips
	local i
	for i in 1 2 3 4 5; do
		curl -sSfL --connect-timeout 10 --max-time 60 "$@" && return 0
		[[ $i -eq 5 ]] || sleep $((i * 2))
	done
	echo "giving up on: $*" >&2
	return 1
}

run_verified_script() { # url sha256: download, verify, then execute
	local url="$1" expected="$2" tmp
	tmp=$(mktemp)
	if ! fetch "$url" -o "$tmp" || ! printf '%s  %s\n' "$expected" "$tmp" | sha256sum -c -; then
		rm -f "$tmp"
		echo "refusing to execute an unverified installer from $url" >&2
		return 1
	fi
	if ! bash "$tmp"; then
		rm -f "$tmp"
		return 1
	fi
	rm -f "$tmp"
}

# CrowdSec's packagecloud repo does not publish every Debian/Ubuntu codename
# this installer supports (trixie is absent while its packages are built for
# the previous stable suite). The packagecloud setup script honours a preset
# `dist`, so detect the codename and fall back to the last published suite
# when this one is missing. Without this, apt update aborts with
# "does not have a Release file" on the unsupported codename.
crowdsec_repo_distro() { # packagecloud distro directory for this system
	local distro_dir
	# shellcheck disable=SC1091
	distro_dir=$(. /etc/os-release 2>/dev/null; echo "${ID:-debian}")
	[[ "$distro_dir" == "debian" || "$distro_dir" == "ubuntu" || "$distro_dir" == "raspbian" ]] || distro_dir="debian"
	echo "$distro_dir"
}

crowdsec_repo_suite() {
	local dists_base="${PACKAGECLOUD_INSTALL_URL#*install/repositories/}"
	dists_base="${dists_base%/*}" # crowdsec/crowdsec
	local codename fallback distro_dir
	suite_published() { # single probe, no retry loop: 404 must fail fast and stay silent
		curl -sfL --connect-timeout 10 --max-time 30 -o /dev/null \
			"https://packagecloud.io/${dists_base}/${distro_dir}/dists/${1}/Release" 2>/dev/null
	}
	distro_dir=$(crowdsec_repo_distro)
	# shellcheck disable=SC1091
	codename=$(. /etc/os-release 2>/dev/null; echo "${VERSION_CODENAME:-}")
	[[ -n "$codename" ]] || codename=$(lsb_release -cs 2>/dev/null || true)
	if [[ -n "$codename" ]] && suite_published "$codename"; then
		echo "$codename"
		return 0
	fi
	# fall back to the newest published suite of the same distribution; verify before using it
	if [[ "$distro_dir" == "debian" ]]; then
		for fallback in bookworm bullseye; do
			if suite_published "$fallback"; then
				echo "$fallback"
				return 0
			fi
		done
	else
		for fallback in noble jammy focal; do
			if suite_published "$fallback"; then
				echo "$fallback"
				return 0
			fi
		done
	fi
	return 1
}

# repair a crowdsec sources entry that points at an unpublished suite
# (e.g. trixie). packagecloud writes the path with a trailing slash
# ('.../debian/ trixie main'), so the pattern must tolerate both forms.
repair_crowdsec_sources_suite() { # repair_crowdsec_sources_suite SUITE
	local suite="$1" list=/etc/apt/sources.list.d/crowdsec_crowdsec.list
	[[ -s "$list" ]] || return 0
	sed -i -E "s|(debian/? )[a-z-]+ main|\1${suite} main|g" "$list"
}

yaml_quote() { # quote YAML and escape $ so compose preserves it literally
	local value=${1//\$/\$\$}
	value=${value//\'/\'\'}
	printf "'%s'" "$value"
}

scrub_bootstrap_admin_credentials() {
	[[ -s "$COMPOSE_FILE" ]] || return 0
	local tmp
	tmp=$(mktemp "${COMPOSE_FILE}.XXXXXX")
	awk '
		/NPMPLUS_BOOTSTRAP_ADMIN_(MOUNT|ENV|SECRET)_BEGIN/ { skip=1; next }
		skip && /NPMPLUS_BOOTSTRAP_ADMIN_(MOUNT|ENV|SECRET)_END/ { skip=0; next }
		skip { next }
		$0 == "  npmplus:" { in_npmplus=1 }
		in_npmplus && $0 ~ /^  [^ ]/ && $0 != "  npmplus:" { in_npmplus=0 }
		in_npmplus && ($0 ~ /INITIAL_ADMIN_EMAIL=/ || $0 ~ /INITIAL_ADMIN_PASSWORD=/ || $0 ~ /INITIAL_ADMIN_PASSWORD_FILE=/) { next }
		{ print }
	' "$COMPOSE_FILE" >"$tmp"
	chmod 600 "$tmp"
	chown root:root "$tmp"
	mv -f "$tmp" "$COMPOSE_FILE"
}

erase_bootstrap_admin_secret() {
	if [[ -e "$ADMIN_SECRET_FILE" ]]; then
		# Truncate first so an already-mounted Docker secret loses the value too.
		: >"$ADMIN_SECRET_FILE"
		chmod 600 "$ADMIN_SECRET_FILE"
		rm -f "$ADMIN_SECRET_FILE"
	fi
}

npmplus_uses_bootstrap_secret_mount() {
	grep -Fxq "$ADMIN_SECRET_FILE" <<< "$(	docker inspect --format '{{range .Mounts}}{{println .Source}}{{end}}' npmplus 2>/dev/null)"
}

wait_for_npmplus_healthy() {
	local reason="$1" health="" _
	for _ in $(seq 1 180); do
		health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' npmplus 2>/dev/null || true)
		[[ "$health" == "healthy" ]] && return 0
		sleep 1
	done
	docker logs --tail 100 npmplus >&2 || true
	echo "npmplus did not become healthy after $reason (last state: ${health:-missing})" >&2
	return 1
}

run_host_detection_pass() {
	# Upgrade-time per-host detection pass: classify active proxy hosts from the
	# recent access log and exempt only clearly-API-only hosts from the AppSec
	# challenge (report is advisory). It must not run inside the restart warm-up
	# window, so the gate requires healthy + API 200 on three CONSECUTIVE
	# polls, never on a single lucky 200. Advisory by design: a failure here
	# never fails an otherwise healthy update.
	local stable=0 health="" code="" _
	local report=/var/log/npmplus-upgrade-report.txt
	for _ in $(seq 1 60); do
		health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' npmplus 2>/dev/null || true)
		code=$(docker exec npmplus curl -fkSs -o /dev/null -w '%{http_code}' --connect-timeout 5 --max-time 10 https://127.0.0.1:81/api 2>/dev/null || echo 000)
		if [[ "$health" == "healthy" && "$code" == "200" ]]; then
			stable=$((stable + 1))
		else
			stable=0
		fi
		[[ $stable -ge 3 ]] && break
		sleep 5
	done
	if [[ $stable -lt 3 ]]; then
		say "WARNING: host detection pass skipped - the app did not hold healthy+200 across three consecutive polls (warm-up window); re-run later: docker exec npmplus node /usr/local/bin/npmplus-host-detection.mjs --apply"
		return 0
	fi
	docker exec npmplus node /usr/local/bin/npmplus-host-detection.mjs --apply 2>&1 | tee "$report" \
		|| say "WARNING: host detection pass reported a failure (update itself unaffected; see $report)"
	say "host detection report: $report"
}

recreate_npmplus_without_bootstrap_secret() {
	if grep -Fq "$ADMIN_SECRET_FILE" "$COMPOSE_FILE"; then
		echo "refusing to recreate npmplus while compose still references the bootstrap secret" >&2
		return 1
	fi
	docker compose -f "$COMPOSE_FILE" up -d --no-deps --force-recreate npmplus
	wait_for_npmplus_healthy "removing the one-time administrator secret mount" || return 1
	if npmplus_uses_bootstrap_secret_mount; then
		echo "npmplus still retains the one-time administrator secret mount after recreation" >&2
		return 1
	fi
}

finalize_admin_bootstrap() {
	local ready=false response="" _
	for _ in $(seq 1 300); do
		response=$(curl -fkSs --connect-timeout 2 --max-time 5 https://127.0.0.1:81/api 2>/dev/null || true)
		if grep -qE '"status"[[:space:]]*:[[:space:]]*"OK"' <<<"$response" && \
			grep -qE '"setup"[[:space:]]*:[[:space:]]*true' <<<"$response"; then
			ready=true
			break
		fi
		sleep 1
	done
	if [[ "$ready" != "true" ]]; then
		echo "initial administrator was not confirmed; the root-only bootstrap secret remains at $ADMIN_SECRET_FILE" >&2
		return 1
	fi
	say "removing one-time administrator bootstrap credentials"
	scrub_bootstrap_admin_credentials
	# Docker stores bind mounts in the container object. Recreate from the
	# sanitized Compose file before deleting the /run source, otherwise the old
	# container cannot start after a reboot when tmpfs-backed /run is empty.
	recreate_npmplus_without_bootstrap_secret || {
		if npmplus_uses_bootstrap_secret_mount; then
			echo "the root-only bootstrap secret was retained because the old container still requires it" >&2
		else
			erase_bootstrap_admin_secret
			echo "the one-time bootstrap secret was removed; inspect npmplus health before retrying" >&2
		fi
		return 1
	}
	erase_bootstrap_admin_secret
}

pin_image() { # mutable channel -> immutable local platform repo digest
	local channel="$1" repository short_repository docker_repository candidate digest=""
	printf 'Pulling and pinning %s\n' "$channel" >&2
	docker pull "$channel" >&2 || {
		echo "could not pull $channel" >&2
		return 1
	}
	repository=${channel%:*}
	short_repository=${repository#docker.io/}
	docker_repository=${short_repository#library/}
	while IFS= read -r candidate; do
		candidate=${candidate%$'\r'}
		case "${candidate%@*}" in
			"$repository" | "$short_repository" | "$docker_repository")
				digest="$candidate"
				break
				;;
		esac
	done < <(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$channel")
	[[ "$digest" =~ @sha256:[0-9a-f]{64}$ ]] || {
		echo "could not resolve an immutable digest for $channel" >&2
		return 1
	}
	# Keep the channel tag before the digest. NPMplus and Caddy deliberately use
	# different tags in the same repository, so dropping it makes their pinned
	# references indistinguishable during a later update.
	printf '%s@%s\n' "$channel" "${digest#*@}"
}

set_compose_service_image() { # set_compose_service_image <service> <image-ref>
	local service="$1" image_ref="$2" tmp
	tmp=$(mktemp "${COMPOSE_FILE}.XXXXXX")
	if ! awk -v service="$service" -v image_ref="$image_ref" '
		$0 == "  " service ":" { in_service=1 }
		in_service && $0 ~ /^  [^ ]/ && $0 != "  " service ":" { in_service=0 }
		in_service && $0 ~ /^    image:/ {
			print "    image: " image_ref
			replaced=1
			next
		}
		{ print }
		END { if (!replaced) exit 1 }
	' "$COMPOSE_FILE" >"$tmp"; then
		rm -f "$tmp"
		echo "could not update image for Compose service $service" >&2
		return 1
	fi
	chmod --reference="$COMPOSE_FILE" "$tmp"
	mv "$tmp" "$COMPOSE_FILE"
}

harden_auxiliary_service() { # harden_auxiliary_service <service> <crowdsec|anubis|caddy>
	local service="$1" kind="$2" tmp
	# Installer-managed services get a complete, tested profile. If an operator
	# already supplied any custom hardening keys, preserve their policy instead of
	# creating duplicate YAML keys or silently changing it.
	if awk -v service="$service" '
		$0 == "  " service ":" { in_service=1 }
		in_service && $0 ~ /^  [^ ]/ && $0 != "  " service ":" { in_service=0 }
		in_service && /NPMPLUS_AUX_HARDENING_BEGIN/ { found=1 }
		END { exit !found }
	' "$COMPOSE_FILE"; then
		return 0
	fi
	if awk -v service="$service" '
		$0 == "  " service ":" { in_service=1; found_service=1 }
		in_service && $0 ~ /^  [^ ]/ && $0 != "  " service ":" { in_service=0 }
		in_service && $0 ~ /^    (read_only|cap_drop|security_opt|healthcheck):/ { custom=1 }
		END { exit !(found_service && custom) }
	' "$COMPOSE_FILE"; then
		say "preserving operator-defined security settings for $service"
		return 0
	fi
	tmp=$(mktemp "${COMPOSE_FILE}.XXXXXX")
	if ! awk -v service="$service" -v kind="$kind" '
		$0 == "  " service ":" { in_service=1 }
		in_service && $0 ~ /^  [^ ]/ && $0 != "  " service ":" { in_service=0 }
		{ print }
		in_service && $0 ~ /^    pull_policy:/ {
			print "    # NPMPLUS_AUX_HARDENING_BEGIN"
			print "    read_only: true"
			print "    cap_drop:"
			print "      - ALL"
			if (kind == "caddy") {
				print "    cap_add:"
				print "      - NET_BIND_SERVICE"
			}
			print "    security_opt:"
			print "      - no-new-privileges=true"
			print "    tmpfs:"
			if (kind == "crowdsec") print "      - /tmp:rw,noexec,nosuid,nodev,size=64m"
			else if (kind == "anubis") print "      - /tmp:rw,noexec,nosuid,nodev,size=32m"
			else print "      - /tmp:rw,noexec,nosuid,nodev,size=16m"
			print "    healthcheck:"
			if (kind == "crowdsec") print "      test: [\"CMD\", \"cscli\", \"lapi\", \"status\"]"
			else if (kind == "anubis") print "      test: [\"CMD\", \"/ko-app/anubis\", \"-healthcheck\"]"
			else print "      test: [\"CMD\", \"nc\", \"-z\", \"127.0.0.1\", \"80\"]"
			print "      interval: 30s"
			if (kind == "caddy") print "      timeout: 5s"
			else print "      timeout: 10s"
			if (kind == "caddy") print "      retries: 3"
			else print "      retries: 5"
			if (kind == "crowdsec") print "      start_period: 120s"
			else if (kind == "anubis") print "      start_period: 30s"
			else print "      start_period: 10s"
			print "    # NPMPLUS_AUX_HARDENING_END"
			inserted=1
		}
		END { if (!inserted) exit 1 }
	' "$COMPOSE_FILE" >"$tmp"; then
		rm -f "$tmp"
		echo "could not add the security profile to Compose service $service" >&2
		return 1
	fi
	chmod --reference="$COMPOSE_FILE" "$tmp"
	mv "$tmp" "$COMPOSE_FILE"
}

ensure_crowdsec_metrics_port() {
	local service="crowdsec" port_mapping="127.0.0.1:6060:6060" tmp
	if awk -v service="$service" '
		$0 == "  " service ":" { in_service=1 }
		in_service && $0 ~ /^  [^ ]/ && $0 != "  " service ":" { in_service=0 }
		in_service && index($0, "6060:6060") { found=1 }
		END { exit !found }
	' "$COMPOSE_FILE"; then
		return 0
	fi
	tmp=$(mktemp "${COMPOSE_FILE}.XXXXXX")
	if ! awk -v service="$service" -v port_mapping="$port_mapping" '
		$0 == "  " service ":" { in_service=1 }
		in_service && $0 ~ /^  [^ ]/ && $0 != "  " service ":" { in_service=0 }
		{ print }
		in_service && $0 == "    ports:" {
			print "      - \"" port_mapping "\""
			added=1
		}
		END { if (!added) exit 1 }
	' "$COMPOSE_FILE" >"$tmp"; then
		rm -f "$tmp"
		echo "could not add private metrics port to Compose service $service" >&2
		return 1
	fi
	chmod --reference="$COMPOSE_FILE" "$tmp"
	mv "$tmp" "$COMPOSE_FILE"
}

converge_bouncer_fail_closed_defaults() {
	# The 2026-12-24 boundary reversal made dropping unreadable request bodies
	# the rigid fail-closed default, but v2.17.1-mangyan1.rc.1 seeded the conf
	# with the pass-through default and only fresh installs get the new seed.
	# The safe-update wrapper never reaches the deploy section below, so the
	# update flow must converge existing installs itself (eval VM, 2026-12-25).
	local conf="$DATA_DIR/crowdsec/crowdsec.conf"
	[[ -s "$conf" ]] || return 0
	if ! grep -q '^APPSEC_DROP_UNREADABLE_BODY=' "$conf"; then
		printf 'APPSEC_DROP_UNREADABLE_BODY=true\n' >>"$conf"
		say "added fail-closed unreadable-body default to the bouncer config"
	elif grep -q '^APPSEC_DROP_UNREADABLE_BODY=false' "$conf"; then
		say "converging the legacy unreadable-body default to fail-closed"
		sed -i "s|^APPSEC_DROP_UNREADABLE_BODY=false|APPSEC_DROP_UNREADABLE_BODY=true|" "$conf"
		# the bouncer reads this env file at container start; make the change
		# effective even when this update does not recreate the container
		docker restart npmplus >/dev/null 2>&1 || true
	fi
}

normalize_crowdsec_appsec_acquisition() {
	local acquisition="$CROWDSEC_DIR/conf/acquis.d/npmplus.yaml"
	[[ -s "$acquisition" ]] || return 0
	# CrowdSec still accepts the old singular key, but documents it as
	# deprecated. Migrate installer-managed legacy acquisitions in place.
	if grep -qE '^appsec_config:[[:space:]]*' "$acquisition"; then
		sed -i -E 's|^appsec_config:[[:space:]]*(.+)$|appsec_configs:\n  - \1|' "$acquisition"
		say "migrated CrowdSec AppSec acquisition to current list syntax"
	fi
}

enable_crowdsec_appsec() {
	local acquisition="$CROWDSEC_DIR/conf/acquis.d/npmplus.yaml"
	local bouncer_conf="$DATA_DIR/crowdsec/crowdsec.conf"
	local api_url appsec_url

	[[ -s "$acquisition" ]] || { echo "CrowdSec acquisition config is missing: $acquisition" >&2; return 1; }
	[[ -s "$bouncer_conf" ]] || { echo "CrowdSec bouncer config is missing: $bouncer_conf" >&2; return 1; }

	# Keep the log acquisition document untouched and append the installer-owned
	# AppSec listener only when it is not already present.
	if ! grep -qE '^source:[[:space:]]*appsec[[:space:]]*$' "$acquisition"; then
		printf '\n' >>"$acquisition"
		cat >>"$acquisition" <<'EOF'
---
listen_addr: 0.0.0.0:7422
appsec_configs:
  - crowdsecurity/appsec-default
name: appsec
source: appsec
labels:
  type: appsec
EOF
	fi
	normalize_crowdsec_appsec_acquisition

	# Reuse the bouncer's known-good LAPI host so this works for both bridge and
	# host networking without guessing from the Compose layout.
	api_url=$(sed -n 's/^API_URL=//p' "$bouncer_conf" | head -1)
	case "$api_url" in
		http://*:8080) appsec_url="${api_url%:8080}:7422" ;;
		*) echo "cannot derive AppSec endpoint from CrowdSec API_URL" >&2; return 1 ;;
	esac
	if grep -q '^APPSEC_URL=' "$bouncer_conf"; then
		sed -i "s|^APPSEC_URL=.*|APPSEC_URL=$appsec_url|" "$bouncer_conf"
	else
		printf 'APPSEC_URL=%s\n' "$appsec_url" >>"$bouncer_conf"
	fi
	# AppSec must fail closed; the lua bouncer's own default is passthrough,
	# which silently drops WAF inspection when the appsec component is down.
	# An explicit passthrough is an operator decision and stays untouched.
	if grep -q '^APPSEC_FAILURE_ACTION=$' "$bouncer_conf"; then
		sed -i 's|^APPSEC_FAILURE_ACTION=.*|APPSEC_FAILURE_ACTION=deny|' "$bouncer_conf"
	fi
	chmod 600 "$bouncer_conf"
	say "CrowdSec AppSec enabled (default high-confidence rules)"
}

# Bot detection per docs.crowdsec.net/docs/next/appsec/bot_detection/: install
# exactly one threshold bundle (the default, balanced >= 75), keep the hub configs
# hub-managed, and ship only a small overlay of our own. The overlay pins the
# challenge master_secret, because the agent's ephemeral default invalidates
# every issued challenge cookie on each restart - which would surface to the
# operator as a burst of rejected-browser-submission alerts after every update.
enable_crowdsec_bot_challenge() {
	local acquisition="$CROWDSEC_DIR/conf/acquis.d/npmplus.yaml"
	local policy="$CROWDSEC_DIR/conf/appsec-configs/npmplus-bot-challenge-policy.yaml"
	[[ -s "$acquisition" ]] || { echo "CrowdSec acquisition config is missing: $acquisition" >&2; return 1; }
	normalize_crowdsec_appsec_acquisition
	# Idempotence lives here, not only at the call sites: an already-converged
	# machine must not pay a crowdsec restart on every monthly update.
	crowdsec_bot_challenge_configured && return 0
	# A missing appsec-config listed by the acquisition is fatal at agent start,
	# so the collection must land before the list is extended.
	if ! docker exec crowdsec test -f /etc/crowdsec/collections/appsec-bot-challenge.yaml; then
		docker exec crowdsec cscli collections install crowdsecurity/appsec-bot-challenge || {
			echo "failed to install crowdsecurity/appsec-bot-challenge (hub unreachable?) - bot challenge not enabled" >&2
			return 1
		}
	fi
	# Pick-one threshold bundle: keep the operator's choice (the merge below
	# never re-adds balanced beside it), but hub-install a switched-to bundle
	# first - a referenced-but-uninstalled appsec-config is a fatal agent
	# error, and -strict/-permissive are not dependencies of the default
	# collection (whose own install was just verified).
	local threshold
	for threshold in strict permissive; do
		grep -qxF "  - crowdsecurity/appsec-bot-challenge-scoring-$threshold" "$acquisition" || continue
		docker exec crowdsec test -f "/etc/crowdsec/appsec-configs/appsec-bot-challenge-scoring-$threshold.yaml" ||
			docker exec crowdsec cscli collections install "crowdsecurity/appsec-bot-challenge-$threshold" || {
				echo "failed to install crowdsecurity/appsec-bot-challenge-$threshold (hub unreachable?) - bot challenge not enabled" >&2
				return 1
			}
	done
	# Refuse to replace an operator-owned policy; hub-managed files stay intact.
	# Marker v2 = full docs-default exclusion set; a v1 file is installer-owned
	# and gets its marker bumped in place so the merge below adds the missing
	# exclusion configs - the master_secret line survives untouched (rewriting
	# it would invalidate every issued challenge cookie).
	if [[ -e "$policy" || -L "$policy" ]] && ! grep -qxE '# NPMPLUS_BOT_CHALLENGE_VERSION=[12]' "$policy"; then
		echo "bot challenge policy is operator-owned; review $policy before enabling" >&2
		return 1
	fi
	if [[ ! -s "$policy" ]]; then
		mkdir -p "${policy%/*}"
		local secret
		secret=$(openssl rand -hex 32 2>/dev/null) || secret=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
		write_root_file "$policy" 600 <<EOF
# NPMPLUS_BOT_CHALLENGE_VERSION=2
name: npmplus/bot-challenge-policy
default_remediation: ban
challenge:
  master_secret: "$secret"
EOF
	fi
	# Handle only the simple, installer-managed list. Refuse custom layouts
	# instead of silently changing their policy.
	# The invocation string stays distinct from the CRS merge block's; the
	# installer-recovery test extracts that one by this exact literal.
	# Capture the result explicitly: both call sites wrap this function in
	# `|| warn`, which disables set -e inside the function body - a bare
	# failing python here would fall through to the restart and the enabled
	# banner while the entries were never written.
	local merged=1
	python3 - "${acquisition}" <<'PYTHON' || merged=
import os
from pathlib import Path
import re
import sys
import tempfile

path = Path(sys.argv[1])
text = path.read_text()
lists = list(re.finditer(r"(?m)^appsec_configs:\n((?:[ 	]+[^\n]*\n)+)", text))
if len(lists) != 1:
    sys.exit("bot challenge requires one installer-managed AppSec configuration list")
match = lists[0]
items = re.findall(r"^  - ([\w/-]+)\s*$", match.group(1), re.M)
managed = ("npmplus/crs-observe", "npmplus/bot-challenge-policy")
if len(items) != len(match.group(1).splitlines()) or "crowdsecurity/appsec-default" not in items or any(not (i.startswith("crowdsecurity/") or i in managed) for i in items):
    sys.exit("custom AppSec configuration detected; review its policy before enabling the bot challenge")
lines = match.group(1).splitlines()
thresholds = (
    "  - crowdsecurity/appsec-bot-challenge-scoring-balanced",
    "  - crowdsecurity/appsec-bot-challenge-scoring-strict",
    "  - crowdsecurity/appsec-bot-challenge-scoring-permissive",
)
posture = ["  - crowdsecurity/appsec-bot-challenge-scoring"]
if not any(line in lines for line in thresholds):
    # pick-one bundle from the docs: only default to balanced when the
    # operator has not chosen one; never re-add it beside their choice.
    posture.append(thresholds[0])
posture += [
    "  - crowdsecurity/appsec-bot-challenge-exclude-search-engines",
    "  - crowdsecurity/appsec-bot-challenge-exclude-ai-crawlers",
    "  - crowdsecurity/appsec-bot-challenge-exclude-google-ads",
    "  - crowdsecurity/appsec-bot-challenge-exclude-wikimedia-citation",
    "  - crowdsecurity/appsec-bot-challenge-exclude-social",
    "  - crowdsecurity/appsec-bot-challenge-exclude-monitoring",
    "  - crowdsecurity/appsec-bot-challenge-exclude-crawler-files",
    "  - crowdsecurity/appsec-bot-challenge-exclude-static",
    "  - crowdsecurity/appsec-bot-challenge-exclude-feeds",
    "  - crowdsecurity/appsec-bot-challenge-exclude-webhooks",
    "  - crowdsecurity/appsec-bot-challenge-exclude-api",
    "  - npmplus/bot-challenge-policy",
]
missing = [line for line in posture if line not in lines]
if missing:
    lines.extend(missing)
    replacement = "appsec_configs:\n" + "\n".join(lines) + "\n"
    fd, temporary = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w") as output:
            output.write(text[:match.start()] + replacement + text[match.end():])
        os.chmod(temporary, path.stat().st_mode & 0o777)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
PYTHON
	[[ -n "$merged" ]] || {
		echo "bot challenge entries not merged: $acquisition holds an operator-customized AppSec list - fold the docs bot-detection posture lines into it, then rerun --update" >&2
		return 1
	}
	# Version marker moves only once the new posture is actually merged, so a
	# refusal leaves the machine visibly v1 and every later run retries.
	if grep -qx '# NPMPLUS_BOT_CHALLENGE_VERSION=1' "$policy"; then
		sed -i 's/^# NPMPLUS_BOT_CHALLENGE_VERSION=1$/# NPMPLUS_BOT_CHALLENGE_VERSION=2/' "$policy"
	fi
	docker exec crowdsec crowdsec -t -c /etc/crowdsec/config.yaml || {
		echo "crowdsec configuration test failed after bot-challenge changes" >&2
		return 1
	}
	# Anchor the readiness grep at the restart: a fixed 5m window can still match
	# the previous boot's line and declare victory while the new agent never
	# initialized (or crash-looped).
	local restart_ts
	restart_ts=$(date +%s)
	docker compose -f "$COMPOSE_FILE" restart crowdsec
	# The docs' own verification step doubles as the readiness gate: the challenge
	# runtime initializes after the health endpoint flips green, and only the
	# post-restart agent can log the line. Installing completes only once the
	# bouncer's AppSec path is actually serving, never mid-fail-closed window.
	local verified=
	for _ in $(seq 1 45); do
		grep -q "WAF challenge runtime initialized" < <(docker logs crowdsec --since "$restart_ts" 2>&1) && { verified=1; break; }
		sleep 2
	done
	[[ -n "$verified" ]] || {
		echo "bot challenge verification failed: crowdsec never logged 'WAF challenge runtime initialized' - inspect: docker logs crowdsec" >&2
		return 1
	}
	local health=starting
	for _ in $(seq 1 30); do
		health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' crowdsec 2>/dev/null || true)
		[[ "$health" == "healthy" || "$health" == "none" ]] && break
		sleep 2
	done
	[[ "$health" == "healthy" || "$health" == "none" ]] || {
		echo "crowdsec did not return to health after enabling the bot challenge" >&2
		return 1
	}
	say "crowdsec bot challenge enabled (balanced threshold, good-bot and path exclusions)"
}

crowdsec_bot_challenge_configured() {
	[[ -s "$CROWDSEC_DIR/conf/appsec-configs/npmplus-bot-challenge-policy.yaml" ]] &&
		grep -qx '# NPMPLUS_BOT_CHALLENGE_VERSION=2' "$CROWDSEC_DIR/conf/appsec-configs/npmplus-bot-challenge-policy.yaml" &&
		grep -qxE '  - crowdsecurity/appsec-bot-challenge-scoring-(balanced|strict|permissive)' "$CROWDSEC_DIR/conf/acquis.d/npmplus.yaml" 2>/dev/null &&
		grep -qxF '  - crowdsecurity/appsec-bot-challenge-exclude-crawler-files' "$CROWDSEC_DIR/conf/acquis.d/npmplus.yaml" 2>/dev/null &&
		grep -qx '  - npmplus/bot-challenge-policy' "$CROWDSEC_DIR/conf/acquis.d/npmplus.yaml" 2>/dev/null
}

crowdsec_crs_observation_configured() {
	[[ -s "$CROWDSEC_DIR/conf/appsec-configs/npmplus-crs-observe.yaml" ]] &&
		grep -qx '# NPMPLUS_CRS_OBSERVE_VERSION=1' "$CROWDSEC_DIR/conf/appsec-configs/npmplus-crs-observe.yaml" &&
		grep -qx '# NPMPLUS_CRS_MODE=observe' "$DATA_DIR/crowdsec/crowdsec.conf" 2>/dev/null &&
		grep -qx '  - npmplus/crs-observe' "$CROWDSEC_DIR/conf/acquis.d/npmplus.yaml" 2>/dev/null
}

enable_crowdsec_crs_observation() {
	local control="${1:-cli}"
	local policy="$CROWDSEC_DIR/conf/appsec-configs/npmplus-crs-observe.yaml"
	local acquisition="$CROWDSEC_DIR/conf/acquis.d/npmplus.yaml"
	local bouncer_conf="$DATA_DIR/crowdsec/crowdsec.conf"
	# Refuse to replace an operator-owned policy. Hub-managed files stay intact.
	if [[ -e "$policy" || -L "$policy" ]] && ! grep -qx '# NPMPLUS_CRS_OBSERVE_VERSION=1' "$policy"; then
		echo "CRS policy is operator-owned; review $policy before enabling observation" >&2
		return 1
	fi
	# Install the rule package alone. The CRS collection also installs a scenario
	# that can ban repeated detections, which is not this observation policy.
	if [[ "$control" == "control" ]]; then
		# Bound the process inside the container too: timing out a Docker client
		# alone can leave its exec process writing after rollback has started.
		docker exec crowdsec timeout -s KILL 60 cscli appsec-rules install crowdsecurity/crs
	else
		docker exec crowdsec cscli appsec-rules install crowdsecurity/crs
	fi
	mkdir -p "${policy%/*}"
	write_root_file "$policy" 644 <<'EOF'
# NPMPLUS_CRS_OBSERVE_VERSION=1
name: npmplus/crs-observe
default_remediation: ban
outofband_rules:
  - crowdsecurity/crs
on_match:
  - filter: 'IsOutBand == true && any(evt.Appsec.MatchedRules, { int(#.id) >= 900000 && int(#.id) < 1000000 })'
    apply:
      - SetRemediation("allow")
      # Keep native alerts, but do not feed CRS matches into ban scenarios.
      - CancelEvent()
      - SendAlert()
EOF
	# Handle only our simple, installer-managed list. Refuse custom layouts instead
	# of silently changing their policy. Append once and retain the blocking config.
	python3 - "$acquisition" <<'PYTHON'
import os
from pathlib import Path
import re
import sys
import tempfile

path = Path(sys.argv[1])
text = path.read_text()
lists = list(re.finditer(r"(?m)^appsec_configs:\n((?:[ \t]+[^\n]*\n)+)", text))
if len(lists) != 1:
    sys.exit("CRS observation requires one installer-managed AppSec configuration list")
match = lists[0]
items = re.findall(r"^  - ([\w/-]+)\s*$", match.group(1), re.M)
if len(items) != len(match.group(1).splitlines()) or "crowdsecurity/appsec-default" not in items or any(not (i.startswith("crowdsecurity/") or i in ("npmplus/crs-observe", "npmplus/bot-challenge-policy")) for i in items):
    sys.exit("custom AppSec configuration detected; review its policy before enabling CRS")
lines = match.group(1).splitlines()
if "  - npmplus/crs-observe" not in lines:
    lines.insert(lines.index("  - crowdsecurity/appsec-default") + 1, "  - npmplus/crs-observe")
replacement = "appsec_configs:\n" + "\n".join(lines) + "\n"
fd, temporary = tempfile.mkstemp(dir=path.parent)
try:
    with os.fdopen(fd, "w") as output:
        output.write(text[:match.start()] + replacement + text[match.end():])
    os.chmod(temporary, path.stat().st_mode & 0o777)
    os.replace(temporary, path)
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)
PYTHON
	if [[ "$control" == "control" ]]; then
		docker exec crowdsec timeout -s KILL 30 crowdsec -t -c /etc/crowdsec/config.yaml
	else
		docker exec crowdsec crowdsec -t -c /etc/crowdsec/config.yaml
	fi
	if [[ "$control" == "control" ]]; then
		# The web helper never reads Compose or executes scripts from /data.
		docker restart crowdsec
		return
	fi
	docker compose -f "$COMPOSE_FILE" restart crowdsec
	# A non-secret installer choice, deliberately separate from observed live hits.
	# The safe updater snapshots this file alongside the CrowdSec rules/database.
	sed -i '/^# NPMPLUS_CRS_MODE=/d' "$bouncer_conf"
	printf '\n# NPMPLUS_CRS_MODE=observe\n' >>"$bouncer_conf"
	say "CRS observation configured; high-confidence in-band blocking remains enabled"
}


# A single-action Unix socket, deliberately outside the application's data mount.
# Only the root-installed helper can alter CrowdSec's private configuration.
ensure_crs_control_mount() {
	install -d -m 0755 /run/npmplus-crs-control
	python3 - "$COMPOSE_FILE" <<'PYTHON'
from pathlib import Path
import sys

path = Path(sys.argv[1])
text = path.read_text()
mount = '      - "/run/npmplus-crs-control:/run/npmplus-crs-control:ro"'
if mount not in text.splitlines():
    lines = text.splitlines()
    start = lines.index('  npmplus:')
    end = next((i for i in range(start + 1, len(lines)) if lines[i].startswith('  ') and not lines[i].startswith('   ') and not lines[i].startswith('  #')), len(lines))
    position = next((i for i in range(start + 1, end) if lines[i] == '    volumes:'), None)
    if position is None:
        sys.exit('NPMplus volumes require review before installing CRS control')
    lines.insert(position + 1, mount)
    path.write_text('\n'.join(lines) + '\n')
PYTHON
}

install_crs_control() {
	grep -q 'container_name: crowdsec' "$COMPOSE_FILE" || return 0
	ensure_crs_control_mount
	install -d -m 0755 /usr/local/lib
	install -d -m 0700 /var/lib/npmplus/crs-control
	# Capture the same reviewed policy function as the CLI, in a root-only path.
	# Never execute the installer/Compose files mounted into the web container.
	{
		printf '%s\n' '#!/bin/bash' 'set -euo pipefail' 'CROWDSEC_DIR=/opt/crowdsec' 'DATA_DIR=/opt/npmplus' 'say() { :; }'
		declare -f write_root_file enable_crowdsec_crs_observation
		printf '%s\n' 'enable_crowdsec_crs_observation control'
	} | write_root_file /usr/local/lib/npmplus-crs-enable 0700
	write_root_file /usr/local/lib/npmplus-crs-control.py 0700 <<'PYTHON'
"""Single-action host control. Requests never supply commands, paths, or policy."""
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import stat
import struct
import subprocess
import tempfile
import threading
import time
import traceback

CONF = Path('/opt/crowdsec/conf')
BOUNCER_DIR = Path('/opt/npmplus/crowdsec')
STATE = Path('/var/lib/npmplus/crs-control/state.json')
LOCK = Path('/run/lock/npmplus-maintenance.lock')
ACTION = '/usr/local/lib/npmplus-crs-enable'
SNAPSHOT = Path('/var/lib/npmplus/crs-control/snapshot')
DOCKER = '/usr/bin/docker'
ALLOWED_STATES = {'idle', 'running', 'enabled', 'failed', 'rollback-failed'}
SCORING_ENGINE = 'crowdsecurity/appsec-bot-challenge-scoring'
THRESHOLD_CONFIGS = {'balanced': 'crowdsecurity/appsec-bot-challenge-scoring-balanced', 'permissive': 'crowdsecurity/appsec-bot-challenge-scoring-permissive', 'strict': 'crowdsecurity/appsec-bot-challenge-scoring-strict'}
BOT_MODE_VERBS = {b'BOTMODE:BAL\n': 'balanced', b'BOTMODE:PER\n': 'permissive', b'BOTMODE:STR\n': 'strict'}
POLICY_CONFIGS = ('npmplus/bot-challenge-policy', 'npmplus/crs-observe')

LOG_VERBS = {b'LOG:AGN\n': 'agent', b'LOG:LAP\n': 'lapi', b'LOG:BON\n': 'bouncer'}
LOG_SOURCES = {'agent': {'container': 'crowdsec', 'patterns': ('module=agent', 'type=agent')}, 'lapi': {'container': 'crowdsec', 'patterns': ('module=lapi',)}, 'bouncer': {'container': 'npmplus', 'patterns': ('[crowdsec]',)}}
LOG_ROOT = Path('/var/lib/docker/containers')
LOG_TAIL_BYTES = 1048576
LOG_MAX_LINES = 500
LOG_LINE_LIMIT = 2048
REDACTED = '[REDACTED]'
_REDACTIONS = [
    (re.compile(r'\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{2,}'), REDACTED),
    (re.compile(r'(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}'), r'\1 ' + REDACTED),
    (re.compile(r'(?i)(?<![\w-])(\b(?:password|passwd|pwd|secret|refresh[_-]?token|reset[_-]?token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|session[_-]?id|authorization|cookie|token|auth)\b[\\\s"\']*[:=][\\\s"\']*)(?!\[REDACTED\]|[Bb]earer\s|[Bb]asic\s)(?:\?"[^"\n]*\\?"|\\?\'[^\'\n]*\\?\'|[^,;"\'\s\}\]]+)'), r'\1' + REDACTED),
    (re.compile(r'(?i)([\w.+-]+://[^\s/@:]+:)[^\s@]+(@)'), r'\1' + REDACTED + r'\2'),
    (re.compile(r'(?<![\w.-])(?:\d[ -]?){13,16}\d(?![\w.-])'), REDACTED),
]


def redact(line):
    for pattern, replacement in _REDACTIONS:
        line = pattern.sub(replacement, line)
    return line


def bouncer_fd():
    # /opt/npmplus is a bind mount; reject symlinks and foreign hardlinks.
    parent = os.open(str(BOUNCER_DIR.parent), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        directory = os.open(BOUNCER_DIR.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    finally:
        os.close(parent)
    try:
        fd = os.open('crowdsec.conf', os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    finally:
        os.close(directory)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 65536:
        os.close(fd)
        raise ValueError('invalid bouncer file')
    return fd


def read_bouncer(fd):
    os.lseek(fd, 0, os.SEEK_SET)
    return os.read(fd, 65537).decode('utf-8')


def same_bouncer(fd, expected):
    current = bouncer_fd()
    try:
        left, right = os.fstat(fd), os.fstat(current)
        return (left.st_dev, left.st_ino) == (right.st_dev, right.st_ino) and read_bouncer(current) == expected
    finally:
        os.close(current)


def managed():
    if CONF.is_symlink() or not CONF.is_dir():
        return False
    if any(path.is_symlink() for path in [CONF / 'acquis.d', CONF / 'appsec-configs', CONF / 'acquis.d/npmplus.yaml', CONF / 'appsec-configs/npmplus-crs-observe.yaml']):
        return False
    text = (CONF / 'acquis.d/npmplus.yaml').read_text()
    lists = list(re.finditer(r'(?m)^appsec_configs:\n((?:[ \t]+[^\n]*\n)+)', text))
    if len(lists) != 1:
        return False
    items = re.findall(r'^  - ([\w/-]+)\s*$', lists[0].group(1), re.M)
    policy = CONF / 'appsec-configs/npmplus-crs-observe.yaml'
    return (len(items) == len(lists[0].group(1).splitlines())
            and 'crowdsecurity/appsec-default' in items
            and all(i.startswith('crowdsecurity/') or i in ('npmplus/crs-observe', 'npmplus/bot-challenge-policy') for i in items)
            and (not policy.exists() or '# NPMPLUS_CRS_OBSERVE_VERSION=1' in policy.read_text().splitlines()))


def configured(text):
    return ('# NPMPLUS_CRS_MODE=observe' in text.splitlines()
            and '  - npmplus/crs-observe' in (CONF / 'acquis.d/npmplus.yaml').read_text().splitlines()
            and (CONF / 'appsec-configs/npmplus-crs-observe.yaml').is_file())


def command(*args):
    # No shell, caller-controlled environment, output, or Compose input.
    subprocess.run(args, check=True, timeout=150, stdout=subprocess.DEVNULL,
                   env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C.UTF-8'})


def healthy():
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        result = subprocess.run([DOCKER, 'inspect', '--format', '{{.State.Health.Status}}', 'crowdsec'],
                                check=True, timeout=10, capture_output=True, text=True)
        if result.stdout.strip() == 'healthy':
            listener = subprocess.run([DOCKER, 'exec', 'crowdsec', 'awk',
                                       '$2 ~ /:1CFE$/ && $4 == "0A" { found=1 } END { exit !found }',
                                       '/proc/net/tcp', '/proc/net/tcp6'], timeout=10,
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if listener.returncode == 0:
                return
        time.sleep(2)
    raise RuntimeError('CrowdSec health timeout')


def restore_tree(source, target):
    # Preserve the config directory inode bound into the running container.
    for item in target.iterdir():
        if item.is_dir() and not item.is_symlink():
            shutil.rmtree(item)
        else:
            item.unlink()
    command('/bin/cp', '-a', str(source) + '/.', str(target))


def take_snapshot(original):
    # Keep the pre-change state after the run instead of discarding it: it is
    # the known-good instance an operator restores from when even the
    # automatic rollback fails.
    if SNAPSHOT.is_symlink():
        raise ValueError('invalid snapshot directory')
    if not SNAPSHOT.exists():
        SNAPSHOT.mkdir(mode=0o700)
    elif not SNAPSHOT.is_dir():
        SNAPSHOT.unlink()
        SNAPSHOT.mkdir(mode=0o700)
    previous = SNAPSHOT / 'conf'
    if previous.is_symlink() or (previous.exists() and not previous.is_dir()):
        previous.unlink()
    elif previous.is_dir():
        shutil.rmtree(previous)
    command('/bin/cp', '-a', str(CONF), str(SNAPSHOT))
    fd, temporary = tempfile.mkstemp(dir=SNAPSHOT)
    try:
        with os.fdopen(fd, 'w') as output:
            output.write(original)
        os.replace(temporary, SNAPSHOT / 'crowdsec.conf')
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def remove_observation_acquisition():
    # Inverse of the installer's acquisition edit. Custom layouts are refused,
    # never rewritten.
    path = CONF / 'acquis.d/npmplus.yaml'
    text = path.read_text()
    lists = list(re.finditer(r'(?m)^appsec_configs:\n((?:[ \t]+[^\n]*\n)+)', text))
    if len(lists) != 1:
        raise ValueError('configuration changed')
    items = re.findall(r'^  - ([\w/-]+)\s*$', lists[0].group(1), re.M)
    if (len(items) != len(lists[0].group(1).splitlines())
            or 'npmplus/crs-observe' not in items
            or any(not (i.startswith('crowdsecurity/') or i in ('npmplus/crs-observe', 'npmplus/bot-challenge-policy')) for i in items)):
        raise ValueError('configuration changed')
    remaining = [line for line in lists[0].group(1).splitlines() if line != '  - npmplus/crs-observe']
    fd, temporary = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as output:
            output.write(text[:lists[0].start()] + 'appsec_configs:\n' + '\n'.join(remaining) + '\n' + text[lists[0].end():])
        os.chmod(temporary, path.stat().st_mode & 0o777)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def threshold_block(text):
    lists = list(re.finditer(r'(?m)^appsec_configs:\n((?:[ \t]+[^\n]*\n)+)', text))
    if len(lists) != 1:
        return None, None
    items = re.findall(r'^  - ([\w/-]+)\s*$', lists[0].group(1), re.M)
    if len(items) != len(lists[0].group(1).splitlines()):
        return None, None
    return lists[0], items


def bot_shape():
    # (eligible, active-mode, per-mode installed flags). Eligible means the
    # acquisition references the scoring engine plus exactly one threshold
    # bundle and both files are on disk: a hand-edited layout is reported as
    # ineligible and every mutation is refused, never guessed around.
    configs = CONF / 'appsec-configs'
    # Hub-managed configs are symlinks into /etc/crowdsec/hub (a container-side
    # path): they dangle when seen from the host, so presence is proven with
    # lstat — an entry exists if it has an inode, followed targets are never
    # consulted here.
    def present(cfg):
        try:
            (configs / f'{cfg.rsplit("/", 1)[-1]}.yaml').lstat()
            return True
        except OSError:
            return False
    installed = {name: present(cfg) for name, cfg in THRESHOLD_CONFIGS.items()}
    path = CONF / 'acquis.d/npmplus.yaml'
    try:
        if path.is_symlink() or not path.is_file():
            return False, None, installed
        block, items = threshold_block(path.read_text())
    except OSError:
        return False, None, installed
    if block is None or any(not (i.startswith('crowdsecurity/') or i in POLICY_CONFIGS) for i in items):
        return False, None, installed
    thresholds = [name for name, cfg in THRESHOLD_CONFIGS.items() if items.count(cfg) == 1]
    if (len(thresholds) != 1 or items.count(SCORING_ENGINE) != 1
            or not installed[thresholds[0]]
            or not present(SCORING_ENGINE)):
        return False, None, installed
    return True, thresholds[0], installed


def write_acquisition(path, text):
    fd, temporary = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as output:
            output.write(text)
        os.chmod(temporary, path.stat().st_mode & 0o777)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def recover(fd, original, changed, changed_text):
    # Undo a failed mutation: restore the snapshot taken before any change,
    # revert our bouncer edit while it is still ours, and prove CrowdSec is
    # healthy again. A failure here leaves rollback-failed with the snapshot
    # still on disk for manual recovery.
    restore_tree(SNAPSHOT / 'conf', CONF)
    if changed and same_bouncer(fd, changed_text):
        os.lseek(fd, 0, os.SEEK_SET)
        os.write(fd, original.encode('utf-8'))
        os.ftruncate(fd, len(original.encode('utf-8')))
        os.fsync(fd)
    command(DOCKER, 'restart', 'crowdsec')
    healthy()


def container_id(name):
    out = subprocess.run([DOCKER, 'inspect', '-f', '{{.Id}}', name], check=True, timeout=10,
                         capture_output=True, text=True,
                         env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C.UTF-8'}).stdout
    return out.strip()


def tail_json_log(path):
    fd = os.open(str(path), os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > 268435456:
            raise ValueError('invalid log file')
        start = max(0, info.st_size - LOG_TAIL_BYTES)
        os.lseek(fd, start, os.SEEK_SET)
        chunks = []
        remaining = info.st_size - start
        while remaining > 0:
            chunk = os.read(fd, min(65536, remaining))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
    finally:
        os.close(fd)
    text = b''.join(chunks).decode('utf-8', 'replace')
    if start > 0:
        head, sep, rest = text.partition(chr(10))
        text = rest if sep else ''
    return text.splitlines(), start > 0

class Control:
    def __init__(self):
        self.guard = threading.Lock()
        self.worker = None
        self.state = 'idle'
        self.last_attempt = 0
        try:
            saved = json.loads(STATE.read_text())
            self.last_attempt = int(saved['last_attempt'])
            self.state = saved['state'] if saved['state'] in ALLOWED_STATES else 'failed'
            if self.state == 'running':
                self.state = 'failed'
        except (OSError, ValueError, KeyError, TypeError):
            pass

    def save(self):
        fd, temporary = tempfile.mkstemp(dir=STATE.parent)
        try:
            with os.fdopen(fd, 'w') as output:
                json.dump({'state': self.state, 'last_attempt': self.last_attempt}, output)
            os.replace(temporary, STATE)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)

    def status(self):
        with self.guard:
            eligible = False
            enabled = False
            try:
                fd = bouncer_fd()
                try:
                    text = read_bouncer(fd)
                finally:
                    os.close(fd)
                eligible = bool(re.search(r'^APPSEC_URL=\S+', text, re.M)) and managed()
                enabled = eligible and configured(text)
            except (OSError, ValueError):
                pass
            return {'version': 1, 'available': True, 'eligible': eligible, 'enabled': enabled,
                    'state': self.state, 'retry_after': max(0, 300 - int(time.time() - self.last_attempt))}

    def enable(self):
        status = self.status()
        with self.guard:
            if self.state == 'running':
                return {'accepted': False, 'reason': 'busy'}
            if status['enabled']:
                return {'accepted': True, 'state': 'enabled'}
            if not status['eligible']:
                return {'accepted': False, 'reason': 'unsupported'}
            if time.time() - self.last_attempt < 300:
                return {'accepted': False, 'reason': 'cooldown'}
            self.state = 'running'
            self.last_attempt = int(time.time())
            self.save()
            self.worker = threading.Thread(target=self.activate)
            self.worker.start()
            return {'accepted': True, 'state': 'running'}

    def activate(self):
        state = 'failed'
        fd = None
        try:
            with LOCK.open('a') as maintenance:
                fcntl.flock(maintenance, fcntl.LOCK_EX | fcntl.LOCK_NB)
                fd = bouncer_fd()
                original = read_bouncer(fd)
                healthy()
                if not managed() or not re.search(r'^APPSEC_URL=\S+', original, re.M):
                    raise ValueError('configuration changed')
                take_snapshot(original)
                marker_written = False
                try:
                    command('/bin/bash', ACTION)
                    healthy()
                    updated = re.sub(r'^# NPMPLUS_CRS_MODE=.*\n?', '', original, flags=re.M)
                    updated = updated.rstrip('\n') + '\n# NPMPLUS_CRS_MODE=observe\n'
                    if not same_bouncer(fd, original):
                        raise ValueError('bouncer changed during activation')
                    marker_written = True
                    os.lseek(fd, 0, os.SEEK_SET)
                    os.write(fd, updated.encode('utf-8'))
                    os.ftruncate(fd, len(updated.encode('utf-8')))
                    os.fsync(fd)
                    if not same_bouncer(fd, updated):
                        raise ValueError('bouncer replaced during activation')
                    state = 'enabled'
                except Exception:
                    traceback.print_exc()
                    try:
                        recover(fd, original, marker_written, updated if marker_written else None)
                    except Exception:
                        state = 'rollback-failed'
                        traceback.print_exc()
        except Exception:
            traceback.print_exc()
        finally:
            if fd is not None:
                os.close(fd)
            with self.guard:
                self.state = state
                self.save()

    def log_lines(self, source):
        shape = {'version': 1, 'available': False, 'source': source, 'lines': [], 'truncated': False}
        spec = LOG_SOURCES[source]
        try:
            cid = container_id(spec['container'])
            if re.fullmatch(r'[0-9a-f]{64}', cid) is None:
                return shape
            lines, partial_head = tail_json_log(LOG_ROOT / cid / (cid + '-json.log'))
        except Exception:
            return shape
        kept = []
        for raw in lines:
            try:
                record = json.loads(raw)
                text = record['log']
            except Exception:
                continue
            if not isinstance(text, str) or not any(p in text for p in spec['patterns']):
                continue
            kept.append(redact(text.rstrip(chr(10))[:LOG_LINE_LIMIT]))
        shape['available'] = True
        shape['lines'] = kept[-LOG_MAX_LINES:]
        shape['truncated'] = len(kept) > LOG_MAX_LINES or partial_head
        return shape

    def bot_status(self):
        with self.guard:
            eligible, mode, installed = bot_shape()
            return {'version': 1, 'available': True, 'eligible': eligible, 'mode': mode,
                    'installed': installed, 'state': self.state,
                    'retry_after': max(0, 300 - int(time.time() - self.last_attempt))}

    def bot_set(self, mode):
        if mode not in THRESHOLD_CONFIGS:
            return {'accepted': False, 'reason': 'invalid'}
        eligible, current, _installed = bot_shape()
        with self.guard:
            if self.state == 'running':
                return {'accepted': False, 'reason': 'busy'}
            if current == mode:
                return {'accepted': True, 'state': 'idle'}
            if not eligible:
                return {'accepted': False, 'reason': 'unsupported'}
            if time.time() - self.last_attempt < 300:
                return {'accepted': False, 'reason': 'cooldown'}
            self.state = 'running'
            self.last_attempt = int(time.time())
            self.save()
            self.worker = threading.Thread(target=self.apply_mode, args=(mode,))
            self.worker.start()
            return {'accepted': True, 'state': 'running'}

    def apply_mode(self, mode):
        state = 'failed'
        try:
            with LOCK.open('a') as maintenance:
                fcntl.flock(maintenance, fcntl.LOCK_EX | fcntl.LOCK_NB)
                healthy()
                eligible, current, installed = bot_shape()
                if not eligible or current not in THRESHOLD_CONFIGS:
                    raise ValueError('configuration changed')
                try:
                    fd = bouncer_fd()
                    try:
                        original = read_bouncer(fd)
                    finally:
                        os.close(fd)
                except (OSError, ValueError):
                    original = ''
                take_snapshot(original)  # the bouncer file is never modified here
                path = CONF / 'acquis.d/npmplus.yaml'
                original_text = path.read_text()
                try:
                    if not installed[mode]:
                        command(DOCKER, 'exec', 'crowdsec', 'timeout', '-s', 'KILL', '60',
                                'cscli', 'appsec-configs', 'install', THRESHOLD_CONFIGS[mode])
                    block, items = threshold_block(original_text)
                    old = THRESHOLD_CONFIGS[current]
                    if block is None or items.count(old) != 1 or THRESHOLD_CONFIGS[mode] in items:
                        raise ValueError('configuration changed')
                    write_acquisition(path, original_text.replace(f'  - {old}\n', f'  - {THRESHOLD_CONFIGS[mode]}\n', 1))
                    command(DOCKER, 'exec', 'crowdsec', 'timeout', '-s', 'KILL', '30',
                            'crowdsec', '-t', '-c', '/etc/crowdsec/config.yaml')
                    command(DOCKER, 'restart', 'crowdsec')
                    healthy()
                    state = 'idle'
                except Exception:
                    traceback.print_exc()
                    try:
                        restore_tree(SNAPSHOT / 'conf', CONF)
                        command(DOCKER, 'restart', 'crowdsec')
                        healthy()
                    except Exception:
                        state = 'rollback-failed'
                        traceback.print_exc()
        except Exception:
            traceback.print_exc()
        finally:
            with self.guard:
                self.state = state
                self.save()

    def disable(self):
        status = self.status()
        with self.guard:
            if self.state == 'running':
                return {'accepted': False, 'reason': 'busy'}
            if not status['eligible']:
                return {'accepted': False, 'reason': 'unsupported'}
            if not status['enabled']:
                return {'accepted': True, 'state': 'idle'}
            if time.time() - self.last_attempt < 300:
                return {'accepted': False, 'reason': 'cooldown'}
            self.state = 'running'
            self.last_attempt = int(time.time())
            self.save()
            self.worker = threading.Thread(target=self.deactivate)
            self.worker.start()
            return {'accepted': True, 'state': 'running'}

    def deactivate(self):
        state = 'failed'
        fd = None
        try:
            with LOCK.open('a') as maintenance:
                fcntl.flock(maintenance, fcntl.LOCK_EX | fcntl.LOCK_NB)
                fd = bouncer_fd()
                original = read_bouncer(fd)
                healthy()
                if not managed() or not configured(original):
                    raise ValueError('configuration changed')
                take_snapshot(original)
                marker_written = False
                try:
                    policy = CONF / 'appsec-configs/npmplus-crs-observe.yaml'
                    if policy.is_file():
                        policy.unlink()
                    remove_observation_acquisition()
                    command(DOCKER, 'exec', 'crowdsec', 'timeout', '-s', 'KILL', '30',
                            'crowdsec', '-t', '-c', '/etc/crowdsec/config.yaml')
                    updated = re.sub(r'^# NPMPLUS_CRS_MODE=.*\n?', '', original, flags=re.M)
                    if not same_bouncer(fd, original):
                        raise ValueError('bouncer changed during deactivation')
                    marker_written = True
                    os.lseek(fd, 0, os.SEEK_SET)
                    os.write(fd, updated.encode('utf-8'))
                    os.ftruncate(fd, len(updated.encode('utf-8')))
                    os.fsync(fd)
                    if not same_bouncer(fd, updated):
                        raise ValueError('bouncer replaced during deactivation')
                    command(DOCKER, 'restart', 'crowdsec')
                    healthy()
                    state = 'idle'
                except Exception:
                    traceback.print_exc()
                    try:
                        recover(fd, original, marker_written, updated if marker_written else None)
                    except Exception:
                        state = 'rollback-failed'
                        traceback.print_exc()
        except Exception:
            traceback.print_exc()
        finally:
            if fd is not None:
                os.close(fd)
            with self.guard:
                self.state = state
                self.save()


def respond(connection, control):
    connection.settimeout(2)
    uid = struct.unpack('3i', connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1]
    if uid not in {0, 1000}:
        return
    request = b''
    while b'\n' not in request and len(request) < 16:
        part = connection.recv(16 - len(request))
        if not part:
            return
        request += part
    if request == b'STATUS\n':
        result = control.status()
    elif request == b'BOTSTAT\n':
        result = control.bot_status()
    elif request in LOG_VERBS:
        result = control.log_lines(LOG_VERBS[request])
    elif request in BOT_MODE_VERBS:
        result = control.bot_set(BOT_MODE_VERBS[request])
    elif request == b'ENABLE\n':
        result = control.enable()
    elif request == b'DISABLE\n':
        result = control.disable()
    else:
        result = {'accepted': False, 'reason': 'invalid'}
    connection.sendall(json.dumps(result).encode('utf-8') + b'\n')


def serve():
    if int(os.environ.get('LISTEN_PID', '0')) != os.getpid() or os.environ.get('LISTEN_FDS') != '1':
        raise RuntimeError('systemd socket activation required')
    listener = socket.socket(fileno=3)
    listener.settimeout(1)
    stopped = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stopped.set())
    signal.signal(signal.SIGINT, lambda *_: stopped.set())
    control = Control()
    while not stopped.is_set():
        try:
            connection, _ = listener.accept()
        except socket.timeout:
            continue
        with connection:
            try:
                respond(connection, control)
            except (OSError, ValueError):
                pass
    if control.worker:
        control.worker.join()


if __name__ == '__main__':
    serve()

PYTHON
	write_root_file /etc/systemd/system/npmplus-crs-control.socket 0644 <<'EOF'
[Unit]
Description=NPMplus CRS observation control socket
Before=docker.service

[Socket]
ListenStream=/run/npmplus-crs-control/control.sock
SocketMode=0660
SocketGroup=1000
DirectoryMode=0755
RemoveOnStop=true

[Install]
WantedBy=sockets.target
EOF
	write_root_file /etc/systemd/system/npmplus-crs-control.service 0644 <<'EOF'
[Unit]
Description=NPMplus single-action CRS observation helper
Requires=npmplus-crs-control.socket
After=docker.service

[Service]
ExecStart=/usr/bin/python3 /usr/local/lib/npmplus-crs-control.py
Environment=PATH=/usr/sbin:/usr/bin:/sbin:/bin
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=/opt/crowdsec /opt/npmplus/crowdsec /var/lib/npmplus/crs-control /run/lock
RestrictAddressFamilies=AF_UNIX
TimeoutStopSec=600
EOF
	systemctl daemon-reload
	systemctl enable --now npmplus-crs-control.socket
	# Socket activation starts a fresh process after code replacement.
	systemctl stop npmplus-crs-control.service
}

# The official Anubis image is non-root. A root-owned bind mount lets it read
# the policy but makes the bbolt database and honeypot log unwritable, which
# sends the container into a restart loop. Discover the numeric image user so
# this keeps working if Anubis changes it in a later release.
ANUBIS_DATA_REPAIRED="false"
prepare_anubis_data() { # prepare_anubis_data <image-ref>
	local image_ref="$1" image_user uid gid honeypot_log
	image_user=$(docker image inspect --format '{{.Config.User}}' "$image_ref" 2>/dev/null || true)
	case "$image_user" in
		[0-9]*:[0-9]*) uid=${image_user%%:*}; gid=${image_user#*:} ;;
		[0-9]*) uid=$image_user; gid=$image_user ;;
		*)
			echo "cannot determine the numeric Anubis image user for $image_ref" >&2
			return 1
			;;
	esac
	install -d -m 0750 -o "$uid" -g "$gid" /opt/anubis-data /opt/anubis-data/anubis
	honeypot_log=/opt/anubis-data/anubis/honeypot.addrs
	# Docker creates a directory when the source of a file bind mount does not
	# exist. Repair that exact empty placeholder, but refuse to discard anything.
	if [[ -d "$honeypot_log" ]]; then
		rmdir -- "$honeypot_log" || {
			echo "cannot replace non-empty Anubis honeypot path: $honeypot_log" >&2
			return 1
		}
		ANUBIS_DATA_REPAIRED="true"
	fi
	if [[ -e "$honeypot_log" && ! -f "$honeypot_log" ]]; then
		echo "Anubis honeypot path is not a regular file: $honeypot_log" >&2
		return 1
	fi
	if [[ ! -e "$honeypot_log" ]]; then
		install -m 0640 -o "$uid" -g "$gid" /dev/null "$honeypot_log"
		ANUBIS_DATA_REPAIRED="true"
	else
		chown "$uid:$gid" "$honeypot_log"
		chmod 0640 "$honeypot_log"
	fi
	chown -R "$uid:$gid" /opt/anubis-data
}

ANUBIS_MOUNT_MIGRATED="false"
migrate_anubis_honeypot_mount() {
	local old_mount new_mount tmp backup
	old_mount='/opt/anubis-data/anubis/honeypot.addrs:/data/anubis/honeypot.addrs:ro'
	new_mount='/opt/anubis-data/anubis:/run/npmplus-anubis:ro'
	grep -Fq "$old_mount" "$COMPOSE_FILE" || return 0

	tmp=$(mktemp "${COMPOSE_FILE}.honeypot.XXXXXX")
	cp -a "$COMPOSE_FILE" "$tmp"
	sed -i "s|$old_mount|$new_mount|" "$tmp"
	if ! grep -q 'ANUBIS_HONEYPOT_LOG_FILE=' "$tmp"; then
		sed -i '/AUTH_REQUEST_ANUBIS_UPSTREAM=/a\      - "ANUBIS_HONEYPOT_LOG_FILE=/run/npmplus-anubis/honeypot.addrs"' "$tmp"
	fi
	if ! docker compose -f "$tmp" config --quiet; then
		rm -f -- "$tmp"
		echo "refusing invalid Anubis honeypot mount migration" >&2
		return 1
	fi
	backup="${COMPOSE_FILE}.bak.honeypot-mount-v1.23"
	[[ -e "$backup" ]] || cp -a "$COMPOSE_FILE" "$backup"
	chmod 600 "$tmp"
	mv -f -- "$tmp" "$COMPOSE_FILE"
	ANUBIS_MOUNT_MIGRATED="true"
	say "repaired legacy Anubis honeypot mount"
}

read_anubis_image_metadata() { # derive the matching policy from the pinned image
	local version revision
	version=$(docker image inspect "$1" --format '{{index .Config.Labels "org.opencontainers.image.version"}}')
	revision=$(docker image inspect "$1" --format '{{index .Config.Labels "io.npmplus.upstream.revision"}}')
	[[ "$version" =~ ^(v[0-9]+\.[0-9]+\.[0-9]+)-mangyan1\.security\.[0-9]+$ ]] || {
		echo "pinned Anubis image has invalid release metadata: $version" >&2
		return 1
	}
	ANUBIS_VERSION=${BASH_REMATCH[1]}
	[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || {
		echo "pinned Anubis image has invalid upstream source metadata" >&2
		return 1
	}
	ANUBIS_SOURCE_REVISION="$revision"
}

# fetch the bot policy for a given anubis release and adapt it for the auth_request
# integration; refuses to deploy if upstream changed the policy format
anubis_policy() { # anubis_policy <version> [challenge_all] [source_commit]
	local source_path="refs/tags/$1"
	[[ -z "${3:-}" ]] || source_path="$3"
	fetch "https://raw.githubusercontent.com/TecharoHQ/anubis/$source_path/data/botPolicies.yaml" -o /opt/anubis.yaml
	# auth_request needs 401/403 instead of anubis' scraper-friendly 200s
	sed -E -i 's/^([[:space:]]*CHALLENGE:)[[:space:]]*.*/\1 401/; s/^([[:space:]]*DENY:)[[:space:]]*.*/\1 403/' /opt/anubis.yaml
	# the docs advise against the memory store in production; bbolt survives restarts
	sed -E -i 's/^([[:space:]]*backend:)[[:space:]]*memory$/\1 bbolt/; s/^([[:space:]]*parameters:)[[:space:]]*\{\}$/\1\n      path: \/data\/anubis.bdb/' /opt/anubis.yaml
	# log honeypot-caught IPs so the crowdsec bridge can ban them
	sed -E -i 's/^([[:space:]]*implementation:)[[:space:]]*naive$/\1 naive\n  ip_log_file: \/data\/anubis\/honeypot.addrs/' /opt/anubis.yaml
	if [[ "${2:-}" == "y" ]]; then
		# challenge everything no other rule matched; appended as the last bot rule,
		# so known-good crawlers and allowlisted paths still pass first
		awk '
			/^bots:/ {inb=1}
			inb && !done && /^[A-Za-z]/ && !/^bots:/ {
				print "  # challenge everything that no other rule matched"
				print "  - name: everything-else"
				print "    user_agent_regex: \".*\""
				print "    action: CHALLENGE"
				print ""
				done=1
			}
			{print}
		' /opt/anubis.yaml >/opt/anubis.yaml.tmp && mv /opt/anubis.yaml.tmp /opt/anubis.yaml
	fi
	# a changed upstream format must fail loudly, not silently drop the protection
	grep -q "CHALLENGE: 401" /opt/anubis.yaml || { echo "anubis policy $1: status code sed did not apply - upstream format changed" >&2; exit 1; }
	grep -q "DENY: 403" /opt/anubis.yaml || { echo "anubis policy $1: deny code sed did not apply - upstream format changed" >&2; exit 1; }
	grep -q "backend: bbolt" /opt/anubis.yaml || { echo "anubis policy $1: store sed did not apply - upstream format changed" >&2; exit 1; }
	grep -q "ip_log_file:" /opt/anubis.yaml || { echo "anubis policy $1: honeypot sed did not apply - upstream format changed" >&2; exit 1; }
	[[ "${2:-}" != "y" ]] || grep -q "name: everything-else" /opt/anubis.yaml || { echo "anubis policy $1: catchall rule did not apply - upstream format changed" >&2; exit 1; }
}


# a native crowdsec daemon binds 127.0.0.1:8080 before the container's
# publish can and then rejects every key this stack registers - the
# debian-packaged firewall bouncer pulls it in via Recommends. sweep it
# whenever we manage the dockerized stack
remove_native_crowdsec() {
	package_is_installed crowdsec || return 0
	say "removing a native crowdsec (its daemon steals the container's lapi port)"
	systemctl disable --now crowdsec >/dev/null 2>&1 || true
	if ! apt-get remove -y -qq crowdsec; then
		echo "failed to remove the conflicting native CrowdSec package" >&2
		return 1
	fi
	if package_is_installed crowdsec; then
		echo "native CrowdSec is still installed; refusing to start a conflicting container" >&2
		return 1
	fi
}

# The crowdsec image carries its datafiles in /staging and its entrypoint bridges
# them into the data dir as absolute symlinks. That is fine on a writable rootfs
# but fatal under the read_only profile harden_auxiliary_service injects: every
# `cscli hub upgrade` follows the link into an EROFS and aborts, the container's
# own attempt at startup included, where it is silenced with `|| true`. So no
# detection signature ever refreshes. Copy the files into the bind mount before
# the container's first start instead: the entrypoint only links what is missing,
# so its own refresh works and nothing has to be repaired afterwards.
seed_crowdsec_datafiles() { # seed_crowdsec_datafiles <image-ref>
	local image_ref="$1"
	install -d -m 0750 "$CROWDSEC_DIR/data"
	# Fill only what is missing, and replace the entrypoint's own symlinks. It
	# guards with -e for the same reason: a datafile an operator edited
	# (detect.yaml) must survive a reinstall, and so must everything already
	# upgraded from the hub. A blind copy would reset both to the image's build.
	# Directories are staged too (trace), and a link to those is the same
	# read-only trap for anything that writes into them, so they become real
	# directories rather than being skipped.
	if ! docker run --rm --network none --entrypoint sh \
		-v "$CROWDSEC_DIR/data:/data" "$image_ref" \
		-ce 'cd /staging/var/lib/crowdsec/data || exit 1
			for f in *; do
				if [ -d "$f" ]; then
					if [ -L "/data/$f" ]; then rm -f "/data/$f" || exit 1; fi
					mkdir -p -m 0700 "/data/$f" || exit 1
					continue
				fi
				if [ -L "/data/$f" ]; then
					# only the entrypoint bridges staging links into /data; anything
					# else belongs to the operator and must survive a reinstall
					case "$(readlink "/data/$f")" in
						/staging/*) cp -Lpf "$f" "/data/$f.tmp" || exit 1; mv -f "/data/$f.tmp" "/data/$f" || exit 1 ;;
					esac
				elif [ ! -e "/data/$f" ]; then
					cp -Lpf "$f" "/data/$f" || exit 1
				fi
			done' >/dev/null 2>&1; then
		echo "could not seed the crowdsec datafiles from $image_ref" >&2
		echo "signature refreshes will keep failing until the datafiles are real files: rerun the installer with --update, which dereferences the entrypoint symlinks from the image" >&2
		return 1
	fi
}

# the generated host tooling (safe-update, backup, key heal + their crons):
# one definition, installed by both the interactive setup and --update
install_host_tooling() {
	install_crs_control
	# Read-only packet observations, delivered through the existing data mount.
	write_root_file /usr/local/bin/npmplus-collect-enforcement 755 <<'EOF'
#!/bin/bash
set -euo pipefail
[[ -f /var/lib/npmplus/installed-firewall-bouncer ]] || exit 0
exec 8>/run/lock/npmplus-enforcement.lock
flock -n 8 || exit 0
directory=/opt/npmplus/crowdsec
[[ -d "$directory" ]] || exit 0
rules=$(iptables-save -c) || exit 1
active=false
systemctl is-active --quiet crowdsec-firewall-bouncer && active=true
epoch="$(cat /proc/sys/kernel/random/boot_id):$(systemctl show crowdsec-firewall-bouncer --property=InvocationID --value)"
[[ "$epoch" =~ ^[0-9a-f:-]+$ ]] || exit 1
tmp=$(mktemp "$directory/firewall-telemetry.json.XXXXXX")
trap 'rm -f -- "$tmp"' EXIT
awk -v active="$active" -v epoch="$epoch" -v now="$(date +%s)000" '
  /--match-set crowdsec-blacklists src/ && /-j (DROP|REJECT)( |$)/ {
    if ($2 != "-A" || ($3 != "INPUT" && $3 != "FORWARD")) next
    split(substr($1, 2, length($1)-2), counts, ":")
    packets[$3] += counts[1]; bytes[$3] += counts[2]; found[$3]=1
  }
  END {
    printf "{\"epoch\":\"%s\",\"collected_at\":%s,\"service_active\":%s,", epoch, now, active
    printf "\"input_rule\":%s,\"forward_rule\":%s,", found["INPUT"] ? "true" : "false", found["FORWARD"] ? "true" : "false"
    printf "\"counters\":{\"input_packets\":%.0f,\"forward_packets\":%.0f,\"input_bytes\":%.0f,\"forward_bytes\":%.0f}}\n", packets["INPUT"], packets["FORWARD"], bytes["INPUT"], bytes["FORWARD"]
  }
' <<<"$rules" >"$tmp"
chmod 644 "$tmp"
mv -f -- "$tmp" "$directory/firewall-telemetry.json"
EOF
	printf '* * * * * root /usr/local/bin/npmplus-collect-enforcement\n' >/etc/cron.d/npmplus-collect-enforcement
	chmod 644 /etc/cron.d/npmplus-collect-enforcement
	/usr/local/bin/npmplus-collect-enforcement || true
say "installing monthly safe-update (snapshot -> update -> health check -> auto-revert)"
# the cron needs the setup script at a known path; running via curl|bash has no file to copy
if [[ -f "$0" ]] && grep -q '^#!/bin/bash' <<< "$(head -1 "$0")"; then
	setup_source=$(readlink -f "$0")
	setup_target=$(readlink -f "$DATA_DIR/setup-npmplus.sh" 2>/dev/null || printf '%s/setup-npmplus.sh' "$DATA_DIR")
	[[ "$setup_source" == "$setup_target" ]] || cp -a "$setup_source" "$DATA_DIR/setup-npmplus.sh"
fi
if [[ -s "$DATA_DIR/setup-npmplus.sh" ]]; then
	chmod 700 "$DATA_DIR/setup-npmplus.sh"
	write_root_file /usr/local/bin/npmplus-safe-update 700 <<'EOF'
#!/bin/bash
# NPMPLUS_SAFE_UPDATE_WRAPPER_VERSION=10
# monthly npmplus update with a safety net: snapshots the running state,
# runs the update, health-checks it, and reverts to the snapshot on failure
set -euo pipefail

COMPOSE_FILE=/opt/npmplus/compose.yaml
SETUP=/opt/npmplus/setup-npmplus.sh
BACKUP=/var/backups/npmplus-last-good
CANDIDATE=${NPMPLUS_SETUP_CANDIDATE:-}
LAST_GOOD=$BACKUP
SNAPSHOT_STAGE=""
PREVIOUS_BACKUP=""
snapshot_ready=false
deployment_started=false
update_complete=false
update_pid=""
stopped_svc=""
UPDATE_TIMEOUT_SECONDS=${NPMPLUS_UPDATE_TIMEOUT_SECONDS:-1800}
RECOVERY_TIMEOUT_SECONDS=${NPMPLUS_RECOVERY_TIMEOUT_SECONDS:-300}
runtime_paths=(access nginx/proxy_host nginx/redirection_host nginx/dead_host nginx/stream npmplus/env.sha512sum crowdsec)

log() {
	local message
	message="$(date '+%F %T') $*"
	printf '%s\n' "$message" || true
	[[ -z "${DIAGNOSTICS:-}" ]] || printf '%s\n' "$message" >>"$DIAGNOSTICS/progress.log" || true
}

# Updates, backups and manual maintenance must not race over sqlite/config files.
exec 9>/run/lock/npmplus-maintenance.lock
flock -n 9 || { log "another NPMplus maintenance job is already running"; exit 1; }
if [[ ! "$UPDATE_TIMEOUT_SECONDS" =~ ^[1-9][0-9]{0,3}$ ]] || ((UPDATE_TIMEOUT_SECONDS > 7200)); then
	log "NPMPLUS_UPDATE_TIMEOUT_SECONDS must be between 1 and 7200"
	exit 1
fi
if [[ ! "$RECOVERY_TIMEOUT_SECONDS" =~ ^[1-9][0-9]{0,3}$ ]] || ((RECOVERY_TIMEOUT_SECONDS > 7200)); then
	log "NPMPLUS_RECOVERY_TIMEOUT_SECONDS must be between 1 and 7200"
	exit 1
fi
if ! command -v setsid >/dev/null || ! command -v timeout >/dev/null; then
	log "safe update requires setsid and timeout"
	exit 1
fi
DIAGNOSTICS=$(mktemp -d /var/log/npmplus-update.XXXXXX)
chmod 700 "$DIAGNOSTICS"

# set -e aborts on any unguarded failing command, but only the update dispatch
# below carries a revert guard; every other phase would otherwise die silently
# with the stack left half-maintained and no trace of why. Catch those deaths,
# leave diagnostics, and end the run the way the phase requires.
on_wrapper_error() {
	local rc=$? line=${BASH_LINENO[0]} cmd="$BASH_COMMAND"
	log "update ABORTED: $cmd failed with exit $rc (wrapper line $line)"
	exit "$rc"
}

stop_update_child() {
	[[ -n "$update_pid" ]] || return 0
	# The deployment owns a separate session. Stop its entire process group,
	# including a stuck Docker/systemctl client, before restoring any files.
	kill -TERM -- "-$update_pid" 2>/dev/null || true
	for _ in $(seq 1 20); do
		kill -0 -- "-$update_pid" 2>/dev/null || break
		sleep 0.1
	done
	kill -KILL -- "-$update_pid" 2>/dev/null || true
	wait "$update_pid" 2>/dev/null || true
	update_pid=""
}

restore_file() {
	local source="$1" target="$2" tmp
	tmp=$(mktemp "${target}.rollback.XXXXXX") || return 1
	if ! cp -p -- "$source" "$tmp" || ! mv -f -- "$tmp" "$target"; then
		rm -f -- "$tmp"
		return 1
	fi
}

restart_snapshot_service() {
	if [[ -n "$stopped_svc" ]]; then
		log "restarting $stopped_svc after an interrupted snapshot"
		timeout --kill-after=5s 60s docker compose -f "$COMPOSE_FILE" start "$stopped_svc" || return 1
		stopped_svc=""
	fi
}

on_wrapper_exit() {
	local rc=$? recovered=false
	trap - ERR EXIT
	trap '' INT TERM HUP PIPE
	set +e
	# A disconnected SSH session or closed tee must not break rollback commands.
	exec 10>&1
	exec >>"$DIAGNOSTICS/controller.log" 2>&1
	if [[ "$update_complete" != true ]]; then
		printf 'Recovery controller is checking the interrupted update; log: %s/controller.log\n' "$DIAGNOSTICS" >&10 || true
	fi
	stop_update_child
	if ! restart_snapshot_service; then
		log "snapshot service restart failed; closing public protection; inspect $DIAGNOSTICS"
		[[ ! -x /usr/local/sbin/npmplus-boot-guard ]] || /usr/local/sbin/npmplus-boot-guard apply || true
		rc=1
	fi
	if ((rc != 0)); then
		timeout --kill-after=5s 30s docker compose -f "$COMPOSE_FILE" ps -a >"$DIAGNOSTICS/aborted-ps.txt" 2>&1 || true
		timeout --kill-after=5s 30s docker compose -f "$COMPOSE_FILE" logs --no-color --tail 200 >"$DIAGNOSTICS/aborted-logs.txt" 2>&1 || true
	fi
	if [[ "$deployment_started" == true && "$update_complete" != true ]]; then
		log "rollback: restoring the saved state; details: $DIAGNOSTICS/recovery.log"
		if revert >>"$DIAGNOSTICS/recovery.log" 2>&1; then
			recovered=true
		else
			log "rollback FAILED - keep public protection closed; snapshot: $LAST_GOOD; diagnostics: $DIAGNOSTICS"
			[[ ! -x /usr/local/sbin/npmplus-boot-guard ]] || /usr/local/sbin/npmplus-boot-guard apply || true
		fi
		cat "$DIAGNOSTICS/recovery.log" || true
		((rc != 0)) || rc=1
	elif [[ "$snapshot_ready" != true && -n "$PREVIOUS_BACKUP" && -d "$PREVIOUS_BACKUP" ]]; then
		# A signal between the two directory renames must also leave the old
		# snapshot at its documented path. Deployment has not started yet.
		if [[ -n "$SNAPSHOT_STAGE" && ! -e "$SNAPSHOT_STAGE" && -e "$LAST_GOOD" ]]; then
			mv -- "$LAST_GOOD" "$SNAPSHOT_STAGE" || true
		fi
		[[ -e "$LAST_GOOD" ]] || mv -- "$PREVIOUS_BACKUP" "$LAST_GOOD" || true
	fi
	if [[ -n "$SNAPSHOT_STAGE" && -d "$SNAPSHOT_STAGE" ]]; then
		rm -rf -- "${SNAPSHOT_STAGE:?}"
	fi
	if [[ -n "$PREVIOUS_BACKUP" && -d "$PREVIOUS_BACKUP" && ( "$update_complete" == true || "$recovered" == true ) ]]; then
		rm -rf -- "${PREVIOUS_BACKUP:?}" || log "older snapshot retained at $PREVIOUS_BACKUP"
	fi
	if [[ "$deployment_started" != true && "$rc" != 0 ]]; then
		log "update stopped before deployment; previous last-good snapshot preserved; diagnostics: $DIAGNOSTICS"
	fi
	cat "$DIAGNOSTICS/controller.log" >&10 2>/dev/null || true
	exit "$rc"
}

revert() {
	local unit path helper binary deadline
	log "health check FAILED - reverting to the last good state"
	timeout --kill-after=5s 30s docker compose -f "$COMPOSE_FILE" ps -a >"$BACKUP/failed-ps.txt" 2>&1 || true
	timeout --kill-after=5s 30s docker compose -f "$COMPOSE_FILE" logs --no-color --tail 200 >"$BACKUP/failed-logs.txt" 2>&1 || true
	# Close public traffic before stopping protection or restoring any files.
	[[ ! -x /usr/local/sbin/npmplus-boot-guard ]] || /usr/local/sbin/npmplus-boot-guard apply || return 1
	if [[ -f /var/lib/npmplus/installed-firewall-bouncer ]]; then
		# Its ExecStartPre gate can recreate CrowdSec. Stop pending activation
		# and automatic restarts before shutting down any database writer.
		log "rollback: stopping firewall-bouncer activation before database restoration"
		timeout --kill-after=5s 60s systemctl stop crowdsec-firewall-bouncer.service || return 1
	fi
	for unit in npmplus-public.service npmplus-cloudflare-origin-lock.service npmplus-boot-guard.service; do
		if systemctl cat "$unit" >/dev/null 2>&1; then
			# Detach Docker's Requires= edge before stopping its boot guard.
			# Stopping the required unit first also stops the shared Docker daemon.
			systemctl disable "$unit" >/dev/null || return 1
			timeout --kill-after=5s 90s systemctl stop "$unit" || return 1
		fi
	done
	timeout --kill-after=5s 90s docker compose -f "$COMPOSE_FILE" down || return 1
	restore_file "$BACKUP/compose.yaml" "$COMPOSE_FILE" || return 1
	if [[ -s "$BACKUP/npmplus-runtime.tar.gz" ]]; then
		for path in "${runtime_paths[@]}"; do
			rm -rf -- "/opt/npmplus/${path:?}" || return 1
		done
		tar -xzf "$BACKUP/npmplus-runtime.tar.gz" -C /opt/npmplus || return 1
	elif [[ -s "$BACKUP/crowdsec-bouncer.conf" ]]; then
		restore_file "$BACKUP/crowdsec-bouncer.conf" /opt/npmplus/crowdsec/crowdsec.conf || return 1
	fi
	if [[ -s "$BACKUP/anubis.yaml" ]]; then
		restore_file "$BACKUP/anubis.yaml" /opt/anubis.yaml || return 1
	else
		rm -f /opt/anubis.yaml || return 1
	fi
	for path in crowdsec anubis-data; do
		if [[ -d "$BACKUP/$path" ]]; then
			rm -rf -- "/opt/${path:?}" || return 1
			cp -a "$BACKUP/$path" "/opt/$path" || return 1
		fi
	done
	if [[ -s "$BACKUP/database.sqlite" ]]; then
		restore_file "$BACKUP/database.sqlite" /opt/npmplus/npmplus/database.sqlite || return 1
		chmod 600 /opt/npmplus/npmplus/database.sqlite || return 1
		rm -f /opt/npmplus/npmplus/database.sqlite-wal /opt/npmplus/npmplus/database.sqlite-shm || return 1
	fi
	# Atomic replacement also protects a wrapper still executing this old inode.
	restore_file "$BACKUP/setup-npmplus.sh" "$SETUP" || return 1
	for helper in npmplus-safe-update npmplus-backup npmplus-crowdsec-heal npmplus-collect-enforcement npmplus-collect-anubis; do
		if [[ -s "$BACKUP/$helper" ]]; then
			restore_file "$BACKUP/$helper" "/usr/local/bin/$helper" || return 1
		else
			rm -f "/usr/local/bin/$helper" || return 1
		fi
		if [[ -s "$BACKUP/cron-$helper" ]]; then
			restore_file "$BACKUP/cron-$helper" "/etc/cron.d/$helper" || return 1
		else
			rm -f "/etc/cron.d/$helper" || return 1
		fi
	done
	rm -f /etc/systemd/system/npmplus-public.service \
		/etc/systemd/system/npmplus-cloudflare-origin-lock.service \
		/etc/systemd/system/npmplus-boot-guard.service \
		/usr/local/sbin/npmplus-start-protected \
		/usr/local/sbin/npmplus-cloudflare-origin-lock \
		/usr/local/sbin/npmplus-boot-guard \
		/etc/cron.d/npmplus-cloudflare-origin-lock \
		/var/lib/npmplus/strict-boot-protection \
		/var/lib/npmplus/cloudflare-origin-lock \
		/var/lib/npmplus/cloudflare-ips-v4 \
		/var/lib/npmplus/cloudflare-ips-v6 || return 1
	systemctl disable --now npmplus-crs-control.socket npmplus-crs-control.service >/dev/null 2>&1 || true
	rm -f /etc/systemd/system/npmplus-crs-control.socket /etc/systemd/system/npmplus-crs-control.service \
		/usr/local/lib/npmplus-crs-control.py /usr/local/lib/npmplus-crs-enable || return 1
	[[ ! -s "$BACKUP/host-security.tar.gz" ]] || tar -xzf "$BACKUP/host-security.tar.gz" -C / || return 1
	systemctl daemon-reload || return 1
	if [[ -f /etc/systemd/system/npmplus-crs-control.socket ]]; then
		systemctl enable --now npmplus-crs-control.socket >/dev/null || return 1
	fi
	if [[ -f /var/lib/npmplus/cloudflare-origin-lock ]]; then
		systemctl enable --now npmplus-cloudflare-origin-lock.service >/dev/null || return 1
	fi
	if [[ -f /var/lib/npmplus/installed-firewall-bouncer ]]; then
		systemctl reset-failed crowdsec-firewall-bouncer.service || return 1
		timeout --kill-after=5s 300s systemctl restart crowdsec-firewall-bouncer.service || return 1
	fi
	if [[ -f /var/lib/npmplus/strict-boot-protection ]]; then
		systemctl enable npmplus-boot-guard.service >/dev/null || return 1
		systemctl reset-failed npmplus-public.service || return 1
		timeout --kill-after=5s 630s systemctl enable --now npmplus-public.service || return 1
		systemctl is-active --quiet npmplus-public.service || return 1
	elif [[ -s "$BACKUP/override.yaml" ]]; then
		timeout --kill-after=5s 120s docker compose -f "$COMPOSE_FILE" -f "$BACKUP/override.yaml" up -d --pull never || return 1
	else
		timeout --kill-after=5s 120s docker compose -f "$COMPOSE_FILE" up -d --pull never || return 1
	fi
	# Do not announce successful recovery until the restored API and services work.
	deadline=$((SECONDS + RECOVERY_TIMEOUT_SECONDS))
	while ((SECONDS < deadline)); do
		if check; then
			if [[ ! -f /var/lib/npmplus/strict-boot-protection ]]; then
				for binary in iptables ip6tables; do
					command -v "$binary" >/dev/null || continue
					while "$binary" -t raw -C PREROUTING -p tcp -m multiport --dports 80,443 -j NPMPLUS-BOOT >/dev/null 2>&1; do
						"$binary" -t raw -D PREROUTING -p tcp -m multiport --dports 80,443 -j NPMPLUS-BOOT || return 1
					done
					while "$binary" -t raw -C PREROUTING -p udp -m multiport --dports 443 -j NPMPLUS-BOOT >/dev/null 2>&1; do
						"$binary" -t raw -D PREROUTING -p udp -m multiport --dports 443 -j NPMPLUS-BOOT || return 1
					done
					"$binary" -t raw -F NPMPLUS-BOOT >/dev/null 2>&1 || true
					"$binary" -t raw -X NPMPLUS-BOOT >/dev/null 2>&1 || true
				 done
			fi
			log "reverted - failure diagnostics are in $BACKUP/failed-{ps,logs}.txt"
			return 0
		fi
		sleep 2
	done
	return 1
}

# Health check every configured service, Docker health where present, both
# NPMplus listeners and CrowdSec's LAPI. The default public vhost may deny
# unmatched requests (404/444); application health comes from the admin API.
bouncer_http_code() {
	printf 'header = "X-Api-Key: %s"\n' "$1" | curl -sS --connect-timeout 5 --max-time 10 \
		-o /dev/null -w '%{http_code}' --config - 'http://127.0.0.1:8080/v1/decisions?limit=1'
}
machine_http_code() {
	printf '{"machine_id":"npmplus-ui","password":"%s"}' "$1" | curl -sS --connect-timeout 5 --max-time 10 \
		-o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data-binary @- \
		'http://127.0.0.1:8080/v1/watchers/login'
}
check() {
	local svc cid state health key machine_password services
	services=$(timeout --kill-after=5s 20s docker compose -f "$COMPOSE_FILE" config --services) || return 1
	[[ -n "$services" ]] || return 1
	while read -r svc; do
		cid=$(timeout --kill-after=5s 20s docker compose -f "$COMPOSE_FILE" ps -a -q "$svc" 2>/dev/null) || return 1
		[[ -n "$cid" ]] || { log "$svc has no container"; return 1; }
		state=$(timeout --kill-after=5s 20s docker inspect --format '{{.State.Status}}' "$cid") || return 1
		[[ "$state" == "running" ]] || { log "$svc state is $state"; return 1; }
		health=$(timeout --kill-after=5s 20s docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid") || return 1
		[[ "$health" == "none" || "$health" == "healthy" ]] || { log "$svc health is $health"; return 1; }
	done <<<"$services"
	timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/443' || return 1
	curl -fkSs --connect-timeout 5 --max-time 10 https://127.0.0.1:81/api | grep -qE '"status"[[:space:]]*:[[:space:]]*"OK"' || return 1
	if grep -q '^APPSEC_URL=.' /opt/npmplus/crowdsec/crowdsec.conf 2>/dev/null; then
		timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/7422' || return 1
	fi
	if grep -qx crowdsec <<<"$services"; then
		timeout --kill-after=5s 30s docker exec crowdsec cscli lapi status >/dev/null 2>&1 || return 1
		key=$(cat /opt/npmplus/crowdsec/lapi-ui.key 2>/dev/null || true)
		[[ -n "$key" ]] || return 1
		[[ "$(bouncer_http_code "$key")" == "200" ]] || return 1
		key=$(sed -n 's/^API_KEY=//p' /opt/npmplus/crowdsec/crowdsec.conf 2>/dev/null)
		[[ -n "$key" ]] || return 1
		[[ "$(bouncer_http_code "$key")" == "200" ]] || return 1
		machine_password=$(cat /opt/npmplus/crowdsec/lapi-ui-machine.key 2>/dev/null || true)
		[[ -n "$machine_password" ]] || return 1
		[[ "$(machine_http_code "$machine_password")" == "200" ]] || return 1
	fi
	if [[ -f /var/lib/npmplus/installed-firewall-bouncer ]]; then
		systemctl is-active --quiet crowdsec-firewall-bouncer.service || return 1
		local rules
		rules=$(timeout --kill-after=5s 10s iptables-save) || return 1
		grep -Eq '^-A INPUT .*--match-set crowdsec-blacklists src.* -j (DROP|REJECT)$' <<<"$rules" || return 1
		grep -Eq '^-A FORWARD .*--match-set crowdsec-blacklists src.* -j (DROP|REJECT)$' <<<"$rules" || return 1
	fi
}

trap on_wrapper_error ERR
trap on_wrapper_exit EXIT
trap 'log "update interrupted (SIGINT) - recovering"; exit 130' INT
trap 'log "update interrupted (SIGTERM) - recovering"; exit 143' TERM
trap 'exec >>"$DIAGNOSTICS/disconnected.log" 2>&1; log "update disconnected (SIGHUP) - recovering"; exit 129' HUP
trap 'exec >>"$DIAGNOSTICS/disconnected.log" 2>&1; log "update output closed (SIGPIPE) - recovering"; exit 141' PIPE
log "diagnostics: $DIAGNOSTICS"
log "preflight: checking the running stack before touching the previous snapshot"

# Never update a stack that is already incomplete; it would produce an unsafe
# rollback baseline and could bring an intentionally stopped service online.
while read -r svc; do
	cid=$(docker compose -f "$COMPOSE_FILE" ps --status running -q "$svc" 2>/dev/null)
	[[ -n "$cid" ]] || {
		log "pre-update check failed: $svc is not running"
		exit 1
	}
	health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid" 2>/dev/null || true)
	if [[ "$health" == "starting" ]]; then
		log "pre-update check: waiting up to 180 seconds for $svc health"
		for _ in $(seq 1 90); do
			sleep 2
			health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid" 2>/dev/null || true)
			[[ "$health" == "starting" ]] || break
		done
	fi
	[[ "$health" == "none" || "$health" == "healthy" ]] || {
		log "pre-update check failed: $svc health is $health"
		exit 1
	}
done < <(docker compose -f "$COMPOSE_FILE" config --services)
# The default website may deliberately return 404/444 or reject TLS. Check
# its listener independently of that policy, then verify the admin API below.
timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/443' || {
	log "pre-update check failed: public port 443 is not listening"
	exit 1
}
curl -fkSs --connect-timeout 5 --max-time 10 https://127.0.0.1:81/api | grep -qE '"status"[[:space:]]*:[[:space:]]*"OK"' || {
	log "pre-update check failed: admin API is not healthy"
	exit 1
}
if grep -q '^APPSEC_URL=.' /opt/npmplus/crowdsec/crowdsec.conf 2>/dev/null && \
	! timeout 3 bash -c 'exec 3<>/dev/tcp/127.0.0.1/7422'; then
	log "pre-update check failed: AppSec is configured but its listener is not healthy"
	exit 1
fi
check || { log "pre-update check failed: service, credential or enforcement health is not ready"; exit 1; }

# Build a complete snapshot beside the last good one; never overwrite it in place.
mkdir -p /var/backups
SNAPSHOT_STAGE=$(mktemp -d /var/backups/npmplus-update.XXXXXX)
BACKUP=$SNAPSHOT_STAGE
log "snapshot: building $BACKUP; previous last-good remains untouched"
chmod 700 "$BACKUP"
cp -a "$COMPOSE_FILE" "$BACKUP/compose.yaml"
if [[ -e /opt/npmplus/crowdsec/crowdsec.conf ]]; then
	cp -a /opt/npmplus/crowdsec/crowdsec.conf "$BACKUP/crowdsec-bouncer.conf"
fi
if [[ -e /opt/anubis.yaml ]]; then
	cp -a /opt/anubis.yaml "$BACKUP/anubis.yaml"
fi
cp -a "$SETUP" "$BACKUP/setup-npmplus.sh"
for f in npmplus-safe-update npmplus-backup npmplus-crowdsec-heal npmplus-collect-enforcement npmplus-collect-anubis; do
	rm -f "$BACKUP/$f" "$BACKUP/cron-$f"
	if [[ -e "/usr/local/bin/$f" ]]; then
		cp -a "/usr/local/bin/$f" "$BACKUP/$f"
	fi
	if [[ -e "/etc/cron.d/$f" ]]; then
		cp -a "/etc/cron.d/$f" "$BACKUP/cron-$f"
	fi
done
host_security_paths=(
	etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml
	etc/systemd/system/crowdsec-firewall-bouncer.service.d/10-npmplus-container-lapi.conf
	usr/local/sbin/npmplus-wait-for-crowdsec-lapi
	etc/systemd/system/npmplus-crs-control.socket
	etc/systemd/system/npmplus-crs-control.service
	usr/local/lib/npmplus-crs-control.py
	usr/local/lib/npmplus-crs-enable
	etc/systemd/system/npmplus-public.service
	etc/systemd/system/npmplus-cloudflare-origin-lock.service
	etc/systemd/system/npmplus-boot-guard.service
	usr/local/sbin/npmplus-start-protected
	usr/local/sbin/npmplus-cloudflare-origin-lock
	usr/local/sbin/npmplus-boot-guard
	etc/cron.d/npmplus-cloudflare-origin-lock
	var/lib/npmplus/strict-boot-protection
	var/lib/npmplus/cloudflare-origin-lock
	var/lib/npmplus/cloudflare-ips-v4
	var/lib/npmplus/cloudflare-ips-v6
)
host_security_existing=()
for path in "${host_security_paths[@]}"; do
	[[ -e "/$path" ]] && host_security_existing+=("$path")
done
rm -f "$BACKUP/host-security.tar.gz"
if [[ ${#host_security_existing[@]} -gt 0 ]]; then
	tar -czf "$BACKUP/host-security.tar.gz" -C / "${host_security_existing[@]}"
fi
runtime_existing=()
for path in "${runtime_paths[@]}"; do
	[[ ! -e "/opt/npmplus/$path" && ! -L "/opt/npmplus/$path" ]] || runtime_existing+=("$path")
done
if [[ ${#runtime_existing[@]} -gt 0 ]]; then
	tar -czf "$BACKUP/npmplus-runtime.tar.gz" -C /opt/npmplus "${runtime_existing[@]}"
fi

# Take an online sqlite backup before a new image can run migrations. Refuse to
# call an update safe when the rollback database cannot be created.
rm -f "$BACKUP/database.sqlite"
if [[ -f /opt/npmplus/npmplus/database.sqlite ]]; then
	rm -f /opt/npmplus/npmplus/database.pre-update.sqlite
	# a docker exec can transiently lose a race against a container being
	# stopped or recreated by another actor; retry before treating it as a
	# real failure. A stack whose rollback database cannot be created is
	# never updated.
	db_backup_done=false
	for _ in 1 2 3; do
		if docker exec npmplus node -e "const d=require('better-sqlite3')('/data/npmplus/database.sqlite',{readonly:true});d.backup('/data/npmplus/database.pre-update.sqlite').then(()=>d.close())"; then
			db_backup_done=true
			break
		fi
		log "rollback database snapshot exec failed - retrying"
		sleep 5
	done
	if [[ "$db_backup_done" != "true" ]]; then
		log "cannot snapshot the rollback database - aborting before the update"
		exit 1
	fi
	cp -a /opt/npmplus/npmplus/database.pre-update.sqlite "$BACKUP/database.sqlite"
	chmod 600 "$BACKUP/database.sqlite"
	rm -f /opt/npmplus/npmplus/database.pre-update.sqlite
fi

# CrowdSec sqlite/WAL and Anubis bbolt copies must be made while their writers
# are stopped. The brief stop occurs before any image changes and each service
# is restarted immediately after its snapshot.
rm -rf "$BACKUP/crowdsec" "$BACKUP/anubis-data"
for spec in "crowdsec:/opt/crowdsec:crowdsec" "anubis:/opt/anubis-data:anubis-data"; do
	IFS=: read -r svc source name <<<"$spec"
	if docker compose -f "$COMPOSE_FILE" config --services | grep -qx "$svc" && [[ -d "$source" ]]; then
		stopped_svc="$svc"
		docker compose -f "$COMPOSE_FILE" stop "$svc"
		rm -rf "$BACKUP/${name:?}"
		if ! cp -a "$source" "$BACKUP/$name"; then
			log "snapshot copy failed for $svc; restarting its writer before exiting"
			exit 1
		fi
		docker compose -f "$COMPOSE_FILE" start "$svc"
		stopped_svc=""
	fi
done
snapshot_services=$(docker compose -f "$COMPOSE_FILE" config --services)
[[ -n "$snapshot_services" ]] || { log "cannot snapshot an empty Compose service list"; exit 1; }
printf 'services:\n' >"$BACKUP/override.yaml"
while read -r svc; do
	cid=$(docker compose -f "$COMPOSE_FILE" ps -q "$svc")
	[[ -n "$cid" ]] || { log "snapshot lost container $svc; refusing deployment"; exit 1; }
	id=$(docker inspect --format '{{.Image}}' "$cid")
	[[ -n "$id" ]] || { log "snapshot lost image for $svc; refusing deployment"; exit 1; }
	printf '  %s:\n    image: "%s"\n' "$svc" "$id" >>"$BACKUP/override.yaml"
done <<<"$snapshot_services"
printf 'complete\n' >"$BACKUP/complete"
if [[ -e "$LAST_GOOD" ]]; then
	PREVIOUS_BACKUP=$(mktemp -d /var/backups/npmplus-last-good.previous.XXXXXX)
	rmdir "$PREVIOUS_BACKUP"
	mv -- "$LAST_GOOD" "$PREVIOUS_BACKUP"
fi
mv -- "$SNAPSHOT_STAGE" "$LAST_GOOD"
BACKUP=$LAST_GOOD
snapshot_ready=true
SNAPSHOT_STAGE=""
log "snapshot: complete; retained previous snapshot until recovery or update is verified"

log "running update"
if [[ -n "$CANDIDATE" && "$CANDIDATE" != "$SETUP" ]]; then
	# An older candidate pins older image channels over a database already
	# migrated by newer code; the app then crash-loops at startup until the
	# health check reverts. Refuse it while the stack is still healthy.
	candidate_version=$(sed -n 's/^SCRIPT_VERSION="\([^"]*\)".*/\1/p' "$CANDIDATE" 2>/dev/null | head -1) || true
	installed_version=$(sed -n 's/^SCRIPT_VERSION="\([^"]*\)".*/\1/p' "$SETUP" 2>/dev/null | head -1) || true
	if [[ -n "$candidate_version" && -n "$installed_version" && "$candidate_version" != "$installed_version" ]] &&
		[[ "$(printf '%s\n%s\n' "$candidate_version" "$installed_version" | sort -V | tail -1)" == "$installed_version" ]] &&
		[[ "${NPMPLUS_FORCE_DOWNGRADE:-false}" != "true" ]]; then
		log "candidate script v$candidate_version is older than the installed v$installed_version - refusing the downgrade"
		echo "the running stack is untouched; set NPMPLUS_FORCE_DOWNGRADE=true to override" >&2
		exit 1
	fi
	deployment_started=true
	restore_file "$CANDIDATE" "$SETUP"
	chmod 700 "$SETUP"
fi
deployment_started=true
log "deployment: starting supervised update (deadline ${UPDATE_TIMEOUT_SECONDS}s)"
setsid timeout --signal=TERM --kill-after=5s "${UPDATE_TIMEOUT_SECONDS}s" \
	env NPMPLUS_SAFE_UPDATE_ACTIVE=true "$SETUP" --update &
update_pid=$!
wait "$update_pid"
stop_update_child

# crowdsec hub: refresh the detection signatures (parsers/scenarios/collections);
# a container image update alone never touches them and they live outside the image
if docker compose -f "$COMPOSE_FILE" ps --status running --format '{{.Name}}' 2>/dev/null | grep -qx crowdsec; then
	(
	# Scope the deadline to these advisory Docker calls. Keep the repair and hub
	# commands together so the read-only datafile repair always precedes refresh.
	docker() { timeout --kill-after=5s 120s "$(type -P docker)" "$@"; }
	# the image entrypoint bridges its preloaded datafiles into the data dir as
	# absolute symlinks into /staging. Our read_only rootfs makes that target
	# unwritable, so hub upgrade follows the link into an EROFS and aborts the
	# whole upgrade - at container start too, where it is silenced. Replace the
	# links with real files; the entrypoint's own -e guard then leaves them be.
	# A linked directory (trace) becomes a real one for the same reason: anything
	# writing into it would hit the read-only target.
	# The variables below belong to the shell inside CrowdSec.
	# shellcheck disable=SC2016
	docker exec crowdsec sh -c 'cd /var/lib/crowdsec/data && for f in *; do [ -L "$f" ] || continue; if [ -d "$f" ]; then rm -f "$f" && mkdir -p -m 0700 "$f"; else cp -Lpf "$f" "$f.tmp" && mv -f "$f.tmp" "$f"; fi; done' 2>/dev/null || true
	# a hub refresh is advisory and this wrapper runs under set -e: an unreachable
	# hub or an offline box must not fail a healthy update, nor skip the health
	# check below
	docker exec crowdsec cscli hub update || true
	docker exec crowdsec cscli hub upgrade || log "cscli hub upgrade reported failures (kept, check: docker exec crowdsec cscli hub list)"
	)
fi


sleep 30
check || { log "health check not ready; retrying in 60 seconds"; sleep 60; check; }
update_complete=true
log "update healthy - last good snapshot kept in $BACKUP"
EOF
	printf '37 4 1 * * root /usr/local/bin/npmplus-safe-update >>/var/log/npmplus-update.log 2>&1\n' >/etc/cron.d/npmplus-safe-update
	chmod 644 /etc/cron.d/npmplus-safe-update
	touch /var/log/npmplus-update.log && chmod 640 /var/log/npmplus-update.log
else
	echo "safe-update cron NOT installed: copy setup-npmplus.sh to $DATA_DIR/ manually, then rerun" >&2
fi

say "installing daily data backup (keeps the last 7)"
write_root_file /usr/local/bin/npmplus-backup 755 <<'EOF'
#!/bin/bash
# daily npmplus backup. the tar contains the data dir (database, certs, htpasswd
# files), consistent SQLite snapshots, the crowdsec dir and the anubis policy.
# Restore through setup-npmplus.sh --restore so both snapshots replace the live
# database names before services restart and CrowdSec credentials are healed.
set -euo pipefail
umask 077

BACKUP_DIR=/var/backups/npmplus
KEEP=7 # one week of daily backups
LOG=/var/log/npmplus-backup.log
exec >>"$LOG" 2>&1

exec 9>/run/lock/npmplus-maintenance.lock
flock -n 9 || { echo "$(date '+%F %T') another NPMplus maintenance job is already running"; exit 1; }

log() { echo "$(date '+%F %T') $*"; }

# the tars contain private keys and the database, so keep them root-only
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
snapshot=""
archive_tmp=""
cleanup_backup() {
	rm -f /opt/npmplus/npmplus/database.backup.sqlite
	[[ -z "$archive_tmp" ]] || rm -f -- "$archive_tmp"
	[[ -z "$snapshot" ]] || rm -rf -- "$snapshot"
}
trap cleanup_backup EXIT

# A failed online copy must never package a stale previous copy or a torn DB.
rm -f /opt/npmplus/npmplus/database.backup.sqlite
if ! docker exec npmplus node -e "const d=require('better-sqlite3')('/data/npmplus/database.sqlite',{readonly:true});d.backup('/data/npmplus/database.backup.sqlite').then(()=>d.close())" >/dev/null 2>&1; then
	log "backup FAILED (consistent database copy)"
	exit 1
fi

files=(opt/npmplus)
snapshot_args=()
if [[ -d /opt/crowdsec ]]; then
	[[ -f /opt/crowdsec/data/crowdsec.db ]] || { log "backup FAILED (CrowdSec database missing)"; exit 1; }
	image=$(docker inspect --format '{{.Image}}' npmplus)
	[[ "$image" =~ ^sha256:[a-f0-9]{64}$ ]] || { log "backup FAILED (NPMplus image identity)"; exit 1; }
	snapshot=$(mktemp -d "$BACKUP_DIR/.npmplus-backup-XXXXXX")
	mkdir -p "$snapshot/opt/crowdsec/data"
	database_owner=$(stat -c '%u:%g' /opt/crowdsec/data/crowdsec.db)
	chown "$database_owner" "$snapshot/opt/crowdsec/data"
	# Reuse the running image's SQLite driver with a read-only source mount. No
	# protection service is stopped, no network or Docker socket is exposed.
	if ! docker run --rm -i --pull never --network none --read-only --cap-drop ALL \
		--security-opt no-new-privileges --user "$database_owner" --entrypoint node \
		--mount "type=bind,src=/opt/crowdsec/data,dst=/source,readonly" \
		--mount "type=bind,src=$snapshot/opt/crowdsec/data,dst=/snapshot" \
		"$image" --input-type=commonjs - <<'NODE'
const Database = require('better-sqlite3');
async function snapshot() {
    const source = new Database('/source/crowdsec.db', { readonly: true, fileMustExist: true });
    try { await source.backup('/snapshot/crowdsec.backup.db'); }
    finally { source.close(); }
    const copy = new Database('/snapshot/crowdsec.backup.db', { fileMustExist: true });
    try {
        copy.pragma('journal_mode = DELETE');
        if (copy.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('Invalid CrowdSec snapshot');
    } finally { copy.close(); }
}
snapshot().catch((error) => { console.error(error); process.exitCode = 1; });
NODE
	then
		log "backup FAILED (consistent CrowdSec database copy)"
		exit 1
	fi
	[[ -s "$snapshot/opt/crowdsec/data/crowdsec.backup.db" ]] || { log "backup FAILED (CrowdSec snapshot missing)"; exit 1; }
	files+=(opt/crowdsec)
	snapshot_args=(-C "$snapshot" opt/crowdsec/data/crowdsec.backup.db)
fi
[[ -f /opt/anubis.yaml ]] && files+=(opt/anubis.yaml)
ts=$(date +%F-%H%M%S)
out="$BACKUP_DIR/npmplus-$ts.tar.gz"
[[ ! -e "$out" ]] || { log "backup FAILED (archive already exists; retry next second)"; exit 1; }
archive_tmp=$(mktemp "$BACKUP_DIR/.npmplus-backup-XXXXXX")
tar -czf "$archive_tmp" --exclude='opt/npmplus/npmplus/database.sqlite*' \
	--exclude='opt/crowdsec/data/crowdsec.db*' -C / "${files[@]}" "${snapshot_args[@]}" || { log "backup FAILED (tar)"; exit 1; }
chmod 600 "$archive_tmp"
mv -- "$archive_tmp" "$out"
log "backup ok: $out ($(du -h "$out" | cut -f1))"

# roll the oldest off, keep the last KEEP
mapfile -t backups < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'npmplus-*.tar.gz' -printf '%f\n' | sort -r)
for old in "${backups[@]:$KEEP}"; do
	rm -f -- "$BACKUP_DIR/$old"
done
EOF
printf '17 2 * * * root /usr/local/bin/npmplus-backup\n' >/etc/cron.d/npmplus-backup
chmod 644 /etc/cron.d/npmplus-backup
touch /var/log/npmplus-backup.log && chmod 640 /var/log/npmplus-backup.log

# crowdsec's sqlite can roll back on an unclean shutdown and silently kill
# every key registration - that already broke this install's ui and nginx
# bouncer. --update heals it, but only when someone runs it, so verify all
# three keys against the lapi daily and re-register the rejected ones here
say "installing crowdsec key heal (daily cron, log: /var/log/npmplus-crowdsec-heal.log)"
write_root_file /usr/local/bin/npmplus-crowdsec-heal 755 <<'EOF'
#!/bin/bash
set -uo pipefail
# this script only writes bouncer/machine secrets - close the creation race
umask 077

LOG=/var/log/npmplus-crowdsec-heal.log
exec >>"$LOG" 2>&1
log() { echo "$(date '+%F %T') $*"; }
DATA_DIR=/opt/npmplus

docker ps --format '{{.Names}}' 2>/dev/null | grep -qx crowdsec || { log "crowdsec not running, skipped"; exit 0; }

# a native crowdsec steals the lapi port and no heal can help while its
# daemon runs - name the cause instead of failing keys forever
[[ "$(dpkg-query -W -f='${Status}' crowdsec 2>/dev/null || true)" == "install ok installed" ]] && \
	log "WARNING: native crowdsec package installed - if keys keep failing, run crowdsec-doctor.sh"

bouncer_key_works() { # $1 = bouncer key -> 0 when the lapi accepts it
	[[ -n "$1" ]] || return 1
	grep -q '^200' <<< "$(printf 'header = "X-Api-Key: %s"\n' "$1" | \
		curl -sS -m 5 -o /dev/null -w '%{http_code}' --config - \
		"http://127.0.0.1:8080/v1/decisions?limit=1" 2>/dev/null)"
}

machine_key_works() { # $1 = machine id, $2 = password -> 0 on a working login
	[[ -n "$2" ]] || return 1
	grep -q '^200' <<< "$(printf '{"machine_id":"%s","password":"%s"}' "$1" "$2" | \
		curl -sS -m 5 -o /dev/null -w '%{http_code}' -H "Content-Type: application/json" \
		--data-binary @- "http://127.0.0.1:8080/v1/watchers/login" 2>/dev/null)"
}

register_bouncer() { # $1 = name -> key on stdout (empty on failure)
	local key="" _
	# cscli add refuses duplicates, so clear the dead registration first
	docker exec crowdsec cscli bouncers delete "$1" >/dev/null 2>&1 || true
	for _ in $(seq 1 30); do
		key=$(docker exec crowdsec cscli bouncers add "$1" -o raw 2>/dev/null || true)
		[[ -n "$key" ]] && { echo "$key"; return 0; }
		sleep 2
	done
	return 1
}

register_machine() { # $1 = name -> machine password on stdout (empty on failure)
	local out="" password="" _
	for _ in $(seq 1 30); do
		# the yaml goes to stderr on newer cscli and stdout on older, so merge
		out=$(docker exec crowdsec cscli machines add "$1" -a -f - --force 2>&1 || true)
		password=$(sed -n 's/^password:[[:space:]]*//p' <<<"$out" | head -1)
		[[ -n "$password" ]] && { echo "$password"; return 0; }
		sleep 2
	done
	return 1
}

# 1: the read-only bouncer behind the admin UI's live ban view
if [[ ! -s "$DATA_DIR/crowdsec/lapi-ui.key" ]] || ! bouncer_key_works "$(cat "$DATA_DIR/crowdsec/lapi-ui.key" 2>/dev/null)"; then
	log "ui bouncer key rejected - re-registering"
	key=$(register_bouncer npmplus-ui || true)
	if [[ -n "$key" ]]; then
		echo "$key" >"$DATA_DIR/crowdsec/lapi-ui.key"
		chmod 600 "$DATA_DIR/crowdsec/lapi-ui.key"
		log "ui bouncer healed"
	else
		log "ui bouncer heal FAILED"
	fi
fi

# 2: the machine behind unban + alert context (bouncer keys are read-only)
if [[ ! -s "$DATA_DIR/crowdsec/lapi-ui-machine.key" ]] || ! machine_key_works npmplus-ui "$(cat "$DATA_DIR/crowdsec/lapi-ui-machine.key" 2>/dev/null)"; then
	log "ui machine key rejected - re-registering"
	password=$(register_machine npmplus-ui || true)
	if [[ -n "$password" ]]; then
		echo "$password" >"$DATA_DIR/crowdsec/lapi-ui-machine.key"
		chmod 600 "$DATA_DIR/crowdsec/lapi-ui-machine.key"
		log "ui machine healed"
	else
		log "ui machine heal FAILED"
	fi
fi

# 3: the nginx bouncer - a dead key means bans silently stop being enforced,
# so this one also reloads the bouncer after rewriting the key
CONF="$DATA_DIR/crowdsec/crowdsec.conf"
if [[ -s "$CONF" ]]; then
	confkey=$(sed -n 's/^API_KEY=//p' "$CONF")
	if [[ -z "$confkey" ]] || ! bouncer_key_works "$confkey"; then
		log "nginx bouncer key rejected - re-registering"
		key=$(register_bouncer npmplus || true)
		if [[ -n "$key" ]]; then
			sed -i "s|^ENABLED=.*|ENABLED=true|" "$CONF"
			sed -i "s|^API_KEY=.*|API_KEY=$key|" "$CONF"
			docker compose -f "$DATA_DIR/compose.yaml" restart npmplus >/dev/null 2>&1
			log "nginx bouncer healed, npmplus restarted"
		else
			log "nginx bouncer heal FAILED"
		fi
	fi
fi

# 4: the host firewall bouncer - a restored or rolled-back LAPI database rejects
# its key, the bouncer stays dead, and the protected boot gate keeps the public
# ports closed after every reboot until someone heals this by hand
FWCONF=/etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml
if [[ -f /var/lib/npmplus/installed-firewall-bouncer && -s "$FWCONF" ]]; then
	fwkey=$(sed -n 's/^api_key:[[:space:]]*//p' "$FWCONF" | head -1)
	if [[ -z "$fwkey" ]] || ! bouncer_key_works "$fwkey"; then
		log "host firewall bouncer key rejected - re-registering"
		key=$(register_bouncer npmplus-firewall || true)
		if [[ -n "$key" ]]; then
			sed -i "s|^api_key:.*|api_key: $key|" "$FWCONF"
			chmod 600 "$FWCONF"
			systemctl restart crowdsec-firewall-bouncer
			log "host firewall bouncer healed"
			# a bouncer that was dead at boot left the protected gate failed and
			# the public ports closed - only open them once enforcement is
			# actually back: the service active AND its INPUT/FORWARD rules
			# exist, the same standard crowdsec-doctor.sh step 8b applies
			gate_open=false
			for _ in $(seq 1 10); do
				rules=$(iptables-save 2>/dev/null || true)
				if systemctl is-active --quiet crowdsec-firewall-bouncer && \
					grep -Eq '^-A INPUT .*--match-set crowdsec-blacklists src.* -j (DROP|REJECT)$' <<<"$rules" && \
					grep -Eq '^-A FORWARD .*--match-set crowdsec-blacklists src.* -j (DROP|REJECT)$' <<<"$rules"; then
					gate_open=true
					break
				fi
				sleep 1
			done
			if [[ "$gate_open" == "true" ]]; then
				systemctl start npmplus-public.service >/dev/null 2>&1 || true
				log "protected startup re-attempted"
			else
				log "gate left closed - firewall bouncer did not restore its INPUT/FORWARD rules"
			fi
		else
			log "host firewall bouncer heal FAILED"
		fi
	fi
fi

# 5: fail-open posture migration - confs seeded before 2026-09-16 default to
# MODE=live and AppSec passthrough, both of which silently drop enforcement
# while the LAPI or the appsec component is down. Stream mode caches bans
# locally and deny fails AppSec closed, so migrate both. An operator who wants
# the old behavior opts out once: touch $DATA_DIR/crowdsec/keep-fail-open
CONF="$DATA_DIR/crowdsec/crowdsec.conf"
if [[ -s "$CONF" && ! -e "$DATA_DIR/crowdsec/keep-fail-open" ]]; then
	migrated=""
	if grep -q '^MODE=live$' "$CONF"; then
		sed -i 's|^MODE=.*|MODE=stream|' "$CONF"
		migrated="mode=live->stream"
	fi
	# only tighten the failure action when AppSec is actually wired
	if grep -q '^APPSEC_URL=http' "$CONF" && grep -q '^APPSEC_FAILURE_ACTION=passthrough$' "$CONF"; then
		sed -i 's|^APPSEC_FAILURE_ACTION=.*|APPSEC_FAILURE_ACTION=deny|' "$CONF"
		migrated="$migrated${migrated:+ }appsec=passthrough->deny"
	fi
	# deny is inert without FALLBACK_REMEDIATION: the lua bouncer maps an AppSec
	# failure to that value, and a missing key lets every remediation branch in
	# Allow() fall through to "allow" - a silently fail-open outage posture.
	# Present values are left alone: captcha is a deliberate choice, and the lua
	# bouncer coerces anything invalid to ban anyway.
	if grep -q '^APPSEC_URL=http' "$CONF" && ! grep -q '^FALLBACK_REMEDIATION=' "$CONF"; then
		printf '\nFALLBACK_REMEDIATION=ban\n' >>"$CONF"
		migrated="$migrated${migrated:+ }fallback-remediation=seeded"
	fi
	if [[ -n "$migrated" ]]; then
		docker compose -f "$DATA_DIR/compose.yaml" restart npmplus >/dev/null 2>&1
		log "migrated fail-open posture: $migrated (npmplus restarted)"
	fi
fi
EOF
printf '42 2 * * * root /usr/local/bin/npmplus-crowdsec-heal\n' >/etc/cron.d/npmplus-crowdsec-heal
chmod 644 /etc/cron.d/npmplus-crowdsec-heal
touch /var/log/npmplus-crowdsec-heal.log && chmod 640 /var/log/npmplus-crowdsec-heal.log

# honeypot -> crowdsec bridge: installed here (not just at fresh setup) so
# improvements like a longer ban duration reach existing installs on --update
if grep -q "container_name: crowdsec" "$COMPOSE_FILE" && grep -q "container_name: npmplus-anubis" "$COMPOSE_FILE"; then
	say "installing honeypot -> crowdsec auto-ban (every 5 min via cron)"
	write_root_file /usr/local/bin/anubis-honeypot-ban 755 <<'EOF'
#!/bin/bash
# Ban addresses recorded by the honeypot policy. Keep failed entries pending;
# a readable log alone does not prove that CrowdSec accepted the bans.
set -euo pipefail
export LC_ALL=C
LOG=/opt/anubis-data/anubis/honeypot.addrs
STATE=/opt/anubis-data/anubis-honeypot.pos
PREFIX=/opt/anubis-data/anubis-honeypot.prefix
STATUS=/opt/anubis-data/anubis/honeypot-bridge.json
JOURNAL=/opt/anubis-data/anubis/honeypot-attempts.log
exec 9>/run/lock/anubis-honeypot-ban.lock
flock -n 9 || exit 0
applied=0 failed=0 invalid=0 pending=0 state=waiting
record_attempt() {
	printf '%s %s %s %s\n' "$(date +%s%3N)" "$1" "$2" "$(cat /proc/sys/kernel/random/uuid)" >>"$JOURNAL"
	chmod 644 "$JOURNAL"
}
# Invoked by the EXIT trap below.
# shellcheck disable=SC2329
publish_status() {
	local result=$? tmp
	trap - EXIT
	[[ -d "$(dirname "$STATUS")" ]] || return "$result"
	if [[ -f "$JOURNAL" ]]; then
		tmp=$(mktemp "${JOURNAL}.XXXXXX")
		tail -n 2000 "$JOURNAL" >"$tmp"
		chmod 644 "$tmp"
		mv -f -- "$tmp" "$JOURNAL"
	fi
	[[ "$result" == 0 ]] || state=failed
	tmp=$(mktemp "${STATUS}.XXXXXX") || return "$result"
	printf '{"checked_at":%s,"status":"%s","applied":%s,"failed":%s,"invalid":%s,"pending_bytes":%s}\n' \
		"$(date +%s)000" "$state" "$applied" "$failed" "$invalid" "$pending" >"$tmp"
	chmod 644 "$tmp"
	mv -f -- "$tmp" "$STATUS"
	return "$result"
}
trap publish_status EXIT
[ -s "$LOG" ] || exit 0
[[ "$(stat -c %s "$LOG")" -le 524288 ]] || exit 1
pos=$(cat "$STATE" 2>/dev/null || echo 0)
[[ "$pos" =~ ^[0-9]{1,12}$ ]] || exit 1
pos=$((10#$pos))
batch=$(mktemp "${STATE}.batch.XXXXXX")
# Process an immutable bounded snapshot. A fingerprint catches truncate/regrow
# cycles that a size-only cursor would miss. Replays are safer than lost bans.
head -c 524288 "$LOG" >"$batch"
size=$(stat -c %s "$batch")
[ "$pos" -gt "$size" ] && pos=0
if [[ -s "$PREFIX" ]] && [[ "$(head -c "$pos" "$batch" | sha256sum | cut -d' ' -f1)" != "$(cat "$PREFIX")" ]]; then
	pos=0
fi
state=idle
pending=$((size - pos))
while IFS= read -r ip; do
	case "$ip" in
		''|*[!0-9a-fA-F.:]*) invalid=$((invalid + 1)) ;;
		*)
			if ! docker exec crowdsec cscli decisions add --ip "$ip" --duration 7d --reason anubis-honeypot >/dev/null 2>&1; then
				failed=$((failed + 1))
				record_attempt failed "$ip" || true
				break
			fi
			applied=$((applied + 1))
			record_attempt accepted "$ip" || true
			;;
	esac
	pos=$((pos + ${#ip} + 1))
done < <(tail -c +$((pos + 1)) "$batch")
pending=$((size - pos))
tmp=$(mktemp "${PREFIX}.XXXXXX")
head -c "$pos" "$batch" | sha256sum | cut -d' ' -f1 >"$tmp"
mv -f -- "$tmp" "$PREFIX"
rm -f -- "$batch"
tmp=$(mktemp "${STATE}.XXXXXX")
printf '%s\n' "$pos" >"$tmp"
mv -f -- "$tmp" "$STATE"
[[ "$applied" == 0 && "$invalid" == 0 ]] || state=applied
[[ "$failed" == 0 ]] || exit 1
EOF
	printf '*/5 * * * * root /usr/local/bin/anubis-honeypot-ban\n' >/etc/cron.d/anubis-honeypot
	chmod 644 /etc/cron.d/anubis-honeypot
fi
if grep -q "container_name: npmplus-anubis" "$COMPOSE_FILE"; then
	write_root_file /usr/local/bin/npmplus-collect-anubis 755 <<'EOF'
#!/bin/bash
# Read the private container metrics listener without publishing port 9090.
set -euo pipefail
exec 9>/run/lock/npmplus-collect-anubis.lock
flock -n 9 || exit 0
directory=/opt/anubis-data/anubis
[[ -d "$directory" ]] || exit 0
address=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{"\n"}}{{end}}' npmplus-anubis | awk '/^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ && !found { print; found=1 }')
[[ "$address" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
tmp=$(mktemp "$directory/anubis-metrics.XXXXXX")
trap 'rm -f -- "$tmp"' EXIT
curl --noproxy '*' --fail --silent --show-error --max-time 5 --max-filesize 524288 "http://$address:9090/metrics" | head -c 524289 >"$tmp"
[[ "$(stat -c %s "$tmp")" -le 524288 ]] || exit 1
chmod 644 "$tmp"
mv -f -- "$tmp" "$directory/anubis-metrics.prom"
EOF
	printf '* * * * * root /usr/local/bin/npmplus-collect-anubis\n' >/etc/cron.d/npmplus-collect-anubis
	chmod 644 /etc/cron.d/npmplus-collect-anubis
fi
}

# --- dependencies (debian/ubuntu) ------------------------------------------------
if ! command -v curl >/dev/null; then
	if confirm "curl is missing - install it via apt?" "y"; then
		apt-get update -qq && apt-get install -y -qq curl
	else
		echo "curl is required" >&2; exit 1
	fi
fi
if ! command -v docker >/dev/null; then
	if confirm "docker is missing - install it via get.docker.com (official script)?" "y"; then
		run_verified_script "$DOCKER_INSTALL_URL" "$DOCKER_INSTALL_SHA256"
	else
		echo "docker is required" >&2; exit 1
	fi
fi
if ! docker compose version >/dev/null 2>&1; then
	echo "docker compose plugin is required (apt: docker-compose-plugin / docker.io)" >&2
	exit 1
fi
# container restart policies only fire once the daemon is up: without this, a
# reboot leaves the whole stack down until someone starts docker by hand
if command -v systemctl >/dev/null; then
	systemctl enable docker.service >/dev/null 2>&1 || true
	# The daemon must not snapshot an empty /etc/resolv.conf into host-networked
	# containers. network-online.target is a no-op on some ifupdown/dhcpcd hosts,
	# so also put an explicit resolver-file gate in Docker's startup path.
	if systemctl is-active --quiet systemd-networkd.service; then
		systemctl enable systemd-networkd-wait-online.service >/dev/null 2>&1 || true
	elif systemctl is-active --quiet NetworkManager.service; then
		systemctl enable NetworkManager-wait-online.service >/dev/null 2>&1 || true
	fi
	write_root_file /usr/local/sbin/npmplus-wait-for-dns 755 <<'EOF'
#!/bin/sh
# Docker copies the host resolver file into existing containers when it starts.
# Wait until DHCP/resolvconf has published at least one server. This intentionally
# checks configuration rather than an Internet hostname, so an offline LAN can
# still start Docker and serve existing proxy routes.
resolver_file=${NPMPLUS_RESOLV_CONF:-/etc/resolv.conf}
if ! awk '$1 == "nameserver" && $2 != "" { found=1; exit } END { exit !found }' \
	"$resolver_file" 2>/dev/null; then
	echo "npmplus: waiting for a nameserver in $resolver_file before Docker starts" >&2
	until awk '$1 == "nameserver" && $2 != "" { found=1; exit } END { exit !found }' \
		"$resolver_file" 2>/dev/null; do
		sleep 1
	done
fi
EOF
	mkdir -p /etc/systemd/system/docker.service.d
	cat >/etc/systemd/system/docker.service.d/10-wait-for-dns.conf <<'UNIT'
[Unit]
After=network-online.target nss-lookup.target systemd-resolved.service dhcpcd.service
Wants=network-online.target

[Service]
ExecStartPre=/usr/local/sbin/npmplus-wait-for-dns
UNIT
	systemctl daemon-reload >/dev/null 2>&1 || true
fi

# Compare this file with GitHub. The remote copy is never executed here. A
# newer version blocks --update so unattended automation cannot keep deploying
# stale host logic; offline checks remain best-effort.
remote_script=$(fetch "$SELF_URL" 2>/dev/null) || remote_script=""
latest_version=$(sed -n 's/^SCRIPT_VERSION="\([^"]*\)".*/\1/p' <<<"$remote_script" | head -1)
remote_hash=""
local_hash=""
if [[ -n "$remote_script" ]]; then
	remote_hash=$(printf '%s\n' "$remote_script" | sha256sum | cut -d' ' -f1)
	[[ -f "$0" ]] && local_hash=$(sha256sum "$0" | cut -d' ' -f1)
fi
if [[ -n "$latest_version" && "$(printf '%s\n%s\n' "$SCRIPT_VERSION" "$latest_version" | sort -V | tail -1)" == "$latest_version" && "$latest_version" != "$SCRIPT_VERSION" ]]; then
	say "notice: this script is v$SCRIPT_VERSION, GitHub has newer v$latest_version"
	echo "review and re-download it first:"
	echo "  wget -qO setup-npmplus.sh $SELF_URL"
	if [[ "${1:-}" == "--update" && "${NPMPLUS_ALLOW_STALE_SCRIPT:-false}" != "true" ]]; then
		echo "update stopped: set NPMPLUS_ALLOW_STALE_SCRIPT=true only if you intentionally accept the old logic" >&2
		exit 1
	fi
elif [[ -n "$remote_hash" && -n "$local_hash" && "$latest_version" == "$SCRIPT_VERSION" && "$remote_hash" != "$local_hash" ]]; then
	echo "warning: GitHub has different content with the same SCRIPT_VERSION; review before updating" >&2
	[[ "${1:-}" != "--update" || "${NPMPLUS_ALLOW_STALE_SCRIPT:-false}" == "true" ]] || exit 1
fi

say "NPMplus interactive setup"

# --update: no prompts, just pull latest images and redeploy the existing install
if [[ "${1:-}" == "--update" ]]; then
	if [[ ! -s "$COMPOSE_FILE" ]]; then
		echo "no existing install at $COMPOSE_FILE - run without --update first" >&2
		exit 1
	fi
	# A release script older than the installed one would rewrite the
	# safe-update wrapper and pin older image channels over a database
	# already migrated by newer code; refuse it while the stack is still
	# healthy, before any tooling or wrapper refresh runs.
	installed_version=$(sed -n 's/^SCRIPT_VERSION="\([^"]*\)".*/\1/p' "$DATA_DIR/setup-npmplus.sh" 2>/dev/null | head -1) || true
	if [[ -n "$installed_version" && "$installed_version" != "$SCRIPT_VERSION" ]] &&
		[[ "$(printf '%s\n%s\n' "$SCRIPT_VERSION" "$installed_version" | sort -V | tail -1)" == "$installed_version" ]] &&
		[[ "${NPMPLUS_FORCE_DOWNGRADE:-false}" != "true" ]]; then
		echo "this setup script v$SCRIPT_VERSION is older than the installed v$installed_version - refusing the downgrade" >&2
		echo "the running stack is untouched; re-download the current script, or set NPMPLUS_FORCE_DOWNGRADE=true to override" >&2
		exit 1
	fi
	# this unattended path aborts on any unguarded failing command; name the
	# failing command and line so an aborted update is never silent. When it
	# runs as the wrapper's child, the wrapper's revert and failed-*.txt
	# diagnostics take over from here.
	# Invoked by the ERR trap below.
	# shellcheck disable=SC2329
	on_update_abort() {
		local rc=$? line=${BASH_LINENO[0]} cmd="$BASH_COMMAND"
		printf 'update ABORTED: %s failed with exit %s (script line %s)\n' "$cmd" "$rc" "$line" >&2
	}
	trap on_update_abort ERR
	# RC-era retries could leave the package and our generated configuration in
	# place without the ownership marker when the binary already existed. Adopt
	# only installations carrying both the NPMplus Compose service and our config
	# signature; the marker also records that uninstall may remove this package.
	adopt_legacy_installer_firewall_bouncer
	if [[ "$ENABLE_APPSEC_ON_UPDATE" == "true" || "$ENABLE_CRS_ON_UPDATE" == "true" ]] && ! grep -q "container_name: crowdsec" "$COMPOSE_FILE"; then
		echo "cannot enable AppSec because this installation has no CrowdSec service" >&2
		exit 1
	fi
	if [[ "$ENABLE_ANUBIS_CATCHALL_ON_UPDATE" == "true" ]] && ! grep -q "npmplus-anubis" "$COMPOSE_FILE"; then
		echo "cannot enable the anubis catch-all because this installation has no anubis service" >&2
		exit 1
	fi
	if [[ "$ENABLE_STRICT_BOOT_ON_UPDATE" == "true" ]] && [[ ! -f /var/lib/npmplus/installed-firewall-bouncer ]]; then
		echo "cannot enable strict boot protection without the installer-managed firewall bouncer" >&2
		exit 1
	fi
	if [[ "$ENABLE_CF_ORIGIN_LOCK_ON_UPDATE" == "true" ]] && ! grep -q 'TRUST_CLOUDFLARE=true' "$COMPOSE_FILE"; then
		echo "cannot enable the Cloudflare origin lock: this install does not trust Cloudflare proxy headers" >&2
		echo "reconfigure first and answer yes only when every public hostname is orange-clouded" >&2
		exit 1
	fi
	if [[ "$ENABLE_CF_ORIGIN_LOCK_ON_UPDATE" == "true" && \
		! -f /var/lib/npmplus/strict-boot-protection && "$ENABLE_STRICT_BOOT_ON_UPDATE" != "true" ]]; then
		echo "the Cloudflare origin lock requires strict boot protection to avoid an unfiltered startup window" >&2
		exit 1
	fi
	# Initial credentials are one-time bootstrap inputs. Remove legacy inline
	# values before the safe-update wrapper snapshots compose.yaml, so neither
	# the live file nor the new last-good backup retains the password. Older
	# installs may still have the deleted /run secret bound into their container;
	# recreate it from sanitized Compose so it can survive the next reboot.
	scrub_bootstrap_admin_credentials
	if npmplus_uses_bootstrap_secret_mount; then
		say "repairing stale one-time administrator secret mount"
		if ! recreate_npmplus_without_bootstrap_secret; then
			npmplus_uses_bootstrap_secret_mount || erase_bootstrap_admin_secret
			exit 1
		fi
	fi
	erase_bootstrap_admin_secret
	# Make manual updates use the same transactional snapshot/health/revert path
	# as cron. The environment flag is set only by that wrapper to avoid recursion.
	if [[ "${NPMPLUS_SAFE_UPDATE_ACTIVE:-false}" != "true" ]]; then
		# Repair host services before the safe updater judges the current install.
		# Older LAN sockets raced DHCP, while v1.30 wrote an incomplete firewall
		# bouncer config that current packages reject.
		repair_admin_lan_proxy
		repair_installer_firewall_bouncer
		# Older wrappers either cannot hand off a freshly downloaded candidate or
		# overwrite themselves in place during a nested tooling refresh. Replace
		# them before delegation; this also repairs a missing execute bit.
		if [[ ! -x /usr/local/bin/npmplus-safe-update ]] || \
			! grep -qx '# NPMPLUS_SAFE_UPDATE_WRAPPER_VERSION=10' /usr/local/bin/npmplus-safe-update; then
			install_host_tooling
		fi
		# Repair the v1.6 root-owned Anubis bind mount before the wrapper checks
		# that every service is healthy. Restart only an already crash-looping
		# container; an intentionally stopped service remains stopped.
		if docker inspect npmplus-anubis >/dev/null 2>&1; then
			ANUBIS_CURRENT_IMAGE=$(docker inspect --format '{{.Config.Image}}' npmplus-anubis)
			prepare_anubis_data "$ANUBIS_CURRENT_IMAGE"
			migrate_anubis_honeypot_mount
			if [[ "$ANUBIS_DATA_REPAIRED" == "true" ]] || \
				[[ "$(docker inspect --format '{{.State.Restarting}}' npmplus-anubis)" == "true" ]]; then
				docker restart npmplus-anubis >/dev/null
			fi
		fi
		# The old nested file mount can leave npmplus unable to start. Once its
		# compose entry is migrated, recreate only that container before the safe
		# updater evaluates the healthy baseline. Also recover a stopped container
		# when an operator already applied the corrected mount by hand.
		npmplus_mount_needs_recreate="$ANUBIS_MOUNT_MIGRATED"
		if [[ "$npmplus_mount_needs_recreate" != "true" ]] && \
			grep -Fq '/opt/anubis-data/anubis:/run/npmplus-anubis:ro' "$COMPOSE_FILE" && \
			docker inspect npmplus >/dev/null 2>&1 && \
			[[ "$(docker inspect --format '{{.State.Running}}' npmplus)" != "true" ]]; then
			npmplus_mount_needs_recreate="true"
		fi
		if [[ "$npmplus_mount_needs_recreate" == "true" ]]; then
			docker compose -f "$COMPOSE_FILE" up -d --no-deps --force-recreate npmplus
			mount_repaired=false
			for _ in $(seq 1 180); do
				if [[ "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' npmplus)" == "healthy" ]]; then
					mount_repaired=true
					break
				fi
				sleep 1
			done
			if [[ "$mount_repaired" != "true" ]]; then
				docker logs --tail 100 npmplus >&2 || true
				echo "npmplus did not become healthy after the Anubis mount repair" >&2
				exit 1
			fi
		fi
		# Docker can snapshot an empty host resolv.conf into this host-networked
		# container during boot. Its nginx retry cannot see the host file recover
		# because Docker's copy stays empty. Repair that broken resolver before the
		# safe-update wrapper evaluates the rollback baseline.
		if docker inspect npmplus >/dev/null 2>&1 && \
			! docker exec npmplus awk '$1 == "nameserver" && $2 != "" { found=1; exit } END { exit !found }' /etc/resolv.conf >/dev/null 2>&1 && \
			awk '$1 == "nameserver" && $2 != "" { found=1; exit } END { exit !found }' /etc/resolv.conf; then
			say "repairing npmplus container created with an empty boot resolver"
			docker compose -f "$COMPOSE_FILE" up -d --no-deps --force-recreate npmplus
			repaired=false
			for _ in $(seq 1 180); do
				if [[ "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' npmplus)" == "healthy" ]]; then
					repaired=true
					break
				fi
				sleep 1
			done
			if [[ "$repaired" != "true" ]]; then
				docker logs --tail 100 npmplus >&2 || true
				echo "npmplus resolver repair did not become healthy" >&2
				exit 1
			fi
		fi
		candidate=$(readlink -f "$0")
		chmod 700 "$candidate"
		NPMPLUS_ENABLE_APPSEC_ON_UPDATE="$ENABLE_APPSEC_ON_UPDATE" \
			NPMPLUS_ENABLE_CRS_ON_UPDATE="$ENABLE_CRS_ON_UPDATE" \
			NPMPLUS_ENABLE_STRICT_BOOT_ON_UPDATE="$ENABLE_STRICT_BOOT_ON_UPDATE" \
			NPMPLUS_ENABLE_CF_ORIGIN_LOCK_ON_UPDATE="$ENABLE_CF_ORIGIN_LOCK_ON_UPDATE" \
			NPMPLUS_SETUP_CANDIDATE="$candidate" exec /usr/local/bin/npmplus-safe-update
	fi
	say "updating"
	# Resolve update channels once, then persist immutable digests in compose.
	# Later registry tag movement cannot silently change a deployed stack.
	NPMPLUS_IMAGE=$(pin_image "$NPMPLUS_IMAGE_CHANNEL")
	set_compose_service_image npmplus "$NPMPLUS_IMAGE"
	if grep -q "container_name: crowdsec" "$COMPOSE_FILE"; then
		CROWDSEC_IMAGE=$(pin_image "$CROWDSEC_IMAGE_CHANNEL")
		set_compose_service_image crowdsec "$CROWDSEC_IMAGE"
		ensure_crowdsec_metrics_port
		normalize_crowdsec_appsec_acquisition
		converge_bouncer_fail_closed_defaults
		if [[ "$ENABLE_APPSEC_ON_UPDATE" == "true" || "$ENABLE_CRS_ON_UPDATE" == "true" ]]; then
			enable_crowdsec_appsec
		fi
		[[ "$ENABLE_CRS_ON_UPDATE" != "true" ]] || enable_crowdsec_crs_observation
		# every appsec-enabled install converges on the docs bot-challenge
		# posture: an appsec acquisition is present
		if grep -qE '^source:[[:space:]]*appsec[[:space:]]*$' "$CROWDSEC_DIR/conf/acquis.d/npmplus.yaml" 2>/dev/null; then
			# Optional hardening: an operator-custom AppSec list makes the merge
			# refuse (its stderr names the file). The monthly update must still
			# complete and roll forward the rest of the stack.
			enable_crowdsec_bot_challenge || echo "warning: bot challenge incomplete - run: setup-npmplus.sh --update" >&2
		fi
	fi
	if grep -q "container_name: npmplus-caddy" "$COMPOSE_FILE"; then
		CADDY_IMAGE=$(pin_image "$CADDY_IMAGE_CHANNEL")
		set_compose_service_image npmplus-caddy "$CADDY_IMAGE"
	fi
	# refresh the generated host tooling (safe-update, backup, key heal) so
	# improvements reach existing installs, not just fresh ones
	install_host_tooling
	repair_admin_lan_proxy
	# Resolve the scanned fork image first, then fetch its exact upstream policy.
	if grep -q "npmplus-anubis" "$COMPOSE_FILE"; then
		ANUBIS_IMAGE=$(pin_image "$ANUBIS_IMAGE_CHANNEL")
		read_anubis_image_metadata "$ANUBIS_IMAGE"
		set_compose_service_image anubis "$ANUBIS_IMAGE"
		# keep the catchall choice from the existing policy unless explicitly
		# requested for this update
		CATCHALL="n"
		grep -q "name: everything-else" /opt/anubis.yaml 2>/dev/null && CATCHALL="y"
		[[ "$ENABLE_ANUBIS_CATCHALL_ON_UPDATE" != "true" ]] || CATCHALL="y"
		say "anubis -> $ANUBIS_VERSION (policy refreshed)"
		anubis_policy "$ANUBIS_VERSION" "$CATCHALL" "$ANUBIS_SOURCE_REVISION"
	fi
	grep -q "container_name: crowdsec" "$COMPOSE_FILE" && harden_auxiliary_service crowdsec crowdsec
	grep -q "container_name: npmplus-anubis" "$COMPOSE_FILE" && harden_auxiliary_service anubis anubis
	grep -q "container_name: npmplus-caddy" "$COMPOSE_FILE" && harden_auxiliary_service npmplus-caddy caddy
	sed -i 's/no-new-privileges:true/no-new-privileges=true/g' "$COMPOSE_FILE"
	if [[ -f /var/lib/npmplus/strict-boot-protection || "$ENABLE_STRICT_BOOT_ON_UPDATE" == "true" ]]; then
		configure_strict_boot_protection
	fi
	if [[ -f /var/lib/npmplus/cloudflare-origin-lock || "$ENABLE_CF_ORIGIN_LOCK_ON_UPDATE" == "true" ]]; then
		configure_cloudflare_origin_lock
	fi
	# installs made before the crowdsec UI page existed have no bouncer
	# key for it - backfill instead of showing "not wired" in the admin UI.
	# a present but rejected key means crowdsec's db lost the registration
	# (unclean shutdown rolled the sqlite back) - re-register then too
	if grep -q "container_name: crowdsec" "$COMPOSE_FILE"; then
		# a native crowdsec steals 127.0.0.1:8080 from the container and no
		# key heal can help while it exists - sweep before healing
		remove_native_crowdsec
		if [[ ! -s "$DATA_DIR/crowdsec/lapi-ui.key" ]] || ! bouncer_key_works "$(cat "$DATA_DIR/crowdsec/lapi-ui.key" 2>/dev/null)"; then
			say "registering the admin UI bouncer (crowdsec live ban view)"
			UIKEY=$(register_bouncer npmplus-ui || true)
			if [[ -n "$UIKEY" ]]; then
				mkdir -p "$DATA_DIR/crowdsec"
				echo "$UIKEY" >"$DATA_DIR/crowdsec/lapi-ui.key"
				chmod 600 "$DATA_DIR/crowdsec/lapi-ui.key"
			fi
		fi
		# same for the machine the unban action and alert context need;
		# bouncer keys are read-only in the lapi, those two need a machine login
		if [[ ! -s "$DATA_DIR/crowdsec/lapi-ui-machine.key" ]] || ! machine_key_works npmplus-ui "$(cat "$DATA_DIR/crowdsec/lapi-ui-machine.key" 2>/dev/null)"; then
			say "registering the admin UI machine (crowdsec unban + alert context)"
			UIPASSWORD=$(register_machine npmplus-ui || true)
			if [[ -n "$UIPASSWORD" ]]; then
				mkdir -p "$DATA_DIR/crowdsec"
				echo "$UIPASSWORD" >"$DATA_DIR/crowdsec/lapi-ui-machine.key"
				chmod 600 "$DATA_DIR/crowdsec/lapi-ui-machine.key"
			fi
		fi
		# the nginx bouncer: installs from before the "-o raw" fix never got a
		# key (crowdsec saw alerts but nothing was enforced at the proxy), and a
		# rejected key is worse - bans silently stop being enforced, no error
		# anywhere. empty or dead -> (re-)register, the bouncer reloads on restart
		CONF="$DATA_DIR/crowdsec/crowdsec.conf"
		if [[ -s "$CONF" ]]; then
			CONFKEY=$(sed -n 's/^API_KEY=//p' "$CONF")
			if [[ -z "$CONFKEY" ]] || ! bouncer_key_works "$CONFKEY"; then
				say "(re-)registering the nginx bouncer (bans must stay enforced)"
				KEY=$(register_bouncer npmplus || true)
				if [[ -n "$KEY" ]]; then
					sed -i "s|^ENABLED=.*|ENABLED=true|" "$CONF"
					sed -i "s|^API_KEY=.*|API_KEY=$KEY|" "$CONF"
					say "restarting npmplus to load the bouncer"
					docker compose -f "$COMPOSE_FILE" restart npmplus
				fi
			fi
		fi
	fi
	docker compose -f "$COMPOSE_FILE" pull
	# Docker can briefly retain a published port while replacing its old
	# container (most often Caddy on port 80). Give that release race one
	# bounded retry; a real port conflict still fails and triggers rollback.
	if ! docker compose -f "$COMPOSE_FILE" up -d; then
		say "deployment did not start cleanly - retrying once after Docker releases ports"
		sleep 3
		docker compose -f "$COMPOSE_FILE" up -d
	fi
	activate_installer_firewall_bouncer
	if [[ -f /var/lib/npmplus/cloudflare-origin-lock ]]; then
		if systemctl is-active --quiet npmplus-cloudflare-origin-lock.service; then
			say "refreshing the Cloudflare origin lock (deadline 180 seconds)"
			timeout --kill-after=5s 180s /usr/local/sbin/npmplus-cloudflare-origin-lock refresh
		else
			systemctl start npmplus-cloudflare-origin-lock.service
		fi
		systemctl is-active --quiet npmplus-cloudflare-origin-lock.service
	fi
	if [[ -f /var/lib/npmplus/strict-boot-protection ]]; then
		say "waiting for protected startup; an unhealthy container triggers rollback"
		systemctl restart npmplus-public.service
		systemctl is-active --quiet npmplus-public.service
	fi
	run_host_detection_pass
	say "update done - check: docker compose -f $COMPOSE_FILE ps"
	exit 0
fi

TZ=$(ask "Timezone (TZ identifier, e.g. Europe/Berlin)" "$(cat /etc/timezone 2>/dev/null || echo UTC)")
ADMIN_EMAIL=$(ask "Initial admin email (empty = use setup wizard)" "")
ADMIN_PASSWORD=$(askpw "Initial admin password (empty = use setup wizard)" "")
if [[ -n "$ADMIN_EMAIL" && -z "$ADMIN_PASSWORD" ]] || [[ -z "$ADMIN_EMAIL" && -n "$ADMIN_PASSWORD" ]]; then
	echo "initial admin email and password must either both be set or both be empty" >&2
	exit 1
fi

USE_CROWDSEC="n"; confirm "Enable crowdsec?" "y" && USE_CROWDSEC="y"
USE_APPSEC="n"
USE_FWBOUNCER="n"
USE_STRICT_BOOT="n"
if [[ "$USE_CROWDSEC" == "y" ]]; then
	USE_APPSEC="y" # rigid default (2026-12-24); escape hatches: per-host toggle + IP exclusion
	confirm "Enable the crowdsec firewall bouncer (kernel-level IP bans)?" "y" && USE_FWBOUNCER="y"
	if [[ "$USE_FWBOUNCER" == "y" ]]; then
		confirm "Keep public ports closed during boot until CrowdSec is enforcing bans?" "y" && USE_STRICT_BOOT="y"
	fi
fi
USE_ANUBIS="n"; confirm "Enable anubis (anti-bot proof-of-work)?" "y" && USE_ANUBIS="y"
CHALLENGE_ALL="n"
if [[ "$USE_ANUBIS" == "y" ]]; then
	# strongest anti-bot, but breaks non-browser clients (APIs, RSS, uptime
	# monitors). Safe for general reverse-proxy use only as an explicit opt-in,
	# which --update --enable-anubis-catchall also provides for existing installs.
	confirm "Challenge everything not matched by any rule?" "n" && CHALLENGE_ALL="y"
fi
USE_CADDY="n"; confirm "Enable caddy (port 80 -> https redirect, so NPMplus only serves https)?" "n" && USE_CADDY="y"
# orange cloud only: with plain dns the visitor ips arrive directly and must NOT be
# taken from cloudflare headers (spoofable by anyone then)
USE_CF="n"; confirm "Are your sites proxied through Cloudflare (orange cloud)?" "y" && USE_CF="y"
USE_CF_ORIGIN_LOCK="n"
if [[ "$USE_CF" == "y" && "$USE_STRICT_BOOT" == "y" ]]; then
	echo "  Optional: direct public access will be blocked; every public DNS record must stay orange-clouded."
	confirm "Lock ports 80/443 to Cloudflare and your private LAN?" "n" && USE_CF_ORIGIN_LOCK="y"
fi
USE_HOST_NETWORK="n"
confirm "Use host networking (only needed when proxy targets use host localhost/127.0.0.1)?" "n" && USE_HOST_NETWORK="y"

# HTTP/3 is always available in NPMplus (enable per host in the UI); it needs 443/udp.
USE_UFW="n"
EXPOSE_ADMIN="n"
ADMIN_BIND_IP=""
ADMIN_LAN_CIDR=""
SSH_FROM=""
ALLOW_HTTP="n"
if ! command -v ufw >/dev/null; then
	if confirm "ufw is not installed - install it via apt?" "y"; then
		apt-get update -qq && apt-get install -y -qq ufw
	else
		echo "skipping host firewall setup" >&2
	fi
fi
if command -v ufw >/dev/null; then
	confirm "Configure UFW firewall (443/tcp+udp public, SSH+admin UI on the private LAN)?" "y" && USE_UFW="y"
	if [[ "$USE_UFW" == "y" ]]; then
		if confirm "Allow the admin UI on port 81 from your private LAN?" "y"; then
			DETECTED_LAN_IP=$(detect_private_lan_ipv4 || true)
			DETECTED_LAN_CIDR=$(detect_private_lan_cidr || true)
			if [[ -z "$DETECTED_LAN_IP" || -z "$DETECTED_LAN_CIDR" ]]; then
				echo "could not detect a private IPv4 LAN; keeping the admin UI on localhost" >&2
			else
				ADMIN_BIND_IP="$DETECTED_LAN_IP"
				ADMIN_LAN_CIDR="$DETECTED_LAN_CIDR"
				private_ipv4 "$ADMIN_BIND_IP" || {
					echo "invalid or non-private LAN address; refusing to expose the admin UI" >&2
					exit 1
				}
				valid_private_ipv4_cidr "$ADMIN_LAN_CIDR" || {
					echo "invalid private IPv4 CIDR; refusing to expose the admin UI" >&2
					exit 1
				}
				EXPOSE_ADMIN="y"
				echo "detected private LAN: admin https://$ADMIN_BIND_IP:81, allowed subnet $ADMIN_LAN_CIDR"
			fi
		fi
		if confirm "Restrict SSH to your private LAN subnet?" "y"; then
			DETECTED_SSH_CIDR=$(detect_private_lan_cidr || true)
			SSH_FROM=$(ask "  subnet (blank = keep the detected LAN)" "$DETECTED_SSH_CIDR")
			[[ "$SSH_FROM" =~ ^((25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(/([0-9]|[12][0-9]|3[0-2]))?$ ]] || SSH_FROM=""
			[[ -z "$SSH_FROM" ]] && echo "  not a valid cidr - SSH stays reachable from anywhere"
		fi
		if confirm "Also allow plain HTTP on port 80 (ACME challenges / redirect-only sites)?" "n"; then
			ALLOW_HTTP="y"
		else
			ALLOW_HTTP="n"
		fi
	fi
fi
# OS security patches; docker engine updates still need a manual apt upgrade
USE_UNATTENDED="n"; confirm "Enable unattended-upgrades (automatic OS security updates)?" "y" && USE_UNATTENDED="y"

if [[ -s "$COMPOSE_FILE" ]]; then
	cp -a "$COMPOSE_FILE" "$COMPOSE_FILE.bak.$(date +%s)"
	echo "existing compose.yaml backed up"
fi

say "resolving immutable container image digests"
NPMPLUS_IMAGE=$(pin_image "$NPMPLUS_IMAGE_CHANNEL")
if [[ "$USE_CROWDSEC" == "y" ]]; then
	CROWDSEC_IMAGE=$(pin_image "$CROWDSEC_IMAGE_CHANNEL")
fi
if [[ "$USE_ANUBIS" == "y" ]]; then
	ANUBIS_IMAGE=$(pin_image "$ANUBIS_IMAGE_CHANNEL")
	read_anubis_image_metadata "$ANUBIS_IMAGE"
fi
if [[ "$USE_CADDY" == "y" ]]; then
	CADDY_IMAGE=$(pin_image "$CADDY_IMAGE_CHANNEL")
fi

say "writing $COMPOSE_FILE"
mkdir -p "$DATA_DIR"

ENV_ADMIN=""
ADMIN_SECRET_MOUNT=""
ADMIN_SECRET_TOPLEVEL=""
ADMIN_BOOTSTRAP_ENABLED="false"
if [[ -n "$ADMIN_EMAIL" && -n "$ADMIN_PASSWORD" ]]; then
	ADMIN_BOOTSTRAP_ENABLED="true"
	(umask 077; printf '%s' "$ADMIN_PASSWORD" >"$ADMIN_SECRET_FILE")
	ADMIN_PASSWORD=""
	ADMIN_SECRET_MOUNT='    # NPMPLUS_BOOTSTRAP_ADMIN_MOUNT_BEGIN
    secrets:
      - npmplus_initial_admin_password
    # NPMPLUS_BOOTSTRAP_ADMIN_MOUNT_END'
	ENV_ADMIN="    # NPMPLUS_BOOTSTRAP_ADMIN_ENV_BEGIN"$'\n'"      - $(yaml_quote "INITIAL_ADMIN_EMAIL=$ADMIN_EMAIL")"$'\n'"      - \"INITIAL_ADMIN_PASSWORD_FILE=/run/secrets/npmplus_initial_admin_password\""$'\n'"    # NPMPLUS_BOOTSTRAP_ADMIN_ENV_END"
	ADMIN_SECRET_TOPLEVEL="# NPMPLUS_BOOTSTRAP_ADMIN_SECRET_BEGIN
secrets:
  npmplus_initial_admin_password:
    file: $ADMIN_SECRET_FILE
# NPMPLUS_BOOTSTRAP_ADMIN_SECRET_END"
fi
ENV_TZ="      - $(yaml_quote "TZ=$TZ")"
# Disable IPv6 only when the host has no global IPv6 address.
ENV_DISABLE_IPV6=""
FW_IPV6_ENABLED="false"
if command -v ip >/dev/null && grep -q 'inet6 ' <<< "$(ip -6 address show scope global)"; then
	FW_IPV6_ENABLED="true"
else
	ENV_DISABLE_IPV6="      - \"DISABLE_IPV6=true\""
fi
# needed for real visitor ips in logs/crowdsec when cloudflare proxies the traffic
ENV_CF=""
[[ "$USE_CF" == "y" ]] && ENV_CF="      - \"TRUST_CLOUDFLARE=true\""
ENV_DISABLE_HTTP=""
if [[ "$USE_CADDY" == "y" ]]; then
	ENV_DISABLE_HTTP="      - \"DISABLE_HTTP=true\""
fi
# crowdsec needs the access logs, so LOGROTATE must be on when it is enabled
ENV_LOGROTATE="      - \"LOGROTATE=true\""
[[ "$USE_CROWDSEC" == "y" ]] || ENV_LOGROTATE="#$ENV_LOGROTATE"
# http/3/quic tuning, optional (needs BPF/PERFMON/NET_ADMIN caps, see commented cap_add):
ENV_QUIC_BPF="#      - \"NGINX_QUIC_BPF=true\""

CROWDSEC_SERVICE_HOST="crowdsec"
ANUBIS_SERVICE_HOST="anubis"
BRIDGE_HTTP_PORT='      - "80:80/tcp"'
[[ "$USE_CADDY" == "y" ]] && BRIDGE_HTTP_PORT=""
IFS= read -r -d '' NPMPLUS_NETWORK_BLOCK <<EOF || true
    ports:
$BRIDGE_HTTP_PORT
      - "443:443/tcp"
      - "443:443/udp"
      - "127.0.0.1:81:81/tcp"
    extra_hosts:
      - "host.docker.internal:host-gateway"
EOF
ENV_ADMIN_BINDING='      - "NPM_LISTEN_LOCALHOST=false"'
if [[ "$USE_HOST_NETWORK" == "y" ]]; then
	CROWDSEC_SERVICE_HOST="127.0.0.1"
	ANUBIS_SERVICE_HOST="127.0.0.1"
	NPMPLUS_NETWORK_BLOCK='    network_mode: host'
	# Keep the host listener private even in host-network mode. Optional LAN
	# access is relayed through a UFW-governed systemd socket below.
	ENV_ADMIN_BINDING='      - "NPM_LISTEN_LOCALHOST=true"'
fi
ENV_ANUBIS=""
if [[ "$USE_ANUBIS" == "y" ]]; then
	ENV_ANUBIS="      - \"AUTH_REQUEST_ANUBIS_UPSTREAM=http://$ANUBIS_SERVICE_HOST:8923\"
      - \"ANUBIS_HONEYPOT_LOG_FILE=/run/npmplus-anubis/honeypot.addrs\""
fi
ENV_CROWDSEC=""
if [[ "$USE_CROWDSEC" == "y" ]]; then
	ENV_CROWDSEC="      - \"CROWDSEC_LAPI_URL=http://$CROWDSEC_SERVICE_HOST:8080\"
      - \"CROWDSEC_METRICS_URL=http://$CROWDSEC_SERVICE_HOST:6060/metrics\""
fi

PUBLIC_RESTART_POLICY="unless-stopped"
[[ "$USE_STRICT_BOOT" == "y" ]] && PUBLIC_RESTART_POLICY="on-failure"

CROWDSEC_BLOCK=""
if [[ "$USE_CROWDSEC" == "y" ]]; then
	IFS= read -r -d '' CROWDSEC_BLOCK <<EOF || true

  crowdsec:
    container_name: crowdsec
    restart: unless-stopped
    image: $CROWDSEC_IMAGE
    pull_policy: missing
    # NPMPLUS_AUX_HARDENING_BEGIN
    read_only: true
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges=true
    tmpfs:
      - /tmp:rw,noexec,nosuid,nodev,size=64m
    healthcheck:
      test: ["CMD", "cscli", "lapi", "status"]
      interval: 30s
      timeout: 10s
      retries: 5
      start_period: 120s
    # NPMPLUS_AUX_HARDENING_END
    ports:
      - "127.0.0.1:6060:6060"
      - "127.0.0.1:7422:7422"
      - "127.0.0.1:8080:8080"
    environment:
$ENV_TZ
      - "USE_WAL=true"
      - "METRICS_PORT=6060"
      - "COLLECTIONS=ZoeyVid/npmplus"
    volumes:
      - "$CROWDSEC_DIR/conf:/etc/crowdsec"
      - "$CROWDSEC_DIR/data:/var/lib/crowdsec/data"
      - "$DATA_DIR/nginx/logs:/opt/npmplus/nginx/logs:ro"
EOF
fi

# The firewall bouncer has no Docker image. Its native package programs host
# iptables/ipset INPUT and FORWARD rules; installation is in the block below.

ANUBIS_BLOCK=""
if [[ "$USE_ANUBIS" == "y" ]]; then
	# pin image and policy file to the same release so they cannot drift apart:
	# a policy from main can be newer than the released image and fail to parse
	IFS= read -r -d '' ANUBIS_BLOCK <<EOF || true

  anubis:
    container_name: npmplus-anubis
    restart: $PUBLIC_RESTART_POLICY
    image: $ANUBIS_IMAGE
    pull_policy: missing
    # NPMPLUS_AUX_HARDENING_BEGIN
    read_only: true
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges=true
    tmpfs:
      - /tmp:rw,noexec,nosuid,nodev,size=32m
    healthcheck:
      test: ["CMD", "/ko-app/anubis", "-healthcheck"]
      interval: 30s
      timeout: 10s
      retries: 5
      start_period: 30s
    # NPMPLUS_AUX_HARDENING_END
    ports:
      - "127.0.0.1:8923:8923"
    environment:
$ENV_TZ
      - "TARGET= " # important: this needs to be and stay one single space
      - "POLICY_FNAME=/etc/botPolicies.yaml"
    volumes:
      - "/opt/anubis.yaml:/etc/botPolicies.yaml:ro"
      - "/opt/anubis-data:/data"
EOF

	# Mount only the honeypot-log directory outside npmplus' /data bind. A nested
	# file bind under /data lets Docker create conflicting directory placeholders.
	HONEYPOT_LOG_MOUNT='      - "/opt/anubis-data/anubis:/run/npmplus-anubis:ro"'
else
	HONEYPOT_LOG_MOUNT=""
fi

CADDY_BLOCK=""
if [[ "$USE_CADDY" == "y" ]]; then
	IFS= read -r -d '' CADDY_BLOCK <<EOF || true

  npmplus-caddy:
    container_name: npmplus-caddy
    restart: $PUBLIC_RESTART_POLICY
    image: $CADDY_IMAGE
    pull_policy: missing
    # NPMPLUS_AUX_HARDENING_BEGIN
    read_only: true
    cap_drop:
      - ALL
    cap_add:
      - NET_BIND_SERVICE
    security_opt:
      - no-new-privileges=true
    tmpfs:
      - /tmp:rw,noexec,nosuid,nodev,size=16m
    healthcheck:
      test: ["CMD", "nc", "-z", "127.0.0.1", "80"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 10s
    # NPMPLUS_AUX_HARDENING_END
    ports:
      - "80:80"
    environment:
$ENV_TZ
EOF
fi

CRS_CONTROL_MOUNT=""
if [[ "$USE_CROWDSEC" == "y" ]]; then
	install -d -m 0755 /run/npmplus-crs-control
	CRS_CONTROL_MOUNT='      - "/run/npmplus-crs-control:/run/npmplus-crs-control:ro"'
fi

cat >"$COMPOSE_FILE" <<EOF
name: npmplus
services:
  npmplus:
    container_name: npmplus
    restart: $PUBLIC_RESTART_POLICY
    image: $NPMPLUS_IMAGE
    pull_policy: missing
$NPMPLUS_NETWORK_BLOCK
    cap_drop:
      - ALL
    cap_add:
      - NET_BIND_SERVICE
      - SETGID
      - SETUID
      - CHOWN
      - FOWNER
      - DAC_OVERRIDE
#      - BPF # required if you set NGINX_QUIC_BPF to true
#      - PERFMON # required if you set NGINX_QUIC_BPF to true
#      - NET_ADMIN # required if you set NGINX_QUIC_BPF to true
    security_opt:
      - no-new-privileges=true
$ADMIN_SECRET_MOUNT
    volumes:
      - "$DATA_DIR:/data"
$CRS_CONTROL_MOUNT
$HONEYPOT_LOG_MOUNT
    environment:
$ENV_TZ
      - "PUID=1000"
      - "PGID=1000"
$ENV_ADMIN_BINDING
$ENV_ADMIN
$ENV_LOGROTATE
$ENV_QUIC_BPF
$ENV_DISABLE_HTTP
$ENV_DISABLE_IPV6
$ENV_CF
$ENV_ANUBIS
$ENV_CROWDSEC
$CROWDSEC_BLOCK
$ANUBIS_BLOCK
$CADDY_BLOCK
$ADMIN_SECRET_TOPLEVEL
EOF

chmod 600 "$COMPOSE_FILE"
mkdir -p "$DATA_DIR/nginx/logs"

if [[ "$USE_ANUBIS" == "y" ]]; then
	say "fetching anubis bot policy $ANUBIS_VERSION (status codes adjusted for auth_request)"
	anubis_policy "$ANUBIS_VERSION" "$CHALLENGE_ALL" "$ANUBIS_SOURCE_REVISION"
	prepare_anubis_data "$ANUBIS_IMAGE" # subdir holds the honeypot IP log
fi

if [[ "$USE_CROWDSEC" == "y" ]]; then
	say "starting crowdsec"
	# A native daemon can already own 127.0.0.1:8080. Remove it before the
	# container attempts to bind, otherwise set -e exits before cleanup runs.
	remove_native_crowdsec
	# Seed the datafiles while the container is still down: the first start must
	# find them, otherwise the entrypoint links them into the read-only /staging
	# and every later hub refresh aborts on EROFS. The docker run inside pulls
	# the image if it is missing; a failure here is advisory, not fatal.
	seed_crowdsec_datafiles "$CROWDSEC_IMAGE" || true
	docker compose -f "$COMPOSE_FILE" up -d crowdsec
	mkdir -p "$CROWDSEC_DIR/conf/acquis.d" "$CROWDSEC_DIR/conf/bouncers"

	say "writing crowdsec acquisition config"
	# Capture the prior choice before redirecting over the acquisition file.
	USE_CRS_OBSERVATION="n"
	if [[ "$USE_APPSEC" == "y" ]] && crowdsec_crs_observation_configured; then
		USE_CRS_OBSERVATION="y"
	fi
	{
		echo "filenames:"
		echo "  - /opt/npmplus/nginx/logs/*.log"
		echo "labels:"
		echo "  type: npmplus"
		if [[ "$USE_APPSEC" == "y" ]]; then
			echo "---"
			echo "listen_addr: 0.0.0.0:7422"
			echo "appsec_configs:"
			echo "  - crowdsecurity/appsec-default"
			[[ "$USE_CRS_OBSERVATION" != "y" ]] || echo "  - npmplus/crs-observe"
			echo "name: appsec"
			echo "source: appsec"
			echo "labels:"
			echo "  type: appsec"
		fi
	} >"$CROWDSEC_DIR/conf/acquis.d/npmplus.yaml"

	# register bouncer keys (retry until the LAPI is up)
	say "registering nginx bouncer (waiting for crowdsec LAPI...)"
	KEY=$(register_bouncer npmplus || true)
	if [[ -z "$KEY" ]]; then
		echo "could not register nginx bouncer automatically." >&2
		echo "run: docker exec crowdsec cscli bouncers add npmplus -o raw" >&2
		echo "then put the key into $DATA_DIR/crowdsec/crowdsec.conf and redeploy" >&2
	else
		say "writing NPMplus bouncer config"
		mkdir -p "$DATA_DIR/crowdsec"
		CONF="$DATA_DIR/crowdsec/crowdsec.conf"
		if [[ ! -s "$CONF" ]]; then
			# same defaults the image would seed on first start
			write_root_file "$CONF" 600 <<EOF
ENABLED=true
API_URL=http://$CROWDSEC_SERVICE_HOST:8080
API_KEY=$KEY
USE_TLS_AUTH=false
CACHE_EXPIRATION=1
BOUNCING_ON_TYPE=all
FALLBACK_REMEDIATION=ban
REQUEST_TIMEOUT=3000
UPDATE_FREQUENCY=10
ENABLE_INTERNAL=false
# stream mode caches bans locally (pulled every UPDATE_FREQUENCY), so bans keep
# being enforced if the LAPI is down; live mode fails open on LAPI outages
MODE=stream
SCENARIOS_CONTAINING=
SCENARIOS_NOT_CONTAINING=
EXCLUDE_LOCATION=
BAN_TEMPLATE_PATH=/data/crowdsec/ban.html
REDIRECT_LOCATION=
RET_CODE=
CAPTCHA_PROVIDER=
SECRET_KEY=
SITE_KEY=
CAPTCHA_TEMPLATE_PATH=/data/crowdsec/captcha.html
CAPTCHA_EXPIRATION=3600
APPSEC_URL=
# deny fails closed: requests are blocked while the appsec component is unreachable
APPSEC_FAILURE_ACTION=deny
APPSEC_CONNECT_TIMEOUT=
APPSEC_SEND_TIMEOUT=
APPSEC_PROCESS_TIMEOUT=
ALWAYS_SEND_TO_APPSEC=false
APPSEC_DROP_UNREADABLE_BODY=true
SSL_VERIFY=true
EOF
			# AppSec is a rigid default (2026-12-24): the URL is wired whenever
			# CrowdSec is on. Per-host compatibility exceptions live in the dashboard.
			[[ "$USE_APPSEC" == "y" ]] && sed -i "s|^APPSEC_URL=.*|APPSEC_URL=http://$CROWDSEC_SERVICE_HOST:7422|" "$CONF"
		else
			# existing conf: just flip ENABLED and rotate the key
			sed -i "s|^ENABLED=.*|ENABLED=true|" "$CONF"
			sed -i "s|^API_KEY=.*|API_KEY=$KEY|" "$CONF"
			# v2.17.1-mangyan1.rc.1 shipped the pass-through default for unreadable
			# bodies; the fail-closed boundary reversal (2026-12-24) converges
			# existing installs onto dropping them.
			sed -i "s|^APPSEC_DROP_UNREADABLE_BODY=false|APPSEC_DROP_UNREADABLE_BODY=true|" "$CONF"
			grep -q '^APPSEC_DROP_UNREADABLE_BODY=' "$CONF" || printf 'APPSEC_DROP_UNREADABLE_BODY=true\n' >>"$CONF"
			if [[ "$USE_APPSEC" == "y" ]] && grep -q '^APPSEC_URL=$' "$CONF"; then
				sed -i "s|^APPSEC_URL=.*|APPSEC_URL=http://$CROWDSEC_SERVICE_HOST:7422|" "$CONF"
			fi
		fi
		# A reconfiguration that removes the policy must not advertise the old mode.
		[[ "$USE_CRS_OBSERVATION" == "y" ]] || sed -i '/^# NPMPLUS_CRS_MODE=/d' "$CONF"
	fi

	# dedicated read-only bouncer for the admin UI's live ban page; the backend
	# reads the key file at request time, so re-runs rotating it need no restart
	say "registering the admin UI bouncer (live ban view)"
	UIKEY=""
	[[ -s "$DATA_DIR/crowdsec/lapi-ui.key" ]] || UIKEY=$(register_bouncer npmplus-ui || true)
	if [[ -n "$UIKEY" ]]; then
		printf '%s\n' "$UIKEY" | write_root_file "$DATA_DIR/crowdsec/lapi-ui.key" 600
	else
		echo "could not register the admin UI bouncer - the UI's crowdsec page will show an error" >&2
		echo "run: docker exec crowdsec cscli bouncers add npmplus-ui -o raw" >&2
		echo "then put the key into $DATA_DIR/crowdsec/lapi-ui.key" >&2
	fi

	# machine login for the unban action and the alert context view (bouncer
	# keys are read-only in the lapi); also backfilled by --update above
	say "registering the admin UI machine (unban + alert context)"
	UIPASSWORD=""
	[[ -s "$DATA_DIR/crowdsec/lapi-ui-machine.key" ]] || UIPASSWORD=$(register_machine npmplus-ui || true)
	if [[ -n "$UIPASSWORD" ]]; then
		printf '%s\n' "$UIPASSWORD" | write_root_file "$DATA_DIR/crowdsec/lapi-ui-machine.key" 600
	else
		echo "could not register the admin UI machine - unban and alert context will show an error" >&2
		echo "run: docker exec crowdsec cscli machines add npmplus-ui -a -f - --force" >&2
		echo "then put the password into $DATA_DIR/crowdsec/lapi-ui-machine.key" >&2
	fi

	if [[ "$USE_FWBOUNCER" == "y" ]]; then
		say "installing the firewall bouncer (protects host and Docker-forwarded traffic)"
		# crowdsec publishes no docker image for this bouncer, the deb is the
		# supported install; noninteractive keeps its debconf wizard silent
		if ! command -v crowdsec-firewall-bouncer >/dev/null; then
			# a codename CrowdSec does not publish (trixie) leaves a broken
			# sources entry behind; repair it before apt touches it again
			CROWDSEC_SUITE=$(crowdsec_repo_suite) || {
				echo "could not determine a published Crowdsec apt suite for this system" >&2
				return 1
			}
			# shellcheck disable=SC1091
			CROWDSEC_CODENAME=$(. /etc/os-release 2>/dev/null; echo "${VERSION_CODENAME:-}")
			if [[ "$CROWDSEC_CODENAME" != "$CROWDSEC_SUITE" ]]; then
				repair_crowdsec_sources_suite "$CROWDSEC_SUITE"
			fi
			# packagecloud's script only auto-detects when os AND dist are both
			# unset; presetting dist alone leaves os empty and its repo config
			# fetch 404s, so always pass both
			os=$(crowdsec_repo_distro) dist="$CROWDSEC_SUITE" \
				run_verified_script "$PACKAGECLOUD_INSTALL_URL" "$PACKAGECLOUD_INSTALL_SHA256" >/dev/null
			# --no-install-recommends is load-bearing: the debian-packaged
			# bouncer Recommends a native crowdsec daemon, and a native
			# crowdsec binds 127.0.0.1:8080 before the container can - every
			# auth then hits an lapi that knows none of our keys (silent 403s)
			# CrowdSec split the bare meta-package into backend-specific
			# variants; this fork's generated config selects the iptables/ipset
			# backend, so install the matching variant when the legacy name is
			# unavailable (older published suites keep the bare name).
			DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
				crowdsec-firewall-bouncer ipset iptables 2>/dev/null || \
				DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
					crowdsec-firewall-bouncer-iptables ipset iptables
			mkdir -p /var/lib/npmplus
			touch /var/lib/npmplus/installed-firewall-bouncer
			# belt and suspenders for installs predating the flag (and for
			# packagecloud hiccups): never let a native daemon survive here
			remove_native_crowdsec
		fi
		FWKEY=$(register_bouncer npmplus-firewall || true)
		if [[ -z "$FWKEY" ]]; then
			echo "could not register firewall bouncer automatically." >&2
			echo "run: docker exec crowdsec cscli bouncers add npmplus-firewall -o raw" >&2
			echo "then put the key into /etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml and restart the service" >&2
		else
			rm -f /etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml.local
			cat >/etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml <<EOF
# generated by setup-npmplus.sh, see https://docs.crowdsec.net/docs/bouncers/firewall/
api_url: http://127.0.0.1:8080/
api_key: $FWKEY
update_frequency: 10s
mode: iptables
pid_dir: /var/run/
# Required by Ubuntu's supported 0.0.25 systemd package. Newer bouncers ignore
# this deprecated setting, so retaining it is safe across supported hosts.
daemonize: true
log_mode: file
log_dir: /var/log/
log_level: info
log_compression: true
log_max_size: 100
log_max_backups: 3
log_max_age: 30
disable_ipv6: $([[ "$FW_IPV6_ENABLED" == "true" ]] && echo false || echo true)
iptables_chains:
  - INPUT
  - FORWARD
EOF
			chmod 600 /etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml
			install_firewall_bouncer_boot_gate
			crowdsec-firewall-bouncer -c /etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml -t
			systemctl enable crowdsec-firewall-bouncer >/dev/null
			systemctl restart crowdsec-firewall-bouncer
			systemctl is-active --quiet crowdsec-firewall-bouncer
			firewall_bouncer_covers_public_paths
			mkdir -p /var/lib/npmplus
			touch /var/lib/npmplus/installed-firewall-bouncer
			echo "firewall bouncer: host INPUT + Docker FORWARD bans, service crowdsec-firewall-bouncer"
		fi
		if [[ "$USE_STRICT_BOOT" == "y" ]]; then
			configure_strict_boot_protection
		fi
	fi
fi

if [[ "$USE_STRICT_BOOT" != "y" ]]; then
	remove_strict_boot_protection
fi
if [[ "$USE_CF_ORIGIN_LOCK" != "y" ]]; then
	remove_cloudflare_origin_lock
fi

if [[ "$USE_UFW" == "y" ]]; then
	say "configuring UFW"
	# `ufw show added` exposes configured rules even while UFW is inactive and
	# catches DENY/LIMIT-only rule sets too.
	if grep -qE '^[[:space:]]*ufw[[:space:]]' <<< "$(ufw show added 2>/dev/null)" && ! confirm "UFW already has rules - reset them to the recommended set?" "n"; then
		echo "keeping existing UFW rules - only adding 443 if missing"
	else
		SSH_PORT=22
		if [[ -n "${SSH_CONNECTION:-}" ]]; then
			SSH_PORT=${SSH_CONNECTION##* }
		elif command -v sshd >/dev/null; then
			# sshd -T can fail when a disposable/new host has incomplete SSH
			# host configuration. Keep the safe port-22 fallback instead of
			# letting pipefail abort firewall configuration.
			SSH_PORT=$(sshd -T 2>/dev/null | awk '$1 == "port" {print $2; exit}' || true)
			SSH_PORT=${SSH_PORT:-22}
		fi
		SSH_PORT=$(ask "SSH port to keep open" "$SSH_PORT")
		[[ "$SSH_PORT" =~ ^[0-9]+$ && "$SSH_PORT" -ge 1 && "$SSH_PORT" -le 65535 ]] || {
			echo "invalid SSH port; refusing to reset UFW" >&2
			exit 1
		}
		ufw --force reset >/dev/null
		# ssh first so you stay logged in; restricted to the LAN unless the
		# operator explicitly chose to keep it reachable from anywhere
		if [[ -n "$SSH_FROM" ]]; then
			ufw allow from "$SSH_FROM" to any port "$SSH_PORT" proto tcp comment 'ssh' >/dev/null
			echo "ssh rule: $SSH_FROM -> port $SSH_PORT"
		else
			ufw allow "$SSH_PORT"/tcp comment 'ssh' >/dev/null
			echo "ssh rule: port $SSH_PORT (from anywhere)"
		fi
	fi
	# public web listeners. plain 80 stays closed unless the operator opted in;
	# Let's Encrypt http-01 then needs a DNS or tls-alpn challenge instead.
	[[ "$ALLOW_HTTP" != "y" ]] || ufw allow 80/tcp comment 'http' >/dev/null
	ufw allow 443/tcp comment 'https' >/dev/null
	ufw allow 443/udp comment 'http3-quic' >/dev/null  # required for HTTP/3
	# Remove only rules carrying the comment used by older versions of this
	# installer. Delete from highest to lowest because UFW renumbers after each
	# deletion; unrelated operator-owned port 81 rules are left untouched.
	while read -r ADMIN_RULE_NUMBER; do
		[[ -n "$ADMIN_RULE_NUMBER" ]] || continue
		ufw --force delete "$ADMIN_RULE_NUMBER" >/dev/null
	done < <(
		ufw status numbered 2>/dev/null |
			awk '/81\/tcp/ && /npmplus-admin/ { line=$0; sub(/^[^[]*\[/, "", line); sub(/\].*/, "", line); gsub(/[[:space:]]/, "", line); if (line ~ /^[0-9]+$/) print line }' |
			sort -rn
	)
	if [[ "$EXPOSE_ADMIN" == "y" ]]; then
		ufw allow from "$ADMIN_LAN_CIDR" to "$ADMIN_BIND_IP" port 81 proto tcp comment 'npmplus-admin-lan' >/dev/null
		echo "admin UI LAN rule: $ADMIN_LAN_CIDR -> $ADMIN_BIND_IP:81"
	else
		echo "admin UI stays on localhost - reach it via ssh tunnel: ssh -L 8081:localhost:81 <host>"
	fi
	ufw --force enable >/dev/null
	echo "ufw active: $(ufw status | head -1)"
fi

if [[ "$USE_UNATTENDED" == "y" ]]; then
	say "enabling unattended-upgrades"
	apt-get install -y -qq unattended-upgrades
	printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' >/etc/apt/apt.conf.d/20auto-upgrades
fi

if [[ "$USE_CF_ORIGIN_LOCK" == "y" ]]; then
	say "enabling the Cloudflare origin lock"
	configure_cloudflare_origin_lock
	systemctl start npmplus-cloudflare-origin-lock.service
	systemctl is-active --quiet npmplus-cloudflare-origin-lock.service
fi

say "deploying"
if [[ "$USE_STRICT_BOOT" == "y" ]]; then
	systemctl start npmplus-public.service
	systemctl is-active --quiet npmplus-public.service
else
	docker compose -f "$COMPOSE_FILE" up -d
fi

# Docker-published ports traverse its forwarding rules before ordinary UFW
# INPUT filtering. Keep the container on 127.0.0.1 and expose LAN access through
# systemd-socket-proxyd, whose host socket is governed by the UFW rule above.
if [[ "$EXPOSE_ADMIN" == "y" ]]; then
	configure_admin_lan_proxy "$ADMIN_BIND_IP"
	echo "admin UI: https://$ADMIN_BIND_IP:81 (private LAN $ADMIN_LAN_CIDR only)"
else
	remove_admin_lan_proxy
fi

if [[ "$ADMIN_BOOTSTRAP_ENABLED" == "true" ]]; then
	finalize_admin_bootstrap
fi

install_host_tooling

# the bot-challenge collection is hub content, so the install path must fetch it
# after the agent is up; the enablement function converges the acquisition list
if [[ "$USE_CROWDSEC" == "y" && "$USE_APPSEC" == "y" ]] && ! crowdsec_bot_challenge_configured; then
	enable_crowdsec_bot_challenge || echo "warning: bot challenge incomplete - run: setup-npmplus.sh --update" >&2
fi

say "done"
if [[ "$EXPOSE_ADMIN" == "y" ]]; then
	echo "admin UI: https://<host>:81"
else
	echo "admin UI: https://localhost:81 via ssh tunnel: ssh -L 8081:localhost:81 <host>"
fi
if [[ "$ADMIN_BOOTSTRAP_ENABLED" != "true" ]]; then
	echo "first-run setup token: docker exec npmplus cat /data/npmplus/setup-token"
fi
if [[ "$USE_HOST_NETWORK" != "y" ]]; then
	echo "container networking: bridge (use host.docker.internal for proxy targets running on this host)"
fi
if [[ "$USE_CADDY" == "y" ]]; then
	echo "caddy: port 80 now redirects everything to https"
fi
echo "http/3: enable it per host in the UI; needs 443/udp reachable (ufw: done)"
echo "safe-update: monthly cron, snapshots then updates, auto-reverts on failure (log: /var/log/npmplus-update.log)"
echo "backup: daily cron, 7 kept in /var/backups/npmplus (log: /var/log/npmplus-backup.log)"
if [[ "$USE_ANUBIS" == "y" ]]; then
	echo "anubis: enable per-host via the Auth Request selection in the host form"
fi
if [[ "$USE_APPSEC" == "y" ]]; then
	echo "appsec: WAF protection is on; use each proxy host's AppSec protection switch for compatibility exceptions"
fi
if [[ "$USE_STRICT_BOOT" == "y" ]]; then
	echo "protected startup: ports 80/443 open only after CrowdSec INPUT + FORWARD rules are active"
fi
if [[ "$USE_CF_ORIGIN_LOCK" == "y" ]]; then
	echo "cloudflare origin lock: public 80/443 accepts Cloudflare and private/local sources only"
fi
if [[ "$USE_CROWDSEC" == "y" && -z "${KEY:-}" ]]; then
	echo "crowdsec: finish manually, see messages above"
fi
