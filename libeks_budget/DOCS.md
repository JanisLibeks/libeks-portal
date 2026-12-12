# Libeks Budget

Private budget app. It runs next to the **Libeks Portal** app and is opened only through the portal
(`https://libeks.eu/budget/`): the portal checks the login and the user's permission for the app
`budget`, then forwards the request on Home Assistant's internal network. The app has no port and no
sidebar entry of its own.

It reads the bank account through [Enable Banking](https://enablebanking.com) (PSD2, read only) and
publishes a few `sensor.budget_*` entities to Home Assistant.

## 1. Install

1. **Settings → Apps → App store → ⋮ → Repositories**: the Libeks repository is already there if the
   Libeks Portal app is installed (otherwise add `https://github.com/JanisLibeks/libeks-portal`).
2. If the image on GitHub Container Registry is **private**: **Settings → Apps → App store → ⋮ →
   Registries → Add**: registry `ghcr.io`, user name = your GitHub user, password = a GitHub token
   (classic) with only `read:packages`. Not needed when the package is public.
3. Open **Libeks Budget** → **Install**. Do not start it yet.

## 2. Bank key (Enable Banking private key)

The app needs the private key (`.pem`) of your **production** Enable Banking application. Two places
work — pick one:

**A. Shared folder (recommended, works with the File editor)**

1. In the **File editor** app: its **Configuration** tab → turn **off** `enforce_basepath` → save and
   restart the File editor (otherwise it only sees `/config`).
2. File editor → folder icon → go to `/share` → create the folder `libeks-budget`.
3. In it create a new file `enablebanking-prod.pem`, open your `.pem` on the PC in a text editor,
   copy **all** of it (including the `-----BEGIN … PRIVATE KEY-----` / `-----END … -----` lines),
   paste, save.
4. Keep the option `eb_key_file` at its default `/share/libeks-budget/enablebanking-prod.pem`.

**B. The app's own config folder**

Copy the file (e.g. with the Samba share or the Studio Code Server app) into
`/addon_configs/<id>_libeks_budget/` on the Home Assistant host and set `eb_key_file` to just the
file name, e.g. `enablebanking-prod.pem` (a relative name is looked up in that folder).

The key is read only from that file, kept in memory and never logged. If the file is missing the app
still starts; the **Banka** page and the log show `Atslēgas fails nav atrasts: <path>` until you fix
it and restart the app.

## 3. Options

| Option | |
|---|---|
| `eb_app_id` | Enable Banking application id (production) — **required** |
| `eb_aspsp_name` / `eb_aspsp_country` | bank as Enable Banking lists it, default `Swedbank` / `LV` |
| `eb_redirect_url` | must be registered in the Enable Banking application, default `https://libeks.eu/budget/callback` |
| `eb_key_file` | private key, see step 2 |
| `portal_shared_key` | long random secret (at least 32 characters). **The same value** must be set in the Libeks Portal app's budget key option, otherwise every request is refused (401) |
| `publish_sensors` | ignored since 0.3.2: the app has no Home Assistant API access, so no `sensor.budget_*` (budget numbers stay out of HA) |
| `sync_times` | automatic bank syncs, Europe/Riga time, default `06:30,11:30,16:30,21:30` |
| `anthropic_api_key` | optional Claude API key for the weekly review text (see section 6); empty = the review is written from the app's own numbers |
| `ai_monthly_limit_eur` | estimated Claude spend per calendar month, default `2` (EUR); above it the review uses the template |
| `weekly_review_time` | when the weekly review is made, Europe/Riga: `<day> HH:MM` (`mon` … `sun`), default `sun 19:00`; `off` = only by hand |

A random secret can be made e.g. in a PowerShell window:
`-join ((48..57)+(65..90)+(97..122) | Get-Random -Count 40 | % {[char]$_})`.

Save, then **Start**. Check the **Log** tab: it should say `mode: production, portal key required`
and list the bank. Turn on **Start on boot** (on by default) and **Watchdog** if you like.

## 4. Connect the bank

Open `https://libeks.eu/budget/` → **Vairāk → Banka → Pieslēgt banku**, log in at the bank. The bank
sends you back to `https://libeks.eu/budget/callback`; the connection is saved at once and the
transactions are loaded in the background (progress on the Banka page). Access lasts up to 180 days;
the overview warns 7 days before it ends — then connect again.

## 5. Google Sheet with the money coach (optional)

Two-way sync of goals, wishes and plan proposals with the "rekini" Google Sheet (off while
`sheet_id` or `google_key_file` is empty). One-time setup:

1. Google Cloud console: enable the **Google Sheets API**, create a **service account**, add a **JSON key** and download it.
2. Share the sheet with the service account's e-mail as **Editor**.
3. Put the JSON file into this app's config folder (`addon_configs/<repo-hash>_libeks_budget/`) or `/share/libeks-budget/`.
4. Options: `sheet_id` = the part of the sheet address between `/d/` and `/edit`; `google_key_file` = the file
   name (or an absolute `/share/…` path). Restart the app.
5. **Vairāk → Google tabula → Sinhronizēt tabulu** shows what would change (nothing is changed yet). When the list looks
   right, switch on **Atļaut rakstīt tabulā**. Rows are never deleted; before the first write a copy of the sheet is
   saved to this app's config folder (`addon_configs/<repo-hash>_libeks_budget/sheet-snapshot-….json`, File editor).

On the first sync, a goal or wish that exists on both sides takes the sheet's values (except Saved €). After that,
whichever side changed wins; if both changed, Mērķi uses the newer Changed date (a tie keeps the app's values).

## 6. Weekly review

Every week at `weekly_review_time` (default Sunday 19:00) the app makes a short review: **Vairāk → Nedēļas pārskats**
(a card on the overview until you open it). It works without any key — the text is then made from the app's own numbers.
For a written text by Claude:

1. console.anthropic.com → **API keys → Create key**; under **Billing** set a monthly spend limit too.
2. Options: `anthropic_api_key` = the key, `ai_monthly_limit_eur` = what the app may spend per month (default 2 €). Restart.

Only the review's facts are sent to Anthropic: plan line totals, goal names and amounts, wish names and dates — never
transactions, shop texts, names of people or account numbers. A review costs about €0.04 (≈ €0.2 a month). Up to two plan
changes Claude suggests appear in **Ieteikumi** as pending; nothing changes until you accept them. There is no phone
notification (the app has no Home Assistant access).

## Sensors

Updated after every sync and change, and every hour: `sensor.budget_status` (state `blue` / `green` /
`yellow` / `red`, attributes `title`, `color`), `sensor.budget_left_today`, `sensor.budget_left_week`,
`sensor.budget_left_period`, `sensor.budget_daily_avg` (EUR), `sensor.budget_days_to_salary`,
`sensor.budget_bills_delta` (EUR), `sensor.budget_review_count`, `sensor.budget_flex_mode`.
They are not stored by Home Assistant across HA restarts until the app publishes again (at most an hour).

## Data and backups

The database is `/data/budget.db` inside the app (included in Home Assistant backups; the app stops
briefly during a backup). The first start creates the budget plan, the categorisation rules and a few
**placeholder** goals / wishes marked `(paraugs)` — edit or drop them.
