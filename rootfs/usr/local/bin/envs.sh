#!/usr/bin/env sh

echo "
-------------------------------------
 _ _  ___  __ __       _
| \ || . \|  \  \ ___ | | _ _  ___
|   ||  _/|     || . \| || | |[_-[
|_\_||_|  |_|_|_||  _/|_| \__|/__/
                 |_|
-------------------------------------
Version:  $(jq -r .version /app/package.json)
Date:     $(date)
-------------------------------------
"


if [ "$(whoami)" != "root" ] || [ "$(id -u)" != "0" ] || [ "$(id -g)" != "0" ] || [ -n "$UID" ] || [ -n "$GID" ]; then
    echo "-----------------------------------------------------------------------------------------------"
    echo "This docker container must be run as root, do not specify a user. Please use PUID/PGID instead."
    echo "-----------------------------------------------------------------------------------------------"
    sleep inf
fi

if [ "$HOST_OS" = "Unraid" ]; then
    echo "-----------------------------------------------------------------------------------------------------------------------------------------------------------------"
    echo "Deploying NPMplus using the Unraid app template is not supported, please use docker compose instead: https://github.com/ZoeyVid/NPMplus/blob/develop/compose.yaml"
    echo "-----------------------------------------------------------------------------------------------------------------------------------------------------------------"
    sleep inf
fi

if [ ! -d /data ]; then
    echo "----------------------------------------------"
    echo "/data is not mounted! Check your compose.yaml."
    echo "----------------------------------------------"
    sleep inf
fi


touch /data/.env
set -a
# shellcheck source=/dev/null
. /data/.env
set +a
if [ -s /tmp/env.sha512sum ] && [ "$(cat /tmp/env.sha512sum)" != "$(sha512sum < /data/.env)" ]; then
    echo "You need to recreate the NPMplus container after changing the .env file, restarting the container after changing the .env file is not supported"
    sleep inf
fi
sha512sum < /data/.env > /tmp/env.sha512sum


if [ -n "$NC_AIO" ] && ! echo "$NC_AIO" | grep -q "^true$\|^false$"; then
    echo "NC_AIO needs to be true or false."
    sleep inf
fi
if [ "$NC_AIO" = "true" ]; then
    if [ -z "$NC_DOMAIN" ] || ! echo "$NC_DOMAIN" | grep -q "\."; then
        echo "NC_DOMAIN is unset (but required in AIO mode) or invalid, it needs to contain a dot."
        sleep inf
    fi
    export DISABLE_HTTP="${DISABLE_HTTP:-true}"
fi


export ACME_SERVER="${ACME_SERVER:-https://acme-v02.api.letsencrypt.org/directory}"

case "$ACME_SERVER" in
    "https://acme-v02.api.letsencrypt.org/directory")
        export ACME_PROFILE="${ACME_PROFILE:-shortlived}"
        ;;

    "https://dv.acme-v02.api.pki.goog/directory")
        export ACME_OCSP_STAPLING="${ACME_OCSP_STAPLING:-true}"
        export ACME_MUST_STAPLE="${ACME_MUST_STAPLE:-true}"
        ;;

    "https://acme.zerossl.com/v2/DV90")
        export ACME_OCSP_STAPLING="${ACME_OCSP_STAPLING:-true}"
        export ACME_MUST_STAPLE="${ACME_MUST_STAPLE:-true}"
        ;;
esac

export ACME_MUST_STAPLE="${ACME_MUST_STAPLE:-false}"
export ACME_OCSP_STAPLING="${ACME_OCSP_STAPLING:-false}"
export ACME_PROFILE="${ACME_PROFILE:-none}"

export ACME_KEY_TYPE="${ACME_KEY_TYPE:-ecdsa}"
case "$ACME_KEY_TYPE" in
    ecdsa)
        export ACME_KEY_SIZE="${ACME_KEY_SIZE:-secp384r1}"
        ;;
    rsa)
        export ACME_KEY_SIZE="${ACME_KEY_SIZE:-4096}"
        ;;
esac

export ACME_ACCEPT_TOS="${ACME_ACCEPT_TOS:-false}"
export ACME_FOLLOW_CNAME="${ACME_FOLLOW_CNAME:-false}"
export ACME_SERVER_TLS_VERIFY="${ACME_SERVER_TLS_VERIFY:-true}"

export LEGO_ACCEPT_TOS="$ACME_ACCEPT_TOS"
export LEGO_ACCOUNT_ID="npmplus"
export LEGO_DNS_PROPAGATION_WAIT="30s"
export LEGO_FORCE_CERT_DOMAINS="true"
export LEGO_HTTP_WEBROOT="/data/tls/acme/acme-challenge"
export LEGO_LOG_FORMAT="text"
export LEGO_LOG_LEVEL="error"
export LEGO_MUST_STAPLE="$ACME_MUST_STAPLE"
export LEGO_NO_RANDOM_SLEEP="true"
export LEGO_PATH="/data/tls/acme"
export LEGO_SERVER="$ACME_SERVER"
case "$ACME_KEY_SIZE" in
    secp256r1)
        export LEGO_KEY_TYPE="EC256"
        ;;
    secp384r1)
        export LEGO_KEY_TYPE="EC384"
        ;;
    *)
        export LEGO_KEY_TYPE="RSA$ACME_KEY_SIZE"
        ;;
esac
if [ "$ACME_PROFILE" != "none" ]; then
    export LEGO_PROFILE="$ACME_PROFILE"
fi
if [ "$ACME_FOLLOW_CNAME" = "false" ]; then
    export LEGO_DISABLE_CNAME_SUPPORT="true"
fi
if [ "$ACME_SERVER_TLS_VERIFY" = "false" ]; then
    export LEGO_TLS_SKIP_VERIFY="true"
fi

export CUSTOM_OCSP_STAPLING="${CUSTOM_OCSP_STAPLING:-false}"

