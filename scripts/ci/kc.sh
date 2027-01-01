#!/bin/bash
# three cases: as today, open to every program of the user, same own certificate
cd "$(mktemp -d)"; here=$1
for p in A B; do sed "s/MARKER/\"$p\"/" "$here/scripts/ci/kc.swift" > $p.swift; swiftc $p.swift -o $p 2>/dev/null; codesign -f -s - -i app.test.kc $p; done
security create-keychain -p pw t.keychain-db; security set-keychain-settings t.keychain-db; security unlock-keychain -p pw t.keychain-db; security list-keychains -d user -s "$PWD/t.keychain-db"; security default-keychain -d user -s "$PWD/t.keychain-db"
part() { security dump-keychain -a t.keychain-db 2>/dev/null | grep -A3 -i partition | head -4; }
echo "== 1 as today"; ./A add one; ./A read one; ./B read one; ./B write one; ./B read one; part
echo "== 2 open to all programs"; ./A addopen two; ./A read two; ./B read two; ./B write two; ./B read two; ./A read two
echo "== 3 own certificate"
printf '[req]\ndistinguished_name=d\nx509_extensions=x\nprompt=no\n[d]\nCN=kc test\n[x]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\n' > c.cnf
openssl req -x509 -newkey rsa:2048 -nodes -keyout k.pem -out c.pem -days 30 -config c.cnf 2>/dev/null
openssl pkcs12 -export -legacy -inkey k.pem -in c.pem -out c.p12 -passout pass:pw 2>/dev/null || openssl pkcs12 -export -inkey k.pem -in c.pem -out c.p12 -passout pass:pw
security import c.p12 -k t.keychain-db -P pw -T /usr/bin/codesign; security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k pw t.keychain-db >/dev/null 2>&1
h=$(security find-identity -p codesigning t.keychain-db | awk '/kc test/{print $2; exit}'); echo "identity $h"
for p in A B; do codesign -f -s "$h" -i app.test.kc --keychain "$PWD/t.keychain-db" $p; codesign -d -r- $p 2>&1 | tail -1; done
./A add three; ./A read three; ./B read three; ./B write three; ./B read three
exit 0
