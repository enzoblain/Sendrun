# Deployments

Read when your task touches hosting, `vercel.json`, CI deploys, or merges to `main` during the hackathon. Free plans cap deployments per day (Vercel Hobby: 100); a hackathon burns through that, and then a crunch-time fix cannot deploy for up to 24 hours.

- **The web app is on GitHub Pages**, published by `.github/workflows/pages.yml` after a merge to `main` that touches `web/` or `sdk/`. Check it with `gh run list --workflow pages.yml`. The Vercel lines below only matter if hosting moves there.
- **Only `main` deploys.** Preview deployments of branches are off: on Vercel, `vercel.json` (in the project's Root Directory) sets `"git": { "deploymentEnabled": { "**": false, "main": true } }`. Check a branch locally (`npm run build`, `npm run dev`).
- **Push a branch when its pull request is ready for review,** not after every commit; review fixes go in one push.
- **Never deploy by hand** (`vercel deploy --prod`, a dashboard redeploy) when a merge to `main` will deploy anyway; a manual deploy is for an urgent production fix, with the user's go-ahead.
- **Check that each merge to `main` deployed:** `gh api repos/<owner>/<repo>/commits/<sha>/statuses`. "Rate limited" means no deploy until the limit frees up: tell the user at once.
- Merges that do not touch the app still deploy; group them when the day's count is high.
