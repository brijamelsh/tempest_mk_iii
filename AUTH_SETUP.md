# Tempest Mk III — Shared Crew Login

The Tempest ship sheet uses **username and password**, with **no email addresses**.

## Crew accounts
| Username | Role |
| --- | --- |
| Splorb | Admin |
| Mossel | User |
| Joel | User |
| DM | Admin |
| Caeleluin | User |
| Melli | User |

Use the private password already shared by the group organizer. The passwords are **not** stored in this public repository; their one-way hashes are stored in Supabase.

## How to use
1. Open the GitHub Pages site for this repository.
2. Enter your crew **Username** and **Password**, then click **Sign in**.
3. One Admin (Splorb or DM) must initially click **Initialize group record from this sheet** to create the first shared ship state. If the organizer has an existing saved JSON file, import it before initializing.
4. Thereafter the shared ship status, modules, supplies, crew conditions, and voyage log save automatically and refresh about every six seconds.
5. Everyone may edit normal ship records. Only Admin accounts can initialize the shared ship or force an overwrite after a save conflict. Save conflicts require manual review.

## Technical notes
- Static host: GitHub Pages
- Backend: Supabase Edge Function `tempest-crew-auth`
- Table: `tempest_ship_state` (single revision-protected shared document)
- Credentials: Server-side bcrypt hashes in `tempest_accounts`
- Session: 14-day server-side, revocable token; no Supabase Auth email account required
- Browser configuration includes only public project URL and publishable key
- Export JSON backups before overwriting an out-of-date local save

No passwords or secret/service_role API keys belong in GitHub Pages source.