export PUID="${PUID:-0}"
export PGID="${PGID:-0}"
export NPM_PORT="${NPM_PORT:-81}"
export IPV4_BINDING="${IPV4_BINDING:-0.0.0.0}"
export NPM_IPV4_BINDING="${NPM_IPV4_BINDING:-0.0.0.0}"
export IPV6_BINDING="${IPV6_BINDING:-[::]}"
export NPM_IPV6_BINDING="${NPM_IPV6_BINDING:-[::]}"
export DISABLE_IPV6="${DISABLE_IPV6:-false}"
export NPM_LISTEN_LOCALHOST="${NPM_LISTEN_LOCALHOST:-false}"
export DEFAULT_CERT_ID="${DEFAULT_CERT_ID:-0}"
export DUMMY_CERT_SAN="${DUMMY_CERT_SAN:-DNS:localhost}"
export HTTP_PORT="${HTTP_PORT:-80}"
export HTTPS_PORT="${HTTPS_PORT:-443}"
export DISABLE_HTTP="${DISABLE_HTTP:-false}"
export LISTEN_PROXY_PROTOCOL="${LISTEN_PROXY_PROTOCOL:-false}"
export LISTEN_PROXY_PROTOCOL_HTTP="${LISTEN_PROXY_PROTOCOL_HTTP:-false}"
export LISTEN_PROXY_PROTOCOL_HTTPS="${LISTEN_PROXY_PROTOCOL_HTTPS:-false}"
export DISABLE_H3_QUIC="${DISABLE_H3_QUIC:-false}"
export ENABLE_MPTCP="${ENABLE_MPTCP:-false}"
export NGINX_QUIC_BPF="${NGINX_QUIC_BPF:-false}"
export NGINX_LOG_NOT_FOUND="${NGINX_LOG_NOT_FOUND:-false}"
export NGINX_WORKER_PROCESSES="${NGINX_WORKER_PROCESSES:-auto}"
export NGINX_WORKER_CONNECTIONS="${NGINX_WORKER_CONNECTIONS:-512}"
export NGINX_FORCE_X25519MLKEM768="${NGINX_FORCE_X25519MLKEM768:-false}"
export NGINX_DISABLE_TLS12="${NGINX_DISABLE_TLS12:-false}"
export NGINX_TRUST_SMALL_CURVES="${NGINX_TRUST_SMALL_CURVES:-false}"
export NGINX_TRUST_RSA_PKCS1="${NGINX_TRUST_RSA_PKCS1:-false}"
export TRUST_CLOUDFLARE="${TRUST_CLOUDFLARE:-false}"
export LOGROTATE="${LOGROTATE:-false}"
export LOGROTATIONS="${LOGROTATIONS:-3}"
export LOGROTATE_MAXSIZE="${LOGROTATE_MAXSIZE:-}"
export ACME_RUN_INTERVAL="${ACME_RUN_INTERVAL:-3}"
export ECH_ROTATION_INTERVAL="${ECH_ROTATION_INTERVAL:-1}"
export TOKEN_MAX_EXPIRY="${TOKEN_MAX_EXPIRY:-1}"
export GOA="${GOA:-false}"
export GOACLA="${GOACLA:-"--agent-list --real-os --double-decode --anonymize-ip --anonymize-level=1 --keep-last=30 --with-output-resolver --no-query-string"}"
export DISABLE_GRAVATAR="${DISABLE_GRAVATAR:-false}"
export NGINX_LOAD_NJS_MODULE="${NGINX_LOAD_NJS_MODULE:-false}"
export NGINX_LOAD_LDAP_MODULE="${NGINX_LOAD_LDAP_MODULE:-false}"
export NGINX_LOAD_NTLM_MODULE="${NGINX_LOAD_NTLM_MODULE:-false}"
export NGINX_LOAD_VHOST_TRAFFIC_STATUS_MODULE="${NGINX_LOAD_VHOST_TRAFFIC_STATUS_MODULE:-false}"
export OIDC_REQUIRE_VERIFIED_EMAIL="${OIDC_REQUIRE_VERIFIED_EMAIL:-true}"
export OIDC_DISABLE_PASSWORD="${OIDC_DISABLE_PASSWORD:-false}"
export OIDC_SKIP_MFA="${OIDC_SKIP_MFA:-false}"
if [ -s /data/anubis/happy.webp ] && [ -s /data/anubis/reject.webp ] && [ -s /data/anubis/pensive.webp ]; then
    export AUTH_REQUEST_ANUBIS_USE_CUSTOM_IMAGES="${AUTH_REQUEST_ANUBIS_USE_CUSTOM_IMAGES:-true}"
else
    export AUTH_REQUEST_ANUBIS_USE_CUSTOM_IMAGES="${AUTH_REQUEST_ANUBIS_USE_CUSTOM_IMAGES:-false}"
fi


#tmp
if [ -n "$NPM_DISABLE_IPV6" ]; then
    echo "NPM_DISABLE_IPV6 env is not supported. DISABLE_IPV6 now also disables IPv6 for the NPMplus web UI."
    sleep inf
fi
#tmp
if [ -n "$GOA_DISABLE_IPV6" ] || [ -n "$GOA_PORT" ] || [ -n "$GOA_IPV4_BINDING" ] || [ -n "$GOA_IPV6_BINDING" ] || [ -n "$GOA_LISTEN_LOCALHOST" ]; then
    echo "GOA_DISABLE_IPV6, GOA_PORT, GOA_IPV4_BINDING, GOA_IPV6_BINDING and GOA_LISTEN_LOCALHOST envs are not supported. goaccess is now served under /goaccess of the NPMplus web UI."
    sleep inf
fi
#tmp
if [ -n "$NIBEP" ]; then
    echo "NIBEP env is not supported. NPMplus now uses a unix socket instead."
    sleep inf
fi
#tmp
if [ -n "$GOAIWSP" ]; then
    echo "GOAIWSP env is not supported. NPMplus now uses a unix socket instead."
    sleep inf
fi

#tmp
if [ -n "$IPRT" ]; then
    echo "IPRT env is not supported. NPMplus now only updates and reloads if needed."
    sleep inf
fi

#tmp
if [ -n "$NGINX_HSTS_SUBDMAINS" ]; then
    echo "NGINX_HSTS_SUBDMAINS env is not supported. It was moved back to the WebUI."
    sleep inf
fi

#tmp
if [ -n "$NGINX_HSTS_SUBDOMAINS" ]; then
    echo "NGINX_HSTS_SUBDOMAINS env is not supported. It was moved back to the WebUI."
    sleep inf
fi

#tmp
if [ -n "$HTTP3_ALT_SVC_PORT" ]; then
    echo "HTTP3_ALT_SVC_PORT env is not supported. \$request_port (if empty 443) is now used instead."
    sleep inf
