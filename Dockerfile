# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
FROM alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS nginx
SHELL ["/bin/ash", "-eo", "pipefail", "-c"]

ARG LUAJIT_INC=/usr/local/include/luajit-2.1
ARG LUAJIT_LIB=/usr/local/lib

ARG AWSLC_VER=99ba05918ab9a80159d7404f8aefc2c21fb668ed # v5.19.0

ARG LJ_VER=2769af8852a4b32687dfdfc55040c4cb4e6a8417 # v2.1-20261117
ARG LCJ_VER=5f53e878d0441e1555f53060178c61d161079e06 # 2.1.0.20

ARG NGINX_VER=e9b917e3736f8088f5e950cd118a9767760cb3b4 # release-1.31.11

ARG NB_VER=3dd0596324054b7a601aa0cbeced70742886527a # 1.1.1
ARG NUB_VER=099e28e2cb47d4dc49fe7b67b1535c403812093e # 1.1.1
ARG ZNM_VER=0d628a42e9af717afc81d75f600ff5b4836a5cb6 # 0.2.1
ARG NHUZFM_VER=ecbeec04a4f4aa09c4c505c345129d89fe02329d # 1.1.1
ARG NF_VER=70311f239ec1e88ff79c669d126d08532ddb8554 # v0.6.0
ARG HMNM_VER=e30b10e0bb1cfb042d76ba3a865410ff95d65660 # v0.42
ARG NDK_VER=bd44d16302273052d6005d7bdb55f74e23813de3 # v0.3.4
ARG LNM_VER=95ef1f5ebeaed5d9191efd56532b26169cdfb49f # v0.10.32rc9

ARG NJS_VER=d2dc8a98c2ada798a799b4c989f5bbd34a94db0f # 1.0.3
ARG NAL_VER=2e525b8d81cc7a5745ab2412f36383fb9f5bcb10 # v1.4.1
ARG VTS_VER=38b8612527ecb003ea15cefe934f302cf1a7c27e # v0.2.7
ARG NNTLM_VER=3da77b0cb30e517dfee01d7e7f7d649144d24051 # master


WORKDIR /src
COPY patches /src/patches
COPY rootfs/usr/local/bin/git-clone-commit.sh /usr/local/bin/git-clone-commit.sh

RUN apk upgrade --no-cache -a && \
    apk add --no-cache git clang lld compiler-rt llvm-libunwind-dev libc++-dev linux-headers cmake ninja make pkgconf llvm file \
                       libatomic_ops-dev pcre2-dev zlib-ng-dev brotli-dev zstd-dev libxslt-dev openldap-dev quickjs-ng-dev libmaxminddb-dev clang-dev

