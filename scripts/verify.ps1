$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force evidence | Out-Null
docker compose ps | Tee-Object evidence/docker-status.txt
docker compose exec -T api npm run test:capstone | Tee-Object evidence/backend-tests.txt
if ($LASTEXITCODE -ne 0) { throw 'Backend tests failed' }
docker compose exec -T ai pytest -v | Tee-Object evidence/python-tests.txt
if ($LASTEXITCODE -ne 0) { throw 'Python tests failed' }
Invoke-RestMethod http://localhost:9101/health | ConvertTo-Json | Set-Content evidence/api-health.json
