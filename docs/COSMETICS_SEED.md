# Cosmetics catalog seed

Adds 100 distinct stock products across 20 brands and five categories to an existing local PKR organization. No product has a special environment prefix in its display name. Prices and reference purchase costs are illustrative PKR figures, not verified market prices or supplier quotations. The 13-digit internal barcodes have valid EAN-13 checksums; they are not manufacturer-assigned GTINs. Replace them with verified packaging barcodes for actual trading.

## Run (PowerShell, repository root)

Use the actual organization **code** and active administrator email for the intended local database. The operator must hold organization-wide `catalog.manage`, `catalog.price.manage` and `catalog.cost.read`. The CLI trusts local database access, checks the actor's permissions and records catalog audit events; it does not create or log into an HTTP session.

```powershell
$env:COSMETICS_ORG_CODE = Read-Host 'Organization code'
$env:COSMETICS_OPERATOR_EMAIL = Read-Host 'Administrator email'
pnpm db:seed:cosmetics
```

The database must already have been migrated and the organization provisioned. This command refuses production mode and non-PKR or inactive organizations. It uses the existing catalog services and generated product validator. Re-running skips existing matching SKU/barcode pairs without overwriting their current prices, names or other fields. Mismatched SKU/barcode pairs stop the command. Creation is transactional per product, not all 100 together; if interrupted, fix the error and rerun. Do not run two seed commands simultaneously.

## Optional opening stock for POS testing

Catalog creation does not create inventory or journal entries. For a local POS exercise only, use `docs/cosmetics-opening-stock.csv` in the existing Data Import screen, select Opening stock, choose the correct warehouse and open business date, validate, then create a draft. Review the quantity and costs and post through the normal authorized Inventory adjustment flow. Do not import/post the CSV twice: opening-stock import does not deduplicate posted quantities. Do not post against live financial records. Actual stock must instead use verified quantities, costs and batch/expiry details. The seed leaves lot and expiry tracking disabled because actual lot/expiry records were not provided; enable appropriate tracking before receiving real stock. No tax rate, images or supplier records are fabricated.