fi

#tmp
if [ -n "$NGINX_LOAD_FANCYINDEX_MODULE" ]; then
    echo "NGINX_LOAD_FANCYINDEX_MODULE env is not supported. The module is always loaded."
    sleep inf
fi

#tmp
if [ -n "$NGINX_LOAD_OPENTELEMETRY_MODULE" ]; then
    echo "NGINX_LOAD_OPENTELEMETRY_MODULE env is not supported. The module was removed."
    sleep inf
fi

#tmp
if [ -n "$NGINX_LOAD_GEOIP_MODULE" ]; then
    echo "NGINX_LOAD_GEOIP_MODULE env is not supported. The module was removed."
    sleep inf
fi

#tmp
if [ -n "$NGINX_LOAD_GEOIP2_MODULE" ]; then
    echo "NGINX_LOAD_GEOIP2_MODULE env is not supported. The geoip2 module was replaced by the geoip module, which is always loaded, please check the README for the new config."
    sleep inf
fi

#tmp
if [ -n "$(find /data/etc/goaccess/geoip /data/goaccess/geoip -name "*.mmdb" 2> /dev/null)" ]; then
    mkdir -vp /data/geoip
    echo "All geoip databases (and the geoipupdate path) need to be moved to geoip inside the mounted data folder!"
    sleep inf
fi

#tmp
if [ -n "$NGINX_LOAD_OPENAPPSEC_ATTACHMENT_MODULE" ]; then
    echo "NGINX_LOAD_OPENAPPSEC_ATTACHMENT_MODULE env is not supported. The module was removed."
    sleep inf
fi

#tmp
if [ -n "$PHP81$PHP82$PHP83$PHP84$PHP85$PHP81_APKS$PHP82_APKS$PHP83_APKS$PHP84_APKS$PHP85_APKS$PHP_APKS" ]; then
    echo "PHP81, PHP82, PHP83, PHP84, PHP85, PHP81_APKS, PHP82_APKS, PHP83_APKS, PHP84_APKS, PHP85_APKS and PHP_APKS envs are not supported anymore. The inbuilt php-fpm was removed, please use a dedicated php-fpm container, see README."
    sleep inf
fi

#tmp
if [ -n "$FULLCLEAN" ]; then
    echo "FULLCLEAN env is not supported anymore."
    sleep inf
fi

#tmp
if [ -n "$NGINX_DISABLE_PROXY_BUFFERING" ]; then
    echo "NGINX_DISABLE_PROXY_BUFFERING env is not supported anymore."
    sleep inf
fi

#tmp
if [ -n "$NGINX_404_REDIRECT" ]; then
    echo "NGINX_404_REDIRECT env is not supported anymore."
    sleep inf
fi

#tmp
if [ -n "$AUTH_REQUEST_AUTHENTIK_DOMAIN" ]; then
    echo "AUTH_REQUEST_AUTHENTIK_DOMAIN env is not supported anymore."
    sleep inf
fi

#tmp
if [ -n "$AUTH_REQUEST_TINYAUTH_DOMAIN" ]; then
    echo "AUTH_REQUEST_TINYAUTH_DOMAIN env is not supported anymore."
    sleep inf
fi

#tmp
if [ -n "$SKIP_IP_RANGES" ]; then
    echo "SKIP_IP_RANGES env is not supported anymore, please use TRUST_CLOUDFLARE"
    sleep inf
fi

#tmp
if [ -n "$CRT" ]; then
    echo "CRT env is not supported anymore, please use ACME_RUN_INTERVAL"
    sleep inf
fi

#tmp
if [ -n "$CERTBOT_RUN_INTERVAL" ]; then
    echo "CERTBOT_RUN_INTERVAL env is not supported anymore, please use ACME_RUN_INTERVAL"
    sleep inf
fi

#tmp
if [ -n "$DISABLE_NGINX_BEAUTIFIER" ]; then
    echo "DISABLE_NGINX_BEAUTIFIER env is not supported anymore."
    sleep inf
fi

#tmp
if [ -n "$NGINX_TRUST_SECPR1" ]; then
    echo "NGINX_TRUST_SECPR1 env is not supported anymore, also see NGINX_TRUST_SMALL_CURVES"
    sleep inf
fi

#upstream
if [ -n "$DISABLE_RESOLVER" ]; then
    echo "DISABLE_RESOLVER env is not supported."
    sleep inf
fi

#upstream
if [ -n "$LE_SERVER" ]; then
    echo "LE_SERVER env is replaced by ACME_SERVER, please change it to ACME_SERVER."
    sleep inf
fi

#upstream
if [ -n "$LE_STAGING" ]; then
    echo "LE_STAGING env is not supported, please use ACME_SERVER."
    sleep inf
fi

#upstream
if [ -n "$DEBUG" ]; then
    echo "DEBUG env is not supported."
    sleep inf
fi

#upstream
if [ -n "$SKIP_CERTBOT_OWNERSHIP" ]; then
    echo "SKIP_CERTBOT_OWNERSHIP env is not supported."
    sleep inf
fi

#upstream
if [ -n "$IP_RANGES_FETCH_ENABLED" ]; then
    echo "IP_RANGES_FETCH_ENABLED env is not supported, please use TRUST_CLOUDFLARE"
    sleep inf
fi

#upstream
if [ -n "$NPM_ADMIN_PORT" ]; then
    echo "NPM_ADMIN_PORT env is not supported, please use NPM_PORT"
    sleep inf
fi

#upstream
if [ -n "$DB_SQLITE_FILE" ]; then
    echo "DB_SQLITE_FILE env is not supported, the database needs to be in /data/npmplus/database.sqlite."
    sleep inf
fi

#upstream
if [ -n "$X_FRAME_OPTIONS" ]; then
    echo "X_FRAME_OPTIONS env is not supported. It was moved to the WebUI."
    sleep inf
fi


if [ -z "$TZ" ] || [ ! -s /usr/share/zoneinfo/"$TZ" ]; then
    echo "TZ is unset or invalid."
    sleep inf
fi

