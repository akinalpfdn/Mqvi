# Cloudflare: accept only your own Cloudflare traffic

Anyone who finds the server's IP can skip Cloudflare and forge `CF-IPCountry` (LiveKit region) and
`CF-Connecting-IP`. Authenticated Origin Pulls with your own certificate closes that: Caddy refuses
any connection without it. Needs Caddy 2.8+, `jq`, SSL mode **Full (strict)**, and an API token with
Zone → SSL and Certificates → Edit. LiveKit and TURN are not affected. Run everything on your own
computer; only step 3 touches the server, and only the public `ca.pem` goes there.

```bash
DOMAIN=mqvi.example ORIGIN_IP=203.0.113.10 ZONE_ID=... CF_TOKEN=...
API=https://api.cloudflare.com/client/v4/zones/$ZONE_ID/origin_tls_client_auth
direct() { curl -sS -o /dev/null -w '%{http_code}\n' --resolve $DOMAIN:443:$ORIGIN_IP "$@" https://$DOMAIN/api/health; }
direct    # 200 today: this is the hole
```

**1. Certificate (10 years):**

```bash
mkdir -p ~/aop && cd ~/aop && umask 077
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout ca.key -out ca.pem -subj "/CN=origin-pull CA" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign"
openssl req -newkey rsa:2048 -nodes -keyout client.key -out client.csr -subj "/CN=cloudflare-origin-pull"
openssl x509 -req -in client.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 3650 -out client.pem \
  -extfile <(printf 'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n')
```

**2. Cloudflare first**, once per zone. Cloudflare then presents the certificate to every proxied
hostname in the zone; a server that does not ask for it ignores it, so users notice nothing.
Every server in the zone (test, production) shares this certificate and does steps 3–4 on its own.

```bash
jq -n --rawfile c client.pem --rawfile k client.key '{certificate:$c, private_key:$k}' |
  curl -sS -X POST $API -H "Authorization: Bearer $CF_TOKEN" -H "Content-Type: application/json" --data @-
curl -sS $API -H "Authorization: Bearer $CF_TOKEN" | jq '.result[] | {id, status}'   # wait for "active"
curl -sS -X PUT $API/settings -H "Authorization: Bearer $CF_TOKEN" -H "Content-Type: application/json" --data '{"enabled":true}'
```

**3. Then Caddy**, on each server: `scp ca.pem <server>:/etc/caddy/aop-ca.pem`, then
`chmod 644 /etc/caddy/aop-ca.pem` (step 1's `umask 077` left it readable by root only, and Caddy runs
as `caddy`), and add this to the Cloudflare-proxied site only:

```caddy
	tls {
		client_auth {
			mode require_and_verify
			trust_pool file /etc/caddy/aop-ca.pem
		}
	}
```

`caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy`

The reload closes open WebSockets once; clients reconnect on their own, as after a deploy.
Other sites on the same Caddy keep working without a certificate, but Caddy now turns on
`strict_sni_host` for all of them: a request whose `Host` differs from its TLS server name (opened by
IP, no SNI) gets 421. Check those sites in step 4 too.

**4. Check**

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://$DOMAIN/api/health   # 200 through Cloudflare
direct                                                                  # 000, TLS error: hole closed
direct --cert client.pem --key client.key                               # 200: Caddy accepts the right certificate
curl -sS -m 5 -o /dev/null -w '%{http_code}\n' http://$ORIGIN_IP:8080/api/health   # 000: mqvi's own port is closed
```

The last line matters as much as the others: if mqvi listens on `0.0.0.0` and the port is open, Caddy
and this whole setup are skipped. Set `SERVER_HOST=127.0.0.1` (what `install.sh` does behind Caddy),
or close the port in the firewall. Use your `SERVER_PORT` if it is not 8080.

**5. Delete the keys** once the last server in the zone passes step 4. Anyone holding the CA key
could get past Caddy for ten years.
`openssl x509 -enddate -noout -in ca.pem` (put the date in your calendar), then `rm -rf ~/aop`.

**Undo:** remove the `tls` block and reload Caddy. **Renew:** same steps; list both CA files in
`trust_pool` until the new certificate is active, then `DELETE $API/<old id>` and drop the old CA.
