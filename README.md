# SkuikDLC site

## Party API

`netlify/functions/party.js` provides the party API used by the Minecraft client.

Supported endpoints:

- `POST /api/v1/party/create`
- `POST /api/v1/party/join`
- `POST /api/v1/party/sync`
- `POST /api/v1/party/watch`
- `POST /api/v1/party/marker`
- `POST /api/v1/party/leave`
- `POST /api/v1/party/clear`

Data is stored in the Netlify Blobs store `skuik-party` with strong consistency.

### Deploy

1. Push this repository to Netlify.
2. The function will be available at `/.netlify/functions/party`.
3. The redirect in `netlify.toml` exposes it as `/api/v1/party/*`.
4. In the Minecraft client, set:

```text
-Dparty.apiUrl=https://your-site.netlify.app/api/v1/party
```

If `PARTY_ADMIN_KEY` is set in the Netlify environment, clients must also send the same key through `X-Admin-Key` or the JVM argument:

```text
-Dparty.adminKey=your-key
```

Do not hardcode secrets in the client or repository.