for secret in ACME_EMAIL ACME_EAB_KID ACME_EAB_HMAC_KEY INITIAL_ADMIN_EMAIL INITIAL_ADMIN_PASSWORD COOKIE_SECRET OIDC_CLIENT_ID OIDC_CLIENT_SECRET; do
    if [ -n "$(printenv "${secret}_FILE")" ] && { [ -n "$(printenv "$secret")" ] || [ ! -s "$(printenv "${secret}_FILE")" ]; }; then
        echo "${secret}_FILE needs to point to a non-empty file and can't be used together with $secret."
        sleep inf
    fi
done

for env in ACME_SERVER ACME_EMAIL ACME_EAB_KID ACME_EAB_HMAC_KEY INITIAL_ADMIN_EMAIL COOKIE_SECRET NC_DOMAIN OIDC_REDIRECT_DOMAIN OIDC_ISSUER_URL OIDC_CLIENT_ID OIDC_CLIENT_SECRET AUTH_REQUEST_ANUBIS_UPSTREAM AUTH_REQUEST_TINYAUTH_UPSTREAM AUTH_REQUEST_OAUTH2PROXY_UPSTREAM AUTH_REQUEST_VOIDAUTH_UPSTREAM AUTH_REQUEST_AUTHELIA_UPSTREAM AUTH_REQUEST_AUTHENTIK_UPSTREAM; do
    if printenv "$env" | grep -q "[[:space:]]"; then
        echo "$env must not contain whitespace."
        sleep inf
    fi
    if [ -n "$(printenv "${env}_FILE")" ] && grep -q "[[:space:]]" "$(printenv "${env}_FILE")"; then
        echo "${env}_FILE must point to a file without whitespace."
        sleep inf
    fi
done

for env in TRUST_IP GOACLA INITIAL_ADMIN_PASSWORD; do
    if printenv "$env" | grep -q "^[[:space:]]\|[[:space:]]$"; then
        echo "$env must not start or end with whitespace."
        sleep inf
    fi
    if [ -n "$(printenv "${env}_FILE")" ] && grep -q "^[[:space:]]\|[[:space:]]$" "$(printenv "${env}_FILE")"; then
        echo "${env}_FILE must point to a file which does not start or end with whitespace."
        sleep inf
    fi
done


if ! echo "$ACME_SERVER" | grep -q "^https\?://"; then
    echo "ACME_SERVER needs to start with http:// or https://"
    sleep inf
fi

if { [ -n "$ACME_EMAIL" ] && ! echo "$ACME_EMAIL" | grep -q "@"; } || { [ -n "$ACME_EMAIL_FILE" ] && ! grep -q "@" "$ACME_EMAIL_FILE"; }; then
    echo "ACME_EMAIL/ACME_EMAIL_FILE needs to contains @."
    sleep inf
fi

if { [ -n "$ACME_EAB_KID$ACME_EAB_KID_FILE" ] || [ -n "$ACME_EAB_HMAC_KEY$ACME_EAB_HMAC_KEY_FILE" ]; } && { [ -z "$ACME_EAB_KID$ACME_EAB_KID_FILE" ] || [ -z "$ACME_EAB_HMAC_KEY$ACME_EAB_HMAC_KEY_FILE" ] || [ -z "$ACME_EMAIL$ACME_EMAIL_FILE" ]; }; then
    echo "You need to set ACME_EAB_KID/ACME_EAB_KID_FILE, ACME_EAB_HMAC_KEY/ACME_EAB_HMAC_KEY_FILE and ACME_EMAIL/ACME_EMAIL_FILE (all are needed) or none of them or only ACME_EMAIL/ACME_EMAIL_FILE."
    sleep inf
fi

if ! echo "$ACME_MUST_STAPLE" | grep -q "^true$\|^false$"; then
    echo "ACME_MUST_STAPLE needs to be true or false."
    sleep inf
fi

if ! echo "$ACME_OCSP_STAPLING" | grep -q "^true$\|^false$"; then
    echo "ACME_OCSP_STAPLING needs to be true or false."
    sleep inf
fi

if ! echo "$ACME_KEY_TYPE" | grep -q "^ecdsa$\|^rsa$"; then
    echo "ACME_KEY_TYPE needs to be ecdsa or rsa."
    sleep inf
fi

if [ "$ACME_KEY_TYPE" = "ecdsa" ] && ! echo "$ACME_KEY_SIZE" | grep -q "^secp256r1$\|^secp384r1$"; then
    echo "ACME_KEY_SIZE for ecdsa needs to be secp256r1 or secp384r1."
    sleep inf
fi

if [ "$ACME_KEY_TYPE" = "rsa" ] && ! echo "$ACME_KEY_SIZE" | grep -q "^2048$\|^3072$\|^4096$"; then
    echo "ACME_KEY_SIZE for rsa needs to be 2048, 3072, or 4096."
    sleep inf
fi

if ! echo "$ACME_SERVER_TLS_VERIFY" | grep -q "^true$\|^false$"; then
    echo "ACME_SERVER_TLS_VERIFY needs to be true or false."
    sleep inf
fi

if ! echo "$ACME_ACCEPT_TOS" | grep -q "^true$\|^false$"; then
    echo "ACME_ACCEPT_TOS needs to be true or false."
    sleep inf
fi

if ! echo "$ACME_FOLLOW_CNAME" | grep -q "^true$\|^false$"; then
    echo "ACME_FOLLOW_CNAME needs to be true or false."
    sleep inf
fi

if ! echo "$CUSTOM_OCSP_STAPLING" | grep -q "^true$\|^false$"; then
    echo "CUSTOM_OCSP_STAPLING needs to be true or false."
    sleep inf
fi

if [ "$ACME_PROFILE" != "none" ] && [ "$(curl -sSL "$ACME_SERVER" | jq --arg p "$ACME_PROFILE" '.meta.profiles[$p]')" = "null" ]; then
    if [ "$(curl -sSL "$ACME_SERVER" | jq -r ".newNonce")" != "null" ]; then
        echo "The ACME_PROFILE seems to be not supported by the ACME_SERVER."
        sleep inf
    else
        echo "Cannot check if the ACME_PROFILE is supported by the ACME_SERVER since the ACME_SERVER is down."
    fi
fi


if ! echo "$PUID" | grep -q "^[0-9]\+$"; then
    echo "PUID needs to be a number."
    sleep inf
fi

if ! echo "$PGID" | grep -q "^[0-9]\+$"; then
    echo "PGID needs to be a number"
    sleep inf
