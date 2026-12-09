# Cloudflare: accept only your own Cloudflare traffic

Anyone who finds the server's IP can skip Cloudflare and forge `CF-IPCountry` (LiveKit region) and
`CF-Connecting-IP`. Authenticated Origin Pulls with your own certificate closes that: Caddy refuses
any connection without it. Needs Caddy 2.8+, `jq`, SSL mode **Full (strict)**, and an API token with
Zone → SSL and Certificates → Edit. LiveKit and TURN are not affected.

```bash
DOMAIN=mqvi.example ORIGIN_IP=203.0.113.10 ZONE_ID=... CF_TOKEN=...
API=https://api.cloudflare.com/client/v4/zones/$ZONE_ID/origin_tls_client_auth
direct() { curl -sS -o /dev/null -w '%{http_code}\n' --resolve $DOMAIN:443:$ORIGIN_IP "$@" https://$DOMAIN/api/health; }
direct    # 200 today: this is the hole
```

**1. Certificate (10 years)**, in a root-only directory:

```bash
mkdir -p /root/aop && cd /root/aop && umask 077
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout ca.key -out ca.pem -subj "/CN=origin-pull CA" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign"
openssl req -newkey rsa:2048 -nodes -keyout client.key -out client.csr -subj "/CN=cloudflare-origin-pull"
openssl x509 -req -in client.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 3650 -out client.pem \
  -extfile <(printf 'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n')
```

**2. Cloudflare first** (the server does not ask for the certificate yet, so users notice nothing):

```bash
jq -n --rawfile c client.pem --rawfile k client.key '{certificate:$c, private_key:$k}' |
  curl -sS -X POST $API -H "Authorization: Bearer $CF_TOKEN" -H "Content-Type: application/json" --data @-
curl -sS $API -H "Authorization: Bearer $CF_TOKEN" | jq '.result[] | {id, status}'   # wait for "active"
curl -sS -X PUT $API/settings -H "Authorization: Bearer $CF_TOKEN" -H "Content-Type: application/json" --data '{"enabled":true}'
```

**3. Then Caddy.** `cp ca.pem /etc/caddy/aop-ca.pem`, and add this to the Cloudflare-proxied site only:

```caddy
	tls {
		client_auth {
			mode require_and_verify
			trust_pool file /etc/caddy/aop-ca.pem
		}
	}
```

`caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy`

**4. Check**

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://$DOMAIN/api/health   # 200 through Cloudflare
direct                                                                  # 000, TLS error: hole closed
direct --cert client.pem --key client.key                               # 200: Caddy accepts the right certificate
```

**5. Delete the keys.** Anyone holding the CA key could get past Caddy for ten years.
`openssl x509 -enddate -noout -in ca.pem` (put the date in your calendar), then `rm -rf /root/aop`.

**Undo:** remove the `tls` block and reload Caddy. **Renew:** same steps; list both CA files in
`trust_pool` until the new certificate is active, then `DELETE $API/<old id>` and drop the old CA.
