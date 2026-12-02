$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force backups | Out-Null
$name = 'enterprise-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.dump'
docker compose exec -T db pg_dump -U erp -d enterprisex -Fc -f /tmp/enterprise-backup.dump
if ($LASTEXITCODE -ne 0) { throw 'Backup failed' }
docker compose cp db:/tmp/enterprise-backup.dump "backups/$name"
if ($LASTEXITCODE -ne 0) { throw 'Copy failed' }
docker compose exec -T db pg_restore -l /tmp/enterprise-backup.dump
if ($LASTEXITCODE -ne 0) { throw 'Archive validation failed' }
Write-Host "Backup saved: backups/$name (archive listing verified; restore drill still required)"