fi

if [ "$PGID" != "0" ] && [ "$PUID" = "0" ]; then
    echo "You've set PGID but not PUID. Which is required."
    sleep inf
fi

if [ "$PGID" = "0" ] && [ "$PUID" != "0" ]; then
    echo "You've set PUID but not PGID. Are you sure that this is what you wanted?"
fi


if ! echo "$NPM_PORT" | grep -q "^[0-9]\+$"; then
    echo "NPM_PORT needs to be a number."
    sleep inf
fi


if ! echo "$NPM_LISTEN_LOCALHOST" | grep -q "^true$\|^false$"; then
    echo "NPM_LISTEN_LOCALHOST needs to be true or false."
    sleep inf
fi

if [ "$NPM_LISTEN_LOCALHOST" = "true" ]; then
    export NPM_IPV4_BINDING="127.0.0.1"
    export NPM_IPV6_BINDING="[::1]"
fi



if ! echo "$HTTP_PORT" | grep -q "^[0-9]\+$"; then
    echo "HTTP_PORT needs to be a number."
    sleep inf
fi

if ! echo "$HTTPS_PORT" | grep -q "^[0-9]\+$"; then
    echo "HTTPS_PORT needs to be a number."
    sleep inf
fi

if ! echo "$IPV4_BINDING" | grep -q "^\([0-9]\{1,3\}\.\)\{3\}[0-9]\{1,3\}$"; then
    echo "IPV4_BINDING needs to be a IPv4-Address: four blocks of numbers separated by dots."
    sleep inf
fi

if ! echo "$NPM_IPV4_BINDING" | grep -q "^\([0-9]\{1,3\}\.\)\{3\}[0-9]\{1,3\}$"; then
    echo "NPM_IPV4_BINDING needs to be a IPv4-Address: four blocks of numbers separated by dots."
    sleep inf
fi


if ! echo "$IPV6_BINDING" | grep -q "^\[[0-9a-fA-F:]\+\]$"; then
    echo "IPV6_BINDING needs to be a IPv6-Address inside []: letters a-f or A-F, numbers 0-9 and colons."
    sleep inf
fi

if ! echo "$NPM_IPV6_BINDING" | grep -q "^\[[0-9a-fA-F:]\+\]$"; then
    echo "NPM_IPV6_BINDING needs to be a IPv6-Address inside []: letters a-f or A-F, numbers 0-9 and colons."
    sleep inf
fi

if ! echo "$DISABLE_IPV6" | grep -q "^true$\|^false$"; then
    echo "DISABLE_IPV6 needs to be true or false."
    sleep inf
fi


if ! echo "$DEFAULT_CERT_ID" | grep -q "^[0-9]\+$"; then
    echo "DEFAULT_CERT_ID needs to be a number."
    sleep inf
fi

DUMMY_CERT_CN="$(printf '%s\n' "$DUMMY_CERT_SAN" | sed 's|^[^:]*:\([^,]*\).*|\1|')"
export DUMMY_CERT_CN
if [ "${#DUMMY_CERT_CN}" -gt 64 ]; then export DUMMY_CERT_CN="localhost"; fi
if printf '%s\n' "$DUMMY_CERT_SAN" | grep -q "[[:space:]\$#\"'\\]" || ! openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:secp384r1 -x509 -nodes -subj "/CN=$DUMMY_CERT_CN" -addext "subjectAltName=critical,$DUMMY_CERT_SAN" -keyout /dev/null -out /dev/null > /dev/null 2>&1; then
    echo "DUMMY_CERT_SAN needs to be a valid comma separated list of SAN entries like DNS:<name> or IP:<address> without whitespaces or special characters."
    sleep inf
fi

if ! echo "$DISABLE_HTTP" | grep -q "^true$\|^false$"; then
    echo "DISABLE_HTTP needs to be true or false."
    sleep inf
fi

if [ "$HTTP_PORT" = "$HTTPS_PORT" ] && [ "$DISABLE_HTTP" = "false" ]; then
    echo "HTTP_PORT and HTTPS_PORT need to be different."
    sleep inf
fi

if ! echo "$LISTEN_PROXY_PROTOCOL" | grep -q "^true$\|^false$"; then
    echo "LISTEN_PROXY_PROTOCOL needs to be true or false."
    sleep inf
fi

if ! echo "$LISTEN_PROXY_PROTOCOL_HTTP" | grep -q "^true$\|^false$"; then
    echo "LISTEN_PROXY_PROTOCOL_HTTP needs to be true or false."
    sleep inf
fi

if ! echo "$LISTEN_PROXY_PROTOCOL_HTTPS" | grep -q "^true$\|^false$"; then
    echo "LISTEN_PROXY_PROTOCOL_HTTPS needs to be true or false."
    sleep inf
fi

if ! echo "$DISABLE_H3_QUIC" | grep -q "^true$\|^false$"; then
    echo "DISABLE_H3_QUIC needs to be true or false."
    sleep inf
fi

if ! echo "$ENABLE_MPTCP" | grep -q "^true$\|^false$"; then
    echo "ENABLE_MPTCP needs to be true or false."
    sleep inf
fi

if ! echo "$NGINX_QUIC_BPF" | grep -q "^true$\|^false$"; then
    echo "NGINX_QUIC_BPF needs to be true or false."
    sleep inf
fi

if ! echo "$NGINX_LOG_NOT_FOUND" | grep -q "^true$\|^false$"; then
    echo "NGINX_LOG_NOT_FOUND needs to be true or false."
    sleep inf
fi

if ! echo "$NGINX_WORKER_PROCESSES" | grep -q "^auto$\|^[0-9]\+$"; then
    echo "NGINX_WORKER_PROCESSES needs to be auto or a number."
    sleep inf
fi

if ! echo "$NGINX_WORKER_CONNECTIONS" | grep -q "^[0-9]\+$"; then
    echo "NGINX_WORKER_CONNECTIONS needs to be a number."
    sleep inf
fi

if ! echo "$NGINX_FORCE_X25519MLKEM768" | grep -q "^true$\|^false$"; then
    echo "NGINX_FORCE_X25519MLKEM768 needs to be true or false."
    sleep inf
fi

