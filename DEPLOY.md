# Deploying to Reclaim Cloud

Reclaim Cloud runs on Virtuozzo/Jelastic. Its **Apache Python** server expects
exactly what this repo has: `wsgi.py` (exposing `application`) and `requirements.txt`
in the project root. Dependencies install automatically on every deploy.

## 1. Put the code on GitHub
Push this folder to a GitHub repository (branch `main`). A **public** repo is simplest:
nothing in it is secret. For a private repo, see the note in step 3.

## 2. Create the environment
1. In the Reclaim Cloud dashboard, click **New Environment**.
2. Open the **Python** tab.
3. Application server: **Apache Python**. Version: **3.14.10** (the code was tested on
   3.14; 3.15.2 should also work, but 3.14 is the safe choice).
4. Nodes: **1**. Cloudlets: a reserved value of 1 and a scaling limit of about 4 is plenty.
   The server only sends static files.
5. Leave **SSL** (built-in SSL) **on**; it's on by default. That gives you free HTTPS on
   the default address. Do **not** add a Public IP: built-in SSL doesn't work with one,
   and you don't need one.
6. Give the environment a name (this becomes `https://<name>.<region>.reclaim.cloud`) and
   click **Create**.

## 3. Deploy from GitHub with automatic updates
1. When the environment is ready, click **Add project** next to the Apache Python node
   (or use the Deployment Manager at the bottom and choose Git).
2. On the **Git** tab:
   - **URL**: `https://github.com/<you>/<repo>.git`
   - **Branch**: `main`
   - **Context**: `ROOT`  (so the app is at the site's root address)
   - Authentication: none for a public repo.
3. Tick **Check and auto-deploy updates**, and set **Check every (min)** to `5`.
   (The platform checks GitHub every 5 minutes and deploys only when there are new commits.)
4. Leave **Auto resolve conflict** on (the GitHub version always wins) and
   **Checkout now** on (deploys right away).
5. Click **Add**.

**Private repo instead?** Choose authentication by login/password and use your GitHub
username plus a **fine-grained personal access token** as the password. Create it on GitHub at
Settings → Developer settings → Fine-grained tokens. Give it access to only this repository,
with **Contents: Read-only** and nothing else. Set an expiry date and remember to renew it.

## 4. Check it works
Open `https://<name>.<region>.reclaim.cloud`. You should see the map. Then, from any
terminal:

```
curl -sI https://<name>.<region>.reclaim.cloud/
```

You should see `200`, plus a `content-security-policy` header and the other security headers.
These should all return **404**:

```
curl -s -o /dev/null -w "%{http_code}\n" https://<name>.<region>.reclaim.cloud/app.py
curl -s -o /dev/null -w "%{http_code}\n" https://<name>.<region>.reclaim.cloud/.git/config
curl -s -o /dev/null -w "%{http_code}\n" https://<name>.<region>.reclaim.cloud/console
```

If the site shows an error, check these logs (in the node's log viewer or over Web SSH):
- `/home/jelastic/log/deploy.log`: pip install problems
- `vcs_update`: Git pull and auto-deploy results
- Apache's `error_log`: Python errors at startup

## 5. Making changes later
Commit and push to `main`. Within about 5 minutes the site updates by itself.
Run `python -m pytest` before pushing.

## Later: paid Open-Meteo plan (if the app becomes commercial)
Open-Meteo's free API is for non-commercial use only (pricing: https://open-meteo.com/en/pricing,
terms: https://open-meteo.com/en/terms). A paid plan comes with an API key, which must
**not** be put in the browser code, since anyone could copy it. The plan:

1. Add a route to `app.py`, such as `/api/weather/<kind>`, that:
   - accepts only GET, and only the query parameters the page uses (`latitude`,
     `longitude`, `hourly`, `models`, `timezone`, `timeformat`, `past_hours`,
     `forecast_hours`), each checked against an allow-list or a number range;
   - forwards them to Open-Meteo's paid ("customer") API address with the key added;
   - reads the key from an environment variable (in Reclaim Cloud: the node's
     **Variables** settings), never from a file in the repo;
   - has a timeout, caps the response size, and adds simple rate limiting.
2. In `static/weather.js`, point `WEATHER_CONFIG.forecastUrl` and `airQualityUrl` at
   those routes.
3. In `app.py`'s Content-Security-Policy, change `connect-src` to `'self'` plus Nominatim
   (the Open-Meteo hosts are no longer contacted by browsers), and update the test.

At that point the server will see each pin's location in passing. It should still store
nothing, and the privacy note on the page should say so.

## Later: custom domain through Cloudflare
1. In Reclaim Cloud: open the environment's **Settings → Custom Domains** and bind your
   domain (e.g. `sun.example.com`).
2. In Cloudflare DNS: add a **CNAME** from that name to `<name>.<region>.reclaim.cloud`.
3. HTTPS for the custom name: either keep Cloudflare's proxy on (orange cloud) with SSL
   mode **Full**, or install the **Let's Encrypt** add-on in Reclaim Cloud for that domain.
   We'll work out the details when you get there.
