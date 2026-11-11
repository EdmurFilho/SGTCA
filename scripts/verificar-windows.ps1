<#
Verificacao local do SGTCA no Windows (somente dados sinteticos, nada remoto).

Uso, no PowerShell, a partir da raiz do projeto:
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verificar-windows.ps1
Opcoes:
  -ConstruirImagens    reconstroi as imagens OFICIAIS (scanner PDF e conversor DOCX) sem cache; precisa de internet
                       (baixa a base ClamAV e as assinaturas atuais). Sem esta opcao usa as imagens :local ja existentes.
  -Completo            inclui database\tests\run-local.cjs (~7 min) e os ensaios do scanner PDF real.
  -SemDocker           nao usa Docker (pula imagens, DOCX real e scanner).
  -PastaAmostrasDocx   pasta com DOCX SINTETICOS feitos no Word/Google Docs/LibreOffice (padrao: .local-samples\docx, se existir).
                       Prefixo "aceitar-" = deve converter; "recusar-" = deve ser recusado; outro nome = so relatado.

O script NAO inicia o Docker Desktop, NAO altera politicas do Windows e NAO imprime credenciais. Se o PostgreSQL local
nao estava ligado, ele o liga para os testes e o desliga no fim. Resultados em .local-test-output\windows-AAAAMMDD-HHMM\
(resumo.txt e resumo.json). Passos que falham nao interrompem os demais.
#>
param(
    [switch]$ConstruirImagens,
    [switch]$Completo,
    [switch]$SemDocker,
    [string]$PastaAmostrasDocx = ''
)
$script:diag = Join-Path (Split-Path -Parent $PSScriptRoot) '.local-test-output\diagnostico-script.txt'
function Diag([string]$m) { try { New-Item -ItemType Directory -Force -Path (Split-Path -Parent $script:diag) | Out-Null; Add-Content -LiteralPath $script:diag -Value ((Get-Date).ToString('s') + ' ' + $m) } catch {} }
trap { Diag ('ERRO: ' + ($_ | Out-String) + ' linha=' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.InvocationInfo.Line); continue }
Diag ('inicio PS ' + $PSVersionTable.PSVersion + ' dir=' + $PSScriptRoot)
$ErrorActionPreference = 'Continue'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Set-Location $root
$stamp = Get-Date -Format 'yyyyMMdd-HHmm'
$out = Join-Path $root ".local-test-output\windows-$stamp"
New-Item -ItemType Directory -Force -Path $out | Out-Null
$docker = 'C:/Users/marci/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe'
$dockerHost = 'npipe:////./pipe/docker_engine'
$baseImage = 'clamav/clamav:1.4.6-debian13-slim@sha256:03a2f641117f0a8c908bac65a63c5e1e4695badc52a340c9d30397d7cebb9154'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
$steps = New-Object System.Collections.ArrayList

function Quote-Arg([string]$a) { if ($a -match '[\s"]') { '"' + ($a -replace '"', '\"') + '"' } else { $a } }

