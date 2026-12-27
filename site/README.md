# Airhelm Website (`airhelm.app`)

Static website deployed to Cloudflare Workers Static Assets (`airhelm-site`), serving:

- `https://airhelm.app/` (`public/index.html`)
- `https://airhelm.app/privacy` & `/privacy.html` (`public/privacy.html`)
- `https://airhelm.app/terms` & `/terms.html` (`public/terms.html`)
- `https://www.airhelm.app/` (attached Custom Domain)

## Redeploy with Cloudflare CLI (`cf`)

```bash
npm install -g cf
cf auth login
cd site
cf deploy ./public
```
