# S3 Upload + Replication Web App

A small full-stack app: users register/log in, then upload a file. The
backend puts it in your **source bucket** and immediately copies it into
your **replica bucket**, so the whole flow is visible in one place.

```
s3-replication-webapp/
├── backend/          Express API (auth + S3 upload/copy)
│   ├── server.js
│   ├── package.json
│   ├── .env.example
│   ├── users.json    (created automatically)
│   └── uploads.json  (created automatically)
└── frontend/          Plain HTML/CSS/JS
    ├── index.html      Login
    ├── register.html   Register
    ├── dashboard.html  Upload + history
    ├── style.css
    └── auth.js
```

## 1. AWS setup (do this first)

1. Create two S3 buckets, e.g. `kunal-source-bucket` and `kunal-replica-bucket`.
   They can be in the same region or different regions — both work with this app.
2. Create an **IAM user** (not your root account) with programmatic access,
   and attach a policy limited to just these two buckets:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::kunal-source-bucket/*"
    },
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::kunal-replica-bucket/*"
    }
  ]
}
```

> `s3:GetObject` on the source bucket is what lets the backend's
> auto-sync loop (`HeadObject`) check whether a file is still there;
> `s3:DeleteObject` on both buckets is needed for the Delete button.

3. Copy the Access Key ID / Secret Access Key for that IAM user — you'll
   put these in `.env`, never in the frontend.

> Note on "real" S3 replication: if you've already set up native
> **Cross-Region/Same-Region Replication (CRR/SRR)** on the source bucket
> for your main project, AWS will replicate objects automatically in the
> background. This app does an **explicit `CopyObject` call** after upload
> so the replica shows up instantly in the UI for a demo — you can use one
> or both. If you only want to rely on native CRR, delete the
> `CopyObjectCommand` block in `server.js` and just show the source bucket
> upload.

## 2. Backend setup

```bash
cd backend
npm install
cp .env.example .env
# edit .env with your bucket names, region, and IAM keys
npm start
```

The API runs on `http://localhost:5000`.

Users and upload history are stored in `users.json` / `uploads.json`
(plain JSON files) so you don't need to set up a database for a class
project — passwords are hashed with bcrypt before being saved, never
stored in plain text.

## 3. Frontend setup

No build step — just open `frontend/index.html` in a browser, or serve
the folder with any static server, e.g.:

```bash
cd frontend
npx serve .
```

If your backend isn't on `localhost:5000`, update `API_BASE` at the top
of `auth.js`.

## 4. How the pieces fit together

- **Register** (`register.html`) → `POST /api/register` → password hashed
  with bcrypt → saved to `users.json`.
- **Login** (`index.html`) → `POST /api/login` → backend checks the
  hashed password → returns a JWT → stored in `localStorage`. If a
  valid token is already saved, `index.html` skips straight to the
  dashboard; `dashboard.html` redirects back to `index.html` if there's
  no valid token, so the two pages stay in sync.
- **Dashboard** (`dashboard.html`) sends the JWT on every request.
  You can pick individual files, images (`accept="image/*"`), or an
  entire folder (`webkitdirectory`) — folder uploads keep their
  internal folder structure as part of the S3 key. Each file is sent
  as its own `POST /api/upload` (multipart) → backend calls
  `PutObjectCommand` on the source bucket → then `CopyObjectCommand`
  into the replica bucket → record saved to `uploads.json` → shown in
  the history table.
- **Download**: each row's Download button hits `GET /api/download/:id`,
  which returns a short-lived (5 min) pre-signed S3 URL — the file
  itself never passes through the backend.
- **Delete**: each row's Delete button hits `DELETE /api/delete/:id`,
  which removes the object from both buckets and marks that log row as
  `deleted` (with a timestamp) instead of erasing it, so you keep a
  record of what used to be there.
- **Auto-updating log**: the backend also runs a background check
  (`syncDeletedFiles`, every 20s) that asks S3 directly whether each
  "active" file is still in the source bucket. If someone deletes a
  file straight from the AWS Console instead of through this app, this
  loop notices on its next pass and marks the row `deleted (from
  bucket)`. The dashboard polls `/api/uploads` every 10s, so the log
  updates on its own without a page refresh either way.

## 5. Things worth mentioning to your sir

- Passwords are never stored in plain text (bcrypt, salted hash).
- Auth uses JWT so the upload endpoint can't be hit without logging in.
- AWS keys stay on the backend only — the browser never sees them.
- The upload history table doubles as proof the replication worked: it
  shows both bucket names for every file.