if ! echo "$NGINX_TRUST_SMALL_CURVES" | grep -q "^true$\|^false$"; then
    echo "NGINX_TRUST_SMALL_CURVES needs to be true or false."
    sleep inf
fi

if ! echo "$NGINX_TRUST_RSA_PKCS1" | grep -q "^true$\|^false$"; then
    echo "NGINX_TRUST_RSA_PKCS1 needs to be true or false."
    sleep inf
fi

if ! echo "$NGINX_DISABLE_TLS12" | grep -q "^true$\|^false$"; then
    echo "NGINX_DISABLE_TLS12 needs to be true or false."
    sleep inf
fi

if [ -n "$TRUST_IP" ] && ! echo "$TRUST_IP" | grep -q "^[0-9a-fA-F.:/ ]\+$"; then
    echo "TRUST_IP can consist of space separated IPv4/IPv6 addresses or subnets."
    sleep inf
fi

if ! echo "$TRUST_CLOUDFLARE" | grep -q "^true$\|^false$"; then
    echo "TRUST_CLOUDFLARE needs to be true or false."
    sleep inf
fi

if ! echo "$LOGROTATE" | grep -q "^true$\|^false$"; then
    echo "LOGROTATE needs to be true or false."
    sleep inf
fi

if [ -n "$LOGROTATIONS" ] && ! echo "$LOGROTATIONS" | grep -q "^[0-9]\+$"; then
    echo "LOGROTATIONS needs to be a number."
    sleep inf
fi

if [ -n "$LOGROTATE_MAXSIZE" ] && ! echo "$LOGROTATE_MAXSIZE" | grep -q "^[0-9]\+[kKMG]\?$"; then
    echo "LOGROTATE_MAXSIZE needs to be a number optionally followed by k, K, M or G."
    sleep inf
fi

if ! echo "$ACME_RUN_INTERVAL" | grep -q "^[0-9]\+$" || [ "$ACME_RUN_INTERVAL" -lt 1 ] || [ "$ACME_RUN_INTERVAL" -ge 500 ]; then
    echo "ACME_RUN_INTERVAL must be a number below 500."
    sleep inf
fi

if ! echo "$ECH_ROTATION_INTERVAL" | grep -q "^[0-9]\+$" || [ "$ECH_ROTATION_INTERVAL" -lt 1 ] || [ "$ECH_ROTATION_INTERVAL" -gt 24 ]; then
    echo "ECH_ROTATION_INTERVAL must be a number between 1 and 24."
    sleep inf
fi

if [ -n "$COOKIE_SECRET$COOKIE_SECRET_FILE" ] && [ "$(printf '%s' "${COOKIE_SECRET:-$(cat "$COOKIE_SECRET_FILE")}" | wc -c)" -lt 64 ]; then
    echo "COOKIE_SECRET/COOKIE_SECRET_FILE is shorter than 64 characters and might be weak, generate one with: openssl rand -hex 32"
fi

if ! echo "$TOKEN_MAX_EXPIRY" | grep -q "^[0-9]\+$" || [ "$TOKEN_MAX_EXPIRY" -lt 1 ]; then
    echo "TOKEN_MAX_EXPIRY must be a number of at least 1."
    sleep inf
fi


if ! echo "$GOA" | grep -q "^true$\|^false$"; then
    echo "GOA needs to be true or false."
    sleep inf
fi

if echo "$GOACLA" | grep -vq "geoip-database"; then
    if [ -s /data/geoip/GeoLite2-City.mmdb ]; then
        export GOACLA="$GOACLA --geoip-database=/data/geoip/GeoLite2-City.mmdb"
    fi
    if [ -s /data/geoip/GeoLite2-Country.mmdb ]; then
        export GOACLA="$GOACLA --geoip-database=/data/geoip/GeoLite2-Country.mmdb"
    fi
    if [ -s /data/geoip/GeoLite2-ASN.mmdb ]; then
        export GOACLA="$GOACLA --geoip-database=/data/geoip/GeoLite2-ASN.mmdb"
    fi
fi

if [ -s /data/geoip/GeoLite2-Country.mmdb ]; then
    export GEOIP_COUNTRY="true"
else
    export GEOIP_COUNTRY="false"
fi

if [ -n "$GOACLA" ] && ! echo "$GOACLA" | grep -q "^-[a-zA-Z0-9 =/_.-]\+$"; then
    echo "GOACLA must start with a hyphen and can consist of lower and upper letters a-z A-Z, numbers 0-9, spaces, equals signs, slashes, underscores, dots and hyphens."
    sleep inf
fi


if { [ -n "$INITIAL_ADMIN_EMAIL" ] && ! echo "$INITIAL_ADMIN_EMAIL" | grep -q "@.*\."; } || { [ -n "$INITIAL_ADMIN_EMAIL_FILE" ] && ! grep -q "@.*\." "$INITIAL_ADMIN_EMAIL_FILE"; }; then
    echo "INITIAL_ADMIN_EMAIL/INITIAL_ADMIN_EMAIL_FILE needs to contains a @ and one dot."
    sleep inf
fi

if { [ -n "$INITIAL_ADMIN_PASSWORD" ] && { [ "${#INITIAL_ADMIN_PASSWORD}" -lt 8 ] || [ "${#INITIAL_ADMIN_PASSWORD}" -gt 255 ]; }; } || { [ -n "$INITIAL_ADMIN_PASSWORD_FILE" ] && ! grep -qxE ".{8,255}" "$INITIAL_ADMIN_PASSWORD_FILE"; }; then
    echo "INITIAL_ADMIN_PASSWORD/INITIAL_ADMIN_PASSWORD_FILE needs to be between 8 and 255 characters long."
    sleep inf
fi

if [ -n "$INITIAL_DEFAULT_PAGE" ] && ! echo "$INITIAL_DEFAULT_PAGE" | grep -q "^\(404\|444\|redirect\|congratulations\|html\)$"; then
    echo "INITIAL_DEFAULT_PAGE needs to be 404, 444, redirect, congratulations or html."
    sleep inf
fi

