[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
  [switch]$PushSchema,
  [switch]$Seed
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path '.\package.json')) {
  throw 'Run this script from the Nagarik Vani repository root.'
}

$dotenvPath = Join-Path (Get-Location) '.env'
$dotenvLines = if (Test-Path $dotenvPath) { Get-Content $dotenvPath } else { @() }
$requiredVariables = @('SQL_HOST', 'SQL_DB_NAME', 'SQL_ADMIN_USER', 'SQL_ADMIN_PASSWORD')
$missingVariables = @()

foreach ($key in $requiredVariables) {
  $value = [Environment]::GetEnvironmentVariable($key)
  if (-not $value) {
    foreach ($line in $dotenvLines) {
      if ($line -match "^\s*$key\s*=\s*(.*)$") {
        $value = $Matches[1].Trim().Trim('"').Trim("'")
        break
      }
    }
  }
  if (-not $value) { $missingVariables += $key }
}

if ($missingVariables.Count -gt 0) {
  throw "Set these variables in .env before running SQL reset steps: $($missingVariables -join ', ')."
}

if (-not $PushSchema -and -not $Seed) {
  Write-Host 'No operation selected. Use -PushSchema and/or -Seed after confirming the target database is new or backed up.'
  exit 0
}

if ($PushSchema -and $PSCmdlet.ShouldProcess('configured SQL database', 'Apply Drizzle schema')) {
  npm run db:generate
  if ($LASTEXITCODE -ne 0) { throw 'Drizzle schema generation failed.' }
  npm run db:push
  if ($LASTEXITCODE -ne 0) { throw 'Drizzle schema push failed.' }
}

if ($Seed -and $PSCmdlet.ShouldProcess('configured SQL database', 'Seed civic demonstration records')) {
  npm run db:seed
  if ($LASTEXITCODE -ne 0) { throw 'Civic database seed failed.' }
}
