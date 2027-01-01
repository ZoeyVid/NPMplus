#!/usr/bin/env sh

if [ ! -s /data/tls/dummycert.pem ] || [ ! -s /data/tls/dummykey.pem ] || openssl x509 -checkend 71280000 -noout -in /data/tls/dummycert.pem > /dev/null || ! openssl x509 -checkend 8208000 -noout -in /data/tls/dummycert.pem > /dev/null || [ "$(openssl x509 -noout -subject -ext subjectAltName -in /data/tls/dummycert.pem)" != "$(openssl req -new -x509 -key /data/tls/dummykey.pem -subj "/CN=$DUMMY_CERT_CN" -addext "subjectAltName=critical,$DUMMY_CERT_SAN" | openssl x509 -noout -subject -ext subjectAltName)" ]; then
    rm -vrf /data/tls/dummycert.pem /data/tls/dummykey.pem
    openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:secp384r1 -x509 -days 825 -nodes -subj "/CN=$DUMMY_CERT_CN" -sha512 -addext "subjectAltName=critical,$DUMMY_CERT_SAN" -addext "basicConstraints=critical,CA:FALSE" -addext "extendedKeyUsage=serverAuth" -keyout /data/tls/dummykey.pem -out /data/tls/dummycert.pem
fi