if { [ -n "$INITIAL_ADMIN_EMAIL$INITIAL_ADMIN_EMAIL_FILE" ] || [ -n "$INITIAL_ADMIN_PASSWORD$INITIAL_ADMIN_PASSWORD_FILE" ]; } && { [ -z "$INITIAL_ADMIN_EMAIL$INITIAL_ADMIN_EMAIL_FILE" ] || [ -z "$INITIAL_ADMIN_PASSWORD$INITIAL_ADMIN_PASSWORD_FILE" ]; }; then
    echo "You need to set INITIAL_ADMIN_EMAIL/INITIAL_ADMIN_EMAIL_FILE and INITIAL_ADMIN_PASSWORD/INITIAL_ADMIN_PASSWORD_FILE (both are needed) or none of them."
    sleep inf
fi


if ! echo "$DISABLE_GRAVATAR" | grep -q "^true$\|^false$"; then
    echo "DISABLE_GRAVATAR needs to be true or false."
    sleep inf
fi


if ! echo "$NGINX_LOAD_NJS_MODULE" | grep -q "^true$\|^false$"; then
    echo "NGINX_LOAD_NJS_MODULE needs to be true or false."
    sleep inf
fi

if ! echo "$NGINX_LOAD_LDAP_MODULE" | grep -q "^true$\|^false$"; then
    echo "NGINX_LOAD_LDAP_MODULE needs to be true or false."
    sleep inf
fi

if ! echo "$NGINX_LOAD_NTLM_MODULE" | grep -q "^true$\|^false$"; then
    echo "NGINX_LOAD_NTLM_MODULE needs to be true or false."
    sleep inf
fi

if ! echo "$NGINX_LOAD_VHOST_TRAFFIC_STATUS_MODULE" | grep -q "^true$\|^false$"; then
    echo "NGINX_LOAD_VHOST_TRAFFIC_STATUS_MODULE needs to be true or false."
    sleep inf
fi


if [ -n "$OIDC_REDIRECT_DOMAIN" ] && echo "$OIDC_REDIRECT_DOMAIN" | grep -q "/"; then
    echo "OIDC_REDIRECT_DOMAIN must not contain /."
    sleep inf
fi

if [ -n "$OIDC_ISSUER_URL" ] && ! echo "$OIDC_ISSUER_URL" | grep -q "^https://"; then
    echo "OIDC_ISSUER_URL needs to start with https://."
    sleep inf
fi

if ! echo "$OIDC_REQUIRE_VERIFIED_EMAIL" | grep -q "^true$\|^false$"; then
    echo "OIDC_REQUIRE_VERIFIED_EMAIL needs to be true or false."
    sleep inf
fi

if ! echo "$OIDC_DISABLE_PASSWORD" | grep -q "^true$\|^false$"; then
    echo "OIDC_DISABLE_PASSWORD needs to be true or false."
    sleep inf
fi

if ! echo "$OIDC_SKIP_MFA" | grep -q "^true$\|^false$"; then
    echo "OIDC_SKIP_MFA needs to be true or false."
    sleep inf
fi

if { [ -n "$OIDC_REDIRECT_DOMAIN" ] || [ -n "$OIDC_ISSUER_URL" ] || [ -n "$OIDC_CLIENT_ID$OIDC_CLIENT_ID_FILE" ] || [ -n "$OIDC_CLIENT_SECRET$OIDC_CLIENT_SECRET_FILE" ]; } && { [ -z "$OIDC_REDIRECT_DOMAIN" ] || [ -z "$OIDC_ISSUER_URL" ] || [ -z "$OIDC_CLIENT_ID$OIDC_CLIENT_ID_FILE" ] || [ -z "$OIDC_CLIENT_SECRET$OIDC_CLIENT_SECRET_FILE" ]; }; then
    echo "You need to set OIDC_REDIRECT_DOMAIN, OIDC_ISSUER_URL, OIDC_CLIENT_ID/OIDC_CLIENT_ID_FILE and OIDC_CLIENT_SECRET/OIDC_CLIENT_SECRET_FILE (all are needed) or none of them."
    sleep inf
elif [ "$OIDC_DISABLE_PASSWORD" = "true" ] && [ -z "$OIDC_REDIRECT_DOMAIN" ] && [ -z "$OIDC_ISSUER_URL" ] && [ -z "$OIDC_CLIENT_ID" ] && [ -z "$OIDC_CLIENT_SECRET" ]; then
    echo "You need to configure OIDC to enable OIDC_DISABLE_PASSWORD."
    sleep inf
elif [ "$OIDC_SKIP_MFA" = "true" ] && [ -z "$OIDC_REDIRECT_DOMAIN" ] && [ -z "$OIDC_ISSUER_URL" ] && [ -z "$OIDC_CLIENT_ID" ] && [ -z "$OIDC_CLIENT_SECRET" ]; then
    echo "You need to configure OIDC to enable OIDC_SKIP_MFA."
    sleep inf
fi


if ! echo "$AUTH_REQUEST_ANUBIS_USE_CUSTOM_IMAGES" | grep -q "^true$\|^false$"; then
    echo "AUTH_REQUEST_ANUBIS_USE_CUSTOM_IMAGES needs to be true or false."
    sleep inf
fi

if [ -n "$AUTH_REQUEST_ANUBIS_UPSTREAM" ] && ! echo "$AUTH_REQUEST_ANUBIS_UPSTREAM" | grep -q "^https\?://\(\([^/:]\+\|\[[0-9a-fA-F:]\+\]\):[0-9]\+\|cu_[^/:]\+\|up_[0-9]\+\)$"; then
    echo "AUTH_REQUEST_ANUBIS_UPSTREAM needs to contain the scheme, the target ip/domain/hostname and port or the scheme and the name of a cu_ or up_ upstream block but is not allowed to contain a path."
    sleep inf
fi

if [ -n "$AUTH_REQUEST_TINYAUTH_UPSTREAM" ] && ! echo "$AUTH_REQUEST_TINYAUTH_UPSTREAM" | grep -q "^https\?://\(\([^/:]\+\|\[[0-9a-fA-F:]\+\]\):[0-9]\+\|cu_[^/:]\+\|up_[0-9]\+\)$"; then
    echo "AUTH_REQUEST_TINYAUTH_UPSTREAM needs to contain the scheme, the target ip/domain/hostname and port or the scheme and the name of a cu_ or up_ upstream block but is not allowed to contain a path."
    sleep inf
fi

