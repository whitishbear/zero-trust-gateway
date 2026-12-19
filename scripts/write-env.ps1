# Builds this repo's .env from the Northwind Lab's Terraform output
# (zero_trust_env), plus random secrets for the session cookie, the decision
# database and Grafana's admin account.
#
#   .\scripts\write-env.ps1                              # lab in ..\iam-lab
#   .\scripts\write-env.ps1 -LabPath C:\Users\Admin\iam-lab
param(
  [string] $LabPath = (Join-Path $PSScriptRoot '..\..\iam-lab'),
  [switch] $Force
)
$ErrorActionPreference = 'Stop'

$envFile = Join-Path $PSScriptRoot '..\.env'
if ((Test-Path $envFile) -and -not $Force) {
  throw ".env already exists. Use -Force to overwrite it (this also makes new random secrets)."
}
if (-not (Test-Path (Join-Path $LabPath 'terraform\keycloak'))) { throw "No iam-lab at $LabPath. Pass -LabPath." }

# Terraform needs the lab's .env (Keycloak provider credentials, Brevo key).
. (Join-Path $LabPath 'scripts\load-env.ps1')
$out = terraform "-chdir=$(Join-Path $LabPath 'terraform\keycloak')" output -raw zero_trust_env
if ($LASTEXITCODE -ne 0 -or -not $out) { throw "No zero_trust_env output. Apply terraform/keycloak in the lab first." }

function New-Secret { -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 40 | ForEach-Object { [char]$_ }) }
$hrCsv = (Resolve-Path (Join-Path $LabPath 'hr\employees.csv')).Path -replace '\\', '/'

$lines = @(
  '# Written by scripts/write-env.ps1. Never commit this file.'
  'GATEWAY_PUBLIC_URL=http://localhost:3004'
  "SESSION_SECRET=$(New-Secret)"
  'FGA_API_URL=http://localhost:8081'
  "HR_CSV=$hrCsv"
  'DEMO_DEBUG=on'
  "DECISIONS_DB_PASSWORD=$(New-Secret)"
  "GRAFANA_ADMIN_PASSWORD=$(New-Secret)"
  ''
  '# --- from terraform output zero_trust_env ---'
) + ($out -split "`r?`n" | Where-Object { $_ })

Set-Content -Path $envFile -Value $lines -Encoding ascii
Write-Host "Wrote $((Resolve-Path $envFile).Path)"
