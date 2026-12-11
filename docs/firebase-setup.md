# Firebase setup (integration boundary — not yet configured)

No Firebase project exists for this user yet. This document describes the
setup required to switch from the local JSON dev store to Firebase. Until
these steps are done, the app runs on the local dev store and says so
honestly in `/api/health` and the staff Admin tab.

## 1. Create the project

1. Create a Firebase project in the Firebase console.
2. Enable **Authentication** (Email/Password provider).
3. Create a **Firestore** database (production mode) and a **Cloud Storage**
   bucket.
4. Check the current Firebase plan and pricing requirements for Storage
   before enabling it.

## 2. Service account

1. In Project Settings → Service accounts, generate a new private key.
2. Set **one** of these (never commit the key file):
   - `FIREBASE_SERVICE_ACCOUNT_JSON` — the JSON contents, or
   - `GOOGLE_APPLICATION_CREDENTIALS` — path to the JSON file, or
   - `FIREBASE_PROJECT_ID` plus Application Default Credentials.
3. Set `FIREBASE_STORAGE_BUCKET` to the bucket name.

## 3. Apply the rules

- Paste `firestore.rules` into Firestore → Rules and publish.
- Paste `storage.rules` into Storage → Rules and publish.
- Test the rules with the Firebase emulator / Rules Playground before
  production use — they have been written and reviewed but **not** executed
  against a live project (none exists yet).

## 4. Admin SDK wiring (remaining work)

`server/store.js` exposes `firebaseConfigured()` / `mode()` as the
integration boundary. The remaining implementation step is to add a
Firebase adapter that initialises `firebase-admin` from the env above and
implements the same `all/get/insert/update/remove/find` interface against
Firestore, plus Storage uploads through the Admin SDK. The Express routes
already go through `store.*`, so no route changes are needed; only the store
backend swaps. Until that adapter lands, `firebaseConfigured()` reporting
"configured" must not be treated as "Firebase is in use".

## 5. Custom claims (staff roles)

Staff roles are stored in the `users` collection and verified server-side.
When Firebase Auth is adopted, mirror the role into a custom claim
(`role`) at invite/bootstrap time so Firestore rules (`request.auth.token.role`)
enforce it at the database layer as well.