function Invoke-Step {
    param([string]$Name, [string]$File, [string[]]$ArgList = @(), [hashtable]$EnvVars = @{}, [int]$TimeoutMin = 30, [string]$Note = '')
    $safe = ($Name -replace '[^A-Za-z0-9._-]', '_')
    $log = Join-Path $out "$safe.log"
    $started = Get-Date
    $code = -1; $status = 'FALHOU'
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $File
        $psi.Arguments = ($ArgList | ForEach-Object { Quote-Arg $_ }) -join ' '
        $psi.WorkingDirectory = $root
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.CreateNoWindow = $true
        $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
        $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
        foreach ($k in $EnvVars.Keys) { $psi.EnvironmentVariables[$k] = [string]$EnvVars[$k] }
        $p = [Diagnostics.Process]::Start($psi)
        $so = $p.StandardOutput.ReadToEndAsync()
        $se = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit($TimeoutMin * 60000)) { try { $p.Kill() } catch {}; $status = 'TEMPO_ESGOTADO' }
        else { $p.WaitForExit(); $code = $p.ExitCode; if ($code -eq 0) { $status = 'OK' } }
        $text = $so.Result + "`n--- stderr ---`n" + $se.Result
        [IO.File]::WriteAllText($log, $text, (New-Object Text.UTF8Encoding($false)))
    } catch {
        $status = 'ERRO_AO_EXECUTAR'
        [IO.File]::WriteAllText($log, "Nao foi possivel executar: $($_.Exception.Message)", (New-Object Text.UTF8Encoding($false)))
    }
    $secs = [int]((Get-Date) - $started).TotalSeconds
    $detail = ''
    if (Test-Path $log) {
        $t = Get-Content -LiteralPath $log -Raw -Encoding UTF8
        if ($t -match '(?m)^[^\w]*tests (\d+)') { $n = $Matches[1]; $pass = if ($t -match '(?m)^[^\w]*pass (\d+)') { $Matches[1] } else { '?' }; $fail = if ($t -match '(?m)^[^\w]*fail (\d+)') { $Matches[1] } else { '?' }; $skip = if ($t -match '(?m)^[^\w]*skipped (\d+)') { $Matches[1] } else { '?' }; $detail = "testes=$n aprovados=$pass falhas=$fail ignorados=$skip" }
        elseif ($t -match '"ok"\s*:\s*(true|false)[^}]*"checks"\s*:\s*(\d+)') { $detail = "ok=$($Matches[1]) verificacoes=$($Matches[2])" }
        elseif ($t -match '"checks"\s*:\s*(\d+)[^}]*"ok"\s*:\s*(true|false)') { $detail = "ok=$($Matches[2]) verificacoes=$($Matches[1])" }
    }
    if ($Note) { $detail = ($detail + ' ' + $Note).Trim() }
    [void]$steps.Add([ordered]@{ passo = $Name; resultado = $status; codigo = $code; segundos = $secs; detalhe = $detail; log = "$safe.log" })
    Write-Host ("[{0}] {1} ({2}s) {3}" -f $status, $Name, $secs, $detail)
    return $status -eq 'OK'
}

function Test-Docker {
    if ($SemDocker) { return $false }
    if (-not (Test-Path $docker)) { return $false }
    & $docker --host $dockerHost info *> $null
    return ($LASTEXITCODE -eq 0)
}
function Get-ImageId([string]$tag) {
    $id = & $docker --host $dockerHost image inspect $tag --format '{{.Id}}' 2>$null
    if ($LASTEXITCODE -eq 0 -and $id -match '^sha256:[a-f0-9]{64}$') { return $id } else { return $null }
}

# ---------- ambiente ----------
$env_info = [ordered]@{
    data = (Get-Date).ToString('s'); computador = $env:COMPUTERNAME; windows = [Environment]::OSVersion.VersionString
    node = $(if ($node) { (& $node -v) } else { 'AUSENTE' })
    pnpm = $(try { (cmd.exe /c "pnpm -v 2>nul") } catch { 'AUSENTE' })
    docker_cli = (Test-Path $docker)
}
$dockerOk = Test-Docker
$env_info.docker_daemon = $dockerOk
$env_info.git_commit = $(try { (git rev-parse --short HEAD 2>$null) } catch { '' })
if (-not $node) { Write-Host 'Node.js nao encontrado no PATH.'; exit 2 }

Diag 'ambiente ok'
# ---------- PostgreSQL local ----------
$pgScript = Join-Path $root 'database\local-postgres.ps1'
$pgWasRunning = $false
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $pgScript status *> $null
if ($LASTEXITCODE -eq 0) { $pgWasRunning = $true }
$pgOk = $true
# O PostgreSQL herdaria os canais de saida de um Invoke-Step (e o passo nunca terminaria): inicia sem capturar saida.
if (-not $pgWasRunning) {
    # Processo separado e sem herdar os canais: com a saida do script redirecionada para arquivo (execucao em segundo
    # plano), o PostgreSQL herdava o canal e o '*> $null' nunca terminava (05/11/2026).
    $pgStart = Start-Process powershell.exe -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',$pgScript,'start') -WindowStyle Hidden -PassThru
    if (-not $pgStart.WaitForExit(120000)) { try { $pgStart.Kill() } catch {} }
    $pgOk = ($pgStart.ExitCode -eq 0)
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $pgScript status *> $null
    $pgOk = ($LASTEXITCODE -eq 0)
    [void]$steps.Add([ordered]@{ passo = '00-postgres-iniciar'; resultado = $(if ($pgOk) { 'OK' } else { 'FALHOU' }); codigo = $LASTEXITCODE; segundos = 0; detalhe = ''; log = '' })
    Write-Host ("[{0}] 00-postgres-iniciar" -f $(if ($pgOk) { 'OK' } else { 'FALHOU' }))
}