RUN for f in $(apk info --no-cache -qL libgcc-static libstdc++-dev); do rm -v /"$f"; done && \
    echo "-fuse-ld=lld --rtlib=compiler-rt --unwindlib=libunwind -stdlib=libc++ -D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_EXTENSIVE" | tee /etc/clang*/*.cfg

ARG CC=clang
ARG CXX=clang++
ARG AR=llvm-ar

ARG FLAGS
ARG CFLAGS="$FLAGS -m64 -O3 -pipe -flto=full -ffunction-sections -fdata-sections -fno-math-errno -ffp-contract=fast -fstack-clash-protection -fstack-protector-strong -fzero-call-used-regs=used-gpr -fstrict-flex-arrays=3 -ftrivial-auto-var-init=zero -fno-delete-null-pointer-checks -fno-strict-overflow -fno-strict-aliasing -fno-semantic-interposition -fno-plt -U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=3 -Wformat=2 -Werror=format-security"
ARG CXXFLAGS="$CFLAGS"
ARG LDFLAGS="-m64 -Wl,-s -Wl,-O2 -Wl,--lto-O3 -Wl,--icf=safe -Wl,--gc-sections -Wl,-z,noexecstack -Wl,-z,relro -Wl,-z,now -Wl,--sort-common -Wl,--as-needed -Wl,-z,pack-relative-relocs -Wl,--no-copy-dt-needed-entries"

RUN git config --global advice.detachedHead false && \
    git config --global init.defaultBranch main

RUN git-clone-commit.sh https://github.com/aws/aws-lc "$AWSLC_VER" /src/aws-lc && \
    cd /src/aws-lc && \
    git apply /src/patches/aws-lc/cipher-preference.patch && \
    cmake /src/aws-lc -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=ON -DDISABLE_GO=ON -DDISABLE_PERL=ON -DBUILD_TESTING=OFF && \
    ninja install

RUN git-clone-commit.sh https://github.com/openresty/luajit2 "$LJ_VER" /src/luajit2 && \
    git -C /src/luajit2 apply /src/patches/luajit2/llvm-libunwind.patch && \
    make -j "$(nproc)" -C /src/luajit2 install CC="$CC" TARGET_AR="$AR rcus" XCFLAGS="-DLUAJIT_ENABLE_LUA52COMPAT -DLUAJIT_NUMMODE=2"

RUN git-clone-commit.sh https://github.com/openresty/lua-cjson "$LCJ_VER" /src/lua-cjson && \
    make -j "$(nproc)" -C /src/lua-cjson install CFLAGS="$CFLAGS" LUA_INCLUDE_DIR="$LUAJIT_INC"

RUN git-clone-commit.sh https://github.com/nginx/nginx "$NGINX_VER" /src/nginx && \
    git -C /src/nginx apply /src/patches/nginx/*.patch && \
    \
    git-clone-commit.sh https://github.com/HanadaLee/ngx_http_brotli_module "$NB_VER" /src/ngx_http_brotli_module && \
    git-clone-commit.sh https://github.com/HanadaLee/ngx_http_unbrotli_filter_module "$NUB_VER" /src/ngx_http_unbrotli_filter_module && \
    git-clone-commit.sh https://github.com/HanadaLee/ngx_http_zstd_module "$ZNM_VER" /src/zstd-nginx-module && \
    git-clone-commit.sh https://github.com/HanadaLee/ngx_http_unzstd_filter_module "$NHUZFM_VER" /src/ngx_http_unzstd_filter_module && \
    git-clone-commit.sh https://github.com/aperezdc/ngx-fancyindex "$NF_VER" /src/ngx-fancyindex && \
    git -C /src/ngx-fancyindex apply /src/patches/ngx-fancyindex/close-headerfooter-files.patch && \
    git-clone-commit.sh https://github.com/openresty/headers-more-nginx-module "$HMNM_VER" /src/headers-more-nginx-module && \
    git -C /src/headers-more-nginx-module apply /src/patches/headers-more-nginx-module/subrequest-single-part.patch && \
    git-clone-commit.sh https://github.com/vision5/ngx_devel_kit "$NDK_VER" /src/ngx_devel_kit && \
    git-clone-commit.sh https://github.com/openresty/lua-nginx-module "$LNM_VER" /src/lua-nginx-module && \
    git -C /src/lua-nginx-module apply /src/patches/lua-nginx-module/aws-lc.patch && \
    \
    git-clone-commit.sh https://github.com/nginx/njs "$NJS_VER" /src/njs && \
    git -C /src/njs apply /src/patches/njs/zlib-ng.patch && \
    git-clone-commit.sh https://github.com/kvspb/nginx-auth-ldap "$NAL_VER" /src/nginx-auth-ldap && \
    git-clone-commit.sh https://github.com/vozlt/nginx-module-vts "$VTS_VER" /src/nginx-module-vts && \
    git-clone-commit.sh https://github.com/gabihodoroaga/nginx-ntlm-module "$NNTLM_VER" /src/nginx-ntlm-module

RUN cd /src/nginx && \
    /src/nginx/auto/configure \
    --build=NPMplus \
    --user=root \
    --group=root \
    --with-debug \
    --with-compat \
    --with-threads \
    --with-file-aio \
    --with-libatomic \
    --with-control-api \
    --with-pcre \
    --with-pcre-jit \
    --without-select_module \
    --without-poll_module \
    --with-stream \
    --with-stream_ssl_module \
    --with-stream_ssl_preread_module \
    --with-stream_realip_module \
    --with-stream_geoip_module \
    --with-http_v2_module \
    --with-http_v3_module \
    --with-http_ssl_module \
    --with-http_realip_module \
    --with-http_gunzip_module \
    --with-http_gzip_static_module \
    --with-http_sub_module \
    --with-http_json_module \
    --with-http_geoip_module \
    --with-http_addition_module \
    --with-http_stub_status_module \
    --with-http_auth_request_module \
    --add-module=/src/ngx_http_brotli_module \
    --add-module=/src/ngx_http_unbrotli_filter_module \
    --add-module=/src/zstd-nginx-module \
    --add-module=/src/ngx_http_unzstd_filter_module \
    --add-module=/src/ngx-fancyindex \
    --add-module=/src/headers-more-nginx-module \
    --add-module=/src/ngx_devel_kit \
    --add-module=/src/lua-nginx-module \
    --add-dynamic-module=/src/njs/nginx \
    --add-dynamic-module=/src/nginx-auth-ldap \
    --add-dynamic-module=/src/nginx-module-vts \
    --add-dynamic-module=/src/nginx-ntlm-module \
    --with-ld-opt="$LDFLAGS" && \
    \
    make -j "$(nproc)" install

RUN find /usr/local/nginx/modules -name "*.so" -exec llvm-strip -s {} \; && \
    llvm-strip -s /usr/local/nginx/sbin/nginx && \
    llvm-strip -s /usr/local/lib/libcrypto.so && \
    llvm-strip -s /usr/local/lib/libssl.so && \
    llvm-strip -s /usr/local/bin/bssl && \
    \
    find /usr/local/nginx/modules -name "*.so" -exec file {} \; && \
    file /usr/local/nginx/sbin/nginx && \
    file /usr/local/lib/libcrypto.so && \
    file /usr/local/lib/libssl.so && \
    file /usr/local/bin/bssl && \
    /usr/local/nginx/sbin/nginx -V


FROM --platform="$BUILDPLATFORM" node:26.15.1-alpine3.25@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS frontend
SHELL ["/bin/ash", "-eo", "pipefail", "-c"]
ARG NODE_ENV=production
ARG NODE_OPTIONS=--use-openssl-ca
WORKDIR /app
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml /app/
RUN apk upgrade --no-cache -a && \
    apk add --no-cache --virtual nodejs && \
    apk add --no-cache pnpm brotli && \
    pnpm install --frozen-lockfile
COPY frontend /app
RUN pnpm vite build && \
    find /app/dist -type f ! -name "*.jpg" ! -name "*.png" -print0 | xargs -r0 -P "$(nproc)" -n 1 brotli -q 11 -sf

FROM --platform=$BUILDPLATFORM node:26.15.1-alpine3.25@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS backend
ARG NODE_ENV=production
ARG NODE_OPTIONS=--use-openssl-ca
WORKDIR /app
COPY backend/package.json backend/pnpm-lock.yaml backend/pnpm-workspace.yaml /app/
RUN apk upgrade --no-cache -a && \
    apk add --no-cache --virtual nodejs && \
    apk add --no-cache pnpm && \
    pnpm install --frozen-lockfile --prod && \
    find /app/node_modules -name "*.map" -delete
COPY backend /app


FROM node:26.15.1-alpine3.25@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS node
RUN apk upgrade --no-cache -a && \
    apk add --no-cache binutils file && \
    strip -s /usr/local/bin/node && \
    file /usr/local/bin/node


FROM --platform="$BUILDPLATFORM" golang:1.27.5-alpine3.25@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS lego
ARG LEGO_VER=5a36ab2498a81306e1b71e893fe0123c6216dccc # v5.10.3
ARG TARGETARCH
COPY patches/lego /src/patches/lego
COPY rootfs/usr/local/bin/git-clone-commit.sh /usr/local/bin/git-clone-commit.sh
RUN apk upgrade --no-cache -a && \
    apk add --no-cache git make file && \
    git-clone-commit.sh https://github.com/go-acme/lego "$LEGO_VER" /src/lego && \
    git -C /src/lego apply /src/patches/lego/propagation-wait-once.patch && \
    GOARCH="$TARGETARCH" make -C /src/lego build && \
    file /src/lego/dist/lego


FROM alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
SHELL ["/bin/ash", "-eo", "pipefail", "-c"]
ENV NODE_ENV=production
ENV NODE_OPTIONS=--use-openssl-ca

ARG LUA_LIB_DIR=/usr/local/share/lua/5.1

ARG LRC_VER=f3fa980d5037915814e0037bfd52190f7fefa37b # v0.1.35rc4
ARG LRL_VER=3ff6300e68b73ba20e909c7d16bd839aef2e5a4b # v0.15
ARG LRS_VER=282590f58d4c927226492e0211b974d72b759329 # v0.19
ARG LRH_VER=03995ff9a08194d48d446ed2fa099cd6de38fbef # v0.18.0
ARG LRO_VER=a7bbbb672ec72dc2166a713d6b2863901a0172cd # 1.10.1
ARG LCSB_VER=26314ef0930c5128d75a914e318c1ec19729dc25 # main

COPY --from=nginx /usr/local/nginx            /usr/local/nginx
COPY --from=nginx /usr/local/bin/bssl         /usr/local/bin/bssl
COPY --from=nginx /usr/local/lib/libssl.so    /usr/local/lib/libssl.so
COPY --from=nginx /usr/local/lib/libcrypto.so /usr/local/lib/libcrypto.so
COPY --from=nginx /usr/local/lib/libluajit-5.1.so.2 /usr/local/lib/libluajit-5.1.so.2
COPY --from=nginx /usr/local/lib/lua          /usr/local/lib/lua

COPY --from=backend  /app                /app
COPY --from=node     /usr/local/bin/node /usr/local/bin/node
COPY --from=lego     /src/lego/dist/lego /usr/local/bin/lego

COPY rootfs  /
COPY MIT.LICENSE /MIT.LICENSE
COPY COPYING /COPYING

WORKDIR /app
RUN apk upgrade --no-cache -a && \
    apk add --no-cache tzdata tini dinit llvm-libunwind libc++ \
                       pcre2 zlib-ng brotli zstd libxml2 libldap quickjs-ng-libs libmaxminddb-libs \
                       jq curl openssl libcap-utils libjwt-tools shadow su-exec \
                       bash bash-completion nano \
                       logrotate goaccess \
                       git make \
                       libatomic libstdc++ && \
    \
    git config --global advice.detachedHead false && \
    git config --global init.defaultBranch main && \
    \
    git-clone-commit.sh https://github.com/openresty/lua-resty-core "$LRC_VER" /src/lua-resty-core && \
    make -j "$(nproc)" -C /src/lua-resty-core install && \
    git-clone-commit.sh https://github.com/openresty/lua-resty-lrucache "$LRL_VER" /src/lua-resty-lrucache && \
    make -j "$(nproc)" -C /src/lua-resty-lrucache install && \
    git-clone-commit.sh https://github.com/openresty/lua-resty-string "$LRS_VER" /src/lua-resty-string && \
    make -j "$(nproc)" -C /src/lua-resty-string install && \
    git-clone-commit.sh https://github.com/ledgetech/lua-resty-http "$LRH_VER" /src/lua-resty-http && \
    make -j "$(nproc)" -C /src/lua-resty-http install && \
    git-clone-commit.sh https://github.com/fffonion/lua-resty-openssl "$LRO_VER" /src/lua-resty-openssl && \
    make -j "$(nproc)" -C /src/lua-resty-openssl install && \
    sed -i 's|^local legacy_nids = {}$|C.ERR_clear_error()\n&|' "$LUA_LIB_DIR"/resty/openssl/pkey.lua && \
    \
    git-clone-commit.sh https://github.com/crowdsecurity/lua-cs-bouncer "$LCSB_VER" /src/lua-cs-bouncer && \
    mv /src/lua-cs-bouncer/lib/* "$LUA_LIB_DIR" && \
    mv /src/lua-cs-bouncer/templates/captcha.html /etc/captcha.html.original && \
    mv /src/lua-cs-bouncer/templates/ban.html /etc/ban.html.original && \
    \
    rm -vr /src && \
    apk del --no-cache git make && \
    \
    ln -s /usr/local/nginx/sbin/nginx /usr/local/bin/nginx && \
    ln -s /app/password-reset.js /usr/local/bin/password-reset.js && \
    ln -s /app/lib/ocsp.js /usr/local/bin/ocsp.js && \
    ln -s /app/index.js /usr/local/bin/index.js && \
    \
    chmod +x /usr/local/bin/*

COPY --from=frontend /app/dist /app/frontend

ENTRYPOINT ["tini", "--", "entrypoint.sh"]
HEALTHCHECK CMD ["healthcheck.sh"]

LABEL com.centurylinklabs.watchtower.monitor-only="true"
LABEL wud.watch="false"
LABEL wud.watch.digest="false"