if [ -n "$AUTH_REQUEST_OAUTH2PROXY_UPSTREAM" ] && ! echo "$AUTH_REQUEST_OAUTH2PROXY_UPSTREAM" | grep -q "^https\?://\(\([^/:]\+\|\[[0-9a-fA-F:]\+\]\):[0-9]\+\|cu_[^/:]\+\|up_[0-9]\+\)$"; then
    echo "AUTH_REQUEST_OAUTH2PROXY_UPSTREAM needs to contain the scheme, the target ip/domain/hostname and port or the scheme and the name of a cu_ or up_ upstream block but is not allowed to contain a path."
    sleep inf
fi

if [ -n "$AUTH_REQUEST_VOIDAUTH_UPSTREAM" ] && ! echo "$AUTH_REQUEST_VOIDAUTH_UPSTREAM" | grep -q "^https\?://\(\([^/:]\+\|\[[0-9a-fA-F:]\+\]\):[0-9]\+\|cu_[^/:]\+\|up_[0-9]\+\)$"; then
    echo "AUTH_REQUEST_VOIDAUTH_UPSTREAM needs to contain the scheme, the target ip/domain/hostname and port or the scheme and the name of a cu_ or up_ upstream block but is not allowed to contain a path."
    sleep inf
fi

if [ -n "$AUTH_REQUEST_AUTHELIA_UPSTREAM" ] && ! echo "$AUTH_REQUEST_AUTHELIA_UPSTREAM" | grep -q "^https\?://\(\([^/:]\+\|\[[0-9a-fA-F:]\+\]\):[0-9]\+\|cu_[^/:]\+\|up_[0-9]\+\)$"; then
    echo "AUTH_REQUEST_AUTHELIA_UPSTREAM needs to contain the scheme, the target ip/domain/hostname and port or the scheme and the name of a cu_ or up_ upstream block but is not allowed to contain a path."
    sleep inf
fi

if [ -n "$AUTH_REQUEST_AUTHENTIK_UPSTREAM" ] && ! echo "$AUTH_REQUEST_AUTHENTIK_UPSTREAM" | grep -q "^https\?://\(\([^/:]\+\|\[[0-9a-fA-F:]\+\]\):[0-9]\+\|cu_[^/:]\+\|up_[0-9]\+\)$"; then
    echo "AUTH_REQUEST_AUTHENTIK_UPSTREAM needs to contain the scheme, the target ip/domain/hostname and port or the scheme and the name of a cu_ or up_ upstream block but is not allowed to contain a path."
    sleep inf
fi


if [ "$ACME_MUST_STAPLE" = "true" ] && [ "$ACME_OCSP_STAPLING" = "false" ]; then
    export ACME_OCSP_STAPLING="true"
    echo "setting ACME_OCSP_STAPLING to true, since ACME_MUST_STAPLE is set to true."
fi

if [ "$LISTEN_PROXY_PROTOCOL" = "true" ] && [ "$LISTEN_PROXY_PROTOCOL_HTTP" = "false" ]; then
    export LISTEN_PROXY_PROTOCOL_HTTP="true"
    echo "setting LISTEN_PROXY_PROTOCOL_HTTP to true, since LISTEN_PROXY_PROTOCOL is set to true."
fi

if [ "$LISTEN_PROXY_PROTOCOL" = "true" ] && [ "$LISTEN_PROXY_PROTOCOL_HTTPS" = "false" ]; then
    export LISTEN_PROXY_PROTOCOL_HTTPS="true"
    echo "setting LISTEN_PROXY_PROTOCOL_HTTPS to true, since LISTEN_PROXY_PROTOCOL is set to true."
fi

if [ "$LISTEN_PROXY_PROTOCOL_HTTPS" = "true" ] && [ "$DISABLE_H3_QUIC" = "false" ]; then
    export DISABLE_H3_QUIC="true"
    echo "setting DISABLE_H3_QUIC to true, since LISTEN_PROXY_PROTOCOL_HTTPS is set to true."
fi

if [ "$NGINX_QUIC_BPF" = "true" ] && [ "$DISABLE_H3_QUIC" = "false" ] && ! capsh --has-p=cap_bpf --has-p=cap_perfmon --has-p=cap_net_admin; then
    echo "NGINX_QUIC_BPF requires the caps BPF, PERFMON and NET_ADMIN, but at least one of them is missing. Please add them to the NPMplus container (see cap_add of the compose file) or set NGINX_QUIC_BPF to false."
    sleep inf
fi

if [ "$LISTEN_PROXY_PROTOCOL_HTTP" != "$LISTEN_PROXY_PROTOCOL_HTTPS" ]; then
    echo "LISTEN_PROXY_PROTOCOL_HTTP and LISTEN_PROXY_PROTOCOL_HTTPS are different, please note that only the proxy protocol realip header will be read, but not the X-Forwarded-For http header."
fi

if [ "$NGINX_FORCE_X25519MLKEM768" = "true" ] && [ "$NGINX_DISABLE_TLS12" = "false" ]; then
    export NGINX_DISABLE_TLS12="true"
    echo "setting NGINX_DISABLE_TLS12 to true, since NGINX_FORCE_X25519MLKEM768 is set to true."
fi

if [ "$NGINX_FORCE_X25519MLKEM768" = "true" ] && [ "$NGINX_TRUST_SMALL_CURVES" = "true" ]; then
    export NGINX_TRUST_SMALL_CURVES="false"
    echo "setting NGINX_TRUST_SMALL_CURVES to false, since NGINX_FORCE_X25519MLKEM768 is set to true."
fi

if [ "$GOA" = "true" ] && [ "$LOGROTATE" = "false" ]; then
    export LOGROTATE="true"
    echo "setting LOGROTATE to true, since GOA is set to true."
fi


TV="28"
ENV_SHA512SUM="$( (grep "env\.[A-Z0-9_]\+" -roh /app/templates | sed "s|env.||g" | sort | uniq | xargs printenv; echo "$NPM_PORT"; echo "$TV") | tr -d "\n" | sha512sum | cut -d" " -f1)"
export ENV_SHA512SUM
if [ ! -s /data/npmplus/env.sha512sum ] || [ "$(cat /data/npmplus/env.sha512sum)" != "$ENV_SHA512SUM" ]; then
    echo "At least one env or the template version changed, all hosts will be regenerated. Please make sure to read the changelog."
    export REGENERATE_ALL="true"
fi

exec start.sh