Diag 'postgres ok'
# ---------- imagens ----------
$conv = $null; $insp = $null; $official = $false
if ($dockerOk -and $ConstruirImagens) {
    $ok1 = Invoke-Step -Name '10-build-scanner-pdf' -File $docker -ArgList @('--host', $dockerHost, 'build', '--no-cache', '--build-arg', "BASE_IMAGE=$baseImage", '--tag', 'sgtca-inspector:local', 'infrastructure/document-inspection') -TimeoutMin 40
    $ok2 = Invoke-Step -Name '11-build-conversor-docx' -File $docker -ArgList @('--host', $dockerHost, 'build', '--no-cache', '--build-arg', "BASE_IMAGE=$baseImage", '--tag', 'sgtca-converter:local', 'infrastructure/document-conversion') -TimeoutMin 60
    $official = ($ok1 -and $ok2)
}
if ($dockerOk) {
    $conv = Get-ImageId 'sgtca-converter:local'; $insp = Get-ImageId 'sgtca-inspector:local'
    if (-not $ConstruirImagens -and $conv -and $insp) { $official = $true }  # imagens :local pre-existentes (oficiais, mas possivelmente com base vencida; o preflight decide)
}
$env_info.imagem_conversor = $conv; $env_info.imagem_scanner = $insp; $env_info.imagens_oficiais = $official

Diag 'imagens ok'
# ---------- testes Node ----------
# Equivalente a `pnpm check` (package.json), sem depender de pnpm no PATH.
[void](Invoke-Step -Name '19-node-check-server' -File $node -ArgList @('--check', 'server.js') -TimeoutMin 2)
[void](Invoke-Step -Name '20-testes-node' -File $node -ArgList @('--test', 'tests/*.test.js') -TimeoutMin 20)
[void](Invoke-Step -Name '21-python-conversor' -File 'python' -ArgList @('-m', 'unittest', 'discover', '-s', 'infrastructure/document-conversion', '-p', 'test_converter.py') -TimeoutMin 5 -Note '(precisa de Python e defusedxml; falha aqui nao invalida o restante)')

# ---------- SQL em PostgreSQL 17 ----------
if ($pgOk) {
    $prepEnv = @{}
    # A etapa HTTP com o scanner Docker real exige imagem com assinaturas de menos de 24 h: so roda quando as imagens acabaram de ser reconstruidas.
    if ($dockerOk -and $insp -and $ConstruirImagens -and $official) { $prepEnv['SGTCATEST_PREPARATION_HTTP'] = '1' }
    $prepOk = Invoke-Step -Name '30-sql-preparacao-045-046' -File $node -ArgList @('database/tests/document-preparations-local.cjs') -EnvVars $prepEnv -TimeoutMin 25
    if ($prepOk) {
        $ev = Join-Path $root '.local-postgres\document-preparations-evidence.json'
        if (Test-Path $ev) { Copy-Item -LiteralPath $ev -Destination (Join-Path $root '.local-test-output\document-preparations-sql.json') -Force }
        [void](Invoke-Step -Name '31-sql-entrega-oficial-047' -File $node -ArgList @('database/tests/official-delivery-v2-local.cjs') -TimeoutMin 10)
    }
    [void](Invoke-Step -Name '32-sql-inicio-producao-048' -File $node -ArgList @('database/tests/production-start-local.cjs') -TimeoutMin 15)
    [void](Invoke-Step -Name '33-sql-service-role-049-050' -File $node -ArgList @('database/tests/service-role-reduction-local.cjs') -TimeoutMin 15)
    [void](Invoke-Step -Name '34-sql-docx-051' -File $node -ArgList @('database/tests/docx-conversion-local.cjs') -TimeoutMin 20)
    [void](Invoke-Step -Name '35-sql-docx-visoes-052' -File $node -ArgList @('database/tests/docx-views-local.cjs') -TimeoutMin 10)
    [void](Invoke-Step -Name '36-http-docx' -File $node -ArgList @('database/tests/docx-http-local.cjs') -TimeoutMin 10)
    [void](Invoke-Step -Name '36a-sql-avaliacao-053-061-065' -File $node -ArgList @('database/tests/board-evaluation-local.cjs') -TimeoutMin 15)
    [void](Invoke-Step -Name '36b-sql-acervo-054-056' -File $node -ArgList @('database/tests/archive-files-local.cjs') -TimeoutMin 15)
    [void](Invoke-Step -Name '36c-sql-troca-orientador-057' -File $node -ArgList @('database/tests/advisor-change-local.cjs') -TimeoutMin 15)
    [void](Invoke-Step -Name '36d-sql-cancelamento-058' -File $node -ArgList @('database/tests/enrollment-cancellation-local.cjs') -TimeoutMin 15)
    if ($dockerOk -and $conv -and $insp) {
        $wenv = @{}; if ($official) { $wenv['SGTCA_IMAGES_OFFICIAL'] = '1' }
        [void](Invoke-Step -Name '37-worker-docx-docker-real' -File $node -ArgList @('database/tests/docx-worker-local.cjs', $conv, $insp) -EnvVars $wenv -TimeoutMin 25)
    }
    if ($Completo) { [void](Invoke-Step -Name '38-sql-run-local-completo' -File $node -ArgList @('database/tests/run-local.cjs') -TimeoutMin 30) }
}

