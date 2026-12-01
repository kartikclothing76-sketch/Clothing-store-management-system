# Go live: GitHub → Render (API + database) → Vercel (website)

## 1. GitHub
1. On github.com create a new **private** repository named `clothing-store`, with no README.
2. Unzip the project, open a terminal inside the `clothing-store` folder and run
   (replace YOUR-USERNAME):

       git init
       git add .
       git commit -m "Clothing store management system"
       git branch -M main
       git remote add origin https://github.com/YOUR-USERNAME/clothing-store.git
       git push -u origin main

   Never commit `server/.env` (it is already ignored).

## 2. Render (API + database)
1. Sign in at render.com with GitHub.
2. New → **Blueprint** → choose the `clothing-store` repository. Render reads `render.yaml`.
3. When asked for `ADMIN_PASSWORD`, enter a strong password (8+ characters). Apply.
4. Wait until the service is Live, then copy its URL from the service page.
5. Open `<that URL>/api/health`. You should see `{"ok":true,"up_minutes":0}`.

## 3. Point the website at the API
In `client/vercel.json`, replace `https://clothing-store-api.onrender.com` with your URL from step 2
(Render may add letters to the name). Keep `/api/:path*` at the end. Then:

    git add client/vercel.json
    git commit -m "Set API address"
    git push

## 4. Vercel (website)
1. Sign in at vercel.com with GitHub.
2. Add New → Project → import `clothing-store`.
3. Set **Root Directory** to `client`. Framework preset: Vite. Deploy.
4. Open the Vercel address and sign in as `admin` with your `ADMIN_PASSWORD`.

No environment variables are needed on Vercel. Camera scanning works there because the address is https.

## Email alerts (optional)
Render's free plan blocks normal mail (SMTP) ports, so use Brevo, which sends over HTTPS:
1. Create an account at brevo.com, verify your sender email address, and create an API key.
2. In Render → your service → Environment, add `MAIL_FROM` (the verified address) and `BREVO_API_KEY`. Save; it redeploys.
3. Each storage manager adds their email (Users page, or Settings). In Settings, an admin or owner can send a test email.

On a free Render service the app sleeps when unused; waiting emails go out after it wakes.

## Updating a live system to this version
1. **Back up the database first.**
2. Copy the new files over your project folder (keep `.git`, `server/.env` and your address in `client/vercel.json`).
3. `git add -A`, `git commit -m "Returns, barcodes, email, PF/ESI"`, `git push`.
The database updates itself when the server starts. Existing bills, stock and salaries are kept.

## Later changes
`git push` to `main`; Render and Vercel redeploy automatically.

## Problems
- First request is very slow: the free API was asleep. Wait and retry.
- Sign in says "Request failed": check the address in `client/vercel.json` and that `/api/health` works.
- Do **not** run `npm run demo` on the live database; its passwords are public.

## Free plans are for trying it out, not for a real shop
- Render free database: expires 30 days after creation, deleted after a further 14 days unless upgraded; 1 GB; no backups.
- Render free API: sleeps after 15 minutes without traffic and takes about a minute to wake.
- Vercel Hobby: meant for non-commercial, personal use. A business needs the Pro plan.

Before entering real bills or salaries, upgrade the Render database and service and the Vercel plan.
(Checked November 2026: render.com/docs/free)

## Monthly and yearly data email
Uses the same email settings (`MAIL_FROM`, `BREVO_API_KEY`). Each owner with an email saved under Settings gets an
Excel file for the month (and year) that just ended. If no owner has an email, the admin gets it.
The server must be awake to send it, so keep the 10-minute ping on `/api/health` running.

## Sleeping server and database
- **Server (Render free):** stops after 15 minutes without visitors. It now visits itself every 10 minutes; keep the
  cron-job.org ping too. To check, open `/api/health` after a quiet half hour: `up_minutes` above 15 means it never slept.
- **Database (Neon free):** rests after 5 quiet minutes and wakes by itself. Leave it so: the free plan has 100 compute
  hours a month. Do not ping anything that reads the database.

