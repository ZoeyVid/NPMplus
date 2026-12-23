#!/usr/bin/env sh

if [ -s /data/tls/ech/cron.sh ]; then
    jq '{current: [], previous: .current, oldest: .previous}' /data/tls/ech/config-ids.json > /data/tls/ech/config-ids.json.tmp && mv /data/tls/ech/config-ids.json.tmp /data/tls/ech/config-ids.json

    chmod +x /data/tls/ech/cron.sh
    /data/tls/ech/cron.sh

    : > /data/tls/ech/nginx.conf

    rm -f /data/tls/ech/*-oldest.ech
    for file in /data/tls/ech/*-previous.ech; do
        if [ -s "$file" ]; then mv "$file" "${file%-previous.ech}-oldest.ech"; fi
    done
    for file in /data/tls/ech/*-current.ech; do
        if [ -s "$file" ]; then mv "$file" "${file%-current.ech}-previous.ech"; fi
    done
    for file in /data/tls/ech/*-new.ech; do
        if [ -s "$file" ]; then mv "$file" "${file%-new.ech}-current.ech"; fi
    done

    for file in /data/tls/ech/*.ech; do
        [ -s "$file" ] && echo "ssl_ech_file $file;" >> /data/tls/ech/nginx.conf
    done
    curl -sSfL --out-null --unix-socket /run/nginx-control.sock -X PATCH http://localhost/1/control/config
elif [ -s /data/tls/ech/nginx.conf ]; then
    : > /data/tls/ech/nginx.conf
    rm -f /data/tls/ech/*.ech
    jq -n '{current: [], previous: [], oldest: []}' > /data/tls/ech/config-ids.json

    curl -sSfL --out-null --unix-socket /run/nginx-control.sock -X PATCH http://localhost/1/control/config
fi
