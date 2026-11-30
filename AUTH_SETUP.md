# Tempest Mk III — crew login activation
This branch is a draft: do not merge until the six Supabase Auth accounts are activated and tested.

## Current setup
- Supabase project: Tempest MK III (ajnmojgzxghiqriphkpr)
- Username sign-in uses internal addresses `<lowercase-username>@tempest.invalid`; players type only their username.
- Public website contains no passwords or secret keys.
- The `public.tempest_allowed_emails` allowlist already holds each username and its Admin/User role.
- The main shared ship record is not yet initialized.

## Create accounts safely
In Supabase Dashboard → Authentication → Users → Add user, add these six **confirmed email/password** accounts:

| Role | Username | Internal sign-in address |
|---|---|---|
| Admin | Splorb | splorb@tempest.invalid |
| User | Mossel | mossel@tempest.invalid |
| User | Joel | joel@tempest.invalid |
| Admin | DM | dm@tempest.invalid |
| User | Caeleluin | caeleluin@tempest.invalid |
| User | Melli | melli@tempest.invalid |

Choose a **different random password of at least 12 characters for each account**. Do not use the short suggested passwords, reuse a password, or commit credentials to this repository. Select the email-confirmed/auto-confirm option if available. These internal addresses have no mailbox, so email recovery does not work. A signed-in player can change their own password using the button in the website; dashboard operators must handle lost-password resets.

## Activate
1. After provisioning the six accounts, test the username/password sign-in on a development preview.
2. With an Admin account, initialize the shared ship record from the correct current browser save (or a JSON import).
3. Confirm a second account can read and update the shared ship, and that revisions prevent lost updates.
4. Merge this branch into `development` when the test passes.

**Permissions:** The database restricts ship data to confirmed, allowlisted Auth users. All crew members can update routine ship state. Admin is required for initialization; the conflict-overwrite UI is hidden for regular users. The shared JSON format does not yet enforce column-by-column admin privileges. The public HTML itself remains visible to anyone on GitHub Pages, including any embedded campaign spoilers.