# ---------- conversao DOCX real no Docker ----------
if ($dockerOk -and $conv -and $insp) {
    $penv = @{}; if ($official) { $penv['SGTCA_IMAGES_OFFICIAL'] = '1' }
    $fixtures = Join-Path $root 'tests\fixtures\docx-realistas'
    if (Test-Path $fixtures) {
        [void](Invoke-Step -Name '40-docx-real-fixtures' -File $node -ArgList @('scripts/test-docx-converter-local.cjs', $docker, $conv, $insp, (Join-Path $out 'docx-fixtures-relatorio.json'), $fixtures) -EnvVars $penv -TimeoutMin 25)
    }
    if (-not $PastaAmostrasDocx) { $PastaAmostrasDocx = Join-Path $root '.local-samples\docx' }
    if (Test-Path $PastaAmostrasDocx) {
        [void](Invoke-Step -Name '41-docx-real-amostras-do-usuario' -File $node -ArgList @('scripts/test-docx-converter-local.cjs', $docker, $conv, $insp, (Join-Path $out 'docx-amostras-relatorio.json'), $PastaAmostrasDocx) -EnvVars $penv -TimeoutMin 40)
    }
    if ($Completo) {
        [void](Invoke-Step -Name '50-scanner-pdf-real' -File $node -ArgList @('scripts/test-document-container-local.cjs') -TimeoutMin 10)
        [void](Invoke-Step -Name '51-scanner-pdf-recuperacao' -File $node -ArgList @('scripts/test-document-scanner-recovery-local.cjs') -EnvVars @{ SGTCA_EXPECTED_INSPECTOR_IMAGE = $insp } -TimeoutMin 20)
    }
}

# ---------- encerramento ----------
if (-not $pgWasRunning -and $pgOk) { & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $pgScript stop *> $null; Write-Host '[99-postgres-desligar]' }
$falhas = @($steps | Where-Object { $_.resultado -ne 'OK' })
$resumo = [ordered]@{ ambiente = $env_info; passos = $steps; falhas = $falhas.Count }
[IO.File]::WriteAllText((Join-Path $out 'resumo.json'), ($resumo | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false)))
$lines = @("Verificacao Windows $stamp", "docker_daemon=$dockerOk imagens_oficiais=$official node=$($env_info.node) pnpm=$($env_info.pnpm)", '')
foreach ($s in $steps) { $lines += ("{0,-18} {1,-34} {2,5}s  {3}" -f $s.resultado, $s.passo, $s.segundos, $s.detalhe) }
$lines += ''; $lines += "Falhas: $($falhas.Count). Logs em $out"
[IO.File]::WriteAllText((Join-Path $out 'resumo.txt'), ($lines -join "`r`n"), (New-Object Text.UTF8Encoding($false)))
Write-Host ''; Write-Host ($lines -join "`n")
if ($falhas.Count -gt 0) { exit 1 } else { exit 0 }
