param(
    [ValidateSet('init','start','stop','status','sql')][string]$Action = 'status',
    [string]$Command,
    [string]$File
)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$local = Join-Path $root '.local-postgres'
$bin = Join-Path $local 'runtime/pgsql/bin'
$data = Join-Path $local 'data'
$passfile = Join-Path $local 'pgpass.conf'
$port = 55432
function Assert-Exit { if ($LASTEXITCODE -ne 0) { throw "PostgreSQL falhou (codigo $LASTEXITCODE)." } }
if (!(Test-Path (Join-Path $bin 'pg_ctl.exe'))) { throw 'Binarios PostgreSQL ausentes em .local-postgres/runtime/pgsql.' }
if ($Action -eq 'init') {
    if (Test-Path $data) { throw 'Diretorio de dados existente; inicializacao recusada para preservar o banco.' }
    # Somente o usuario atual e SYSTEM podem acessar dados e credenciais locais.
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    & icacls.exe $local /inheritance:r /grant:r "*${sid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
    Assert-Exit
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($bytes); $rng.Dispose()
    $password = [Convert]::ToBase64String($bytes)
    $initpass = Join-Path $local 'init-password.tmp'
    try {
        [IO.File]::WriteAllText($initpass, $password + "`n")
        & "$bin/initdb.exe" -D $data -U sgtca_local --encoding=UTF8 --locale=C --auth=scram-sha-256 "--pwfile=$initpass"
        Assert-Exit
        [IO.File]::WriteAllText($passfile, "127.0.0.1:${port}:*:sgtca_local:${password}`n")
    } finally {
        if (Test-Path $initpass) { Remove-Item -LiteralPath $initpass }
        $password = $null
    }
    @"
listen_addresses = '127.0.0.1'
port = 55432
max_connections = 20
shared_buffers = '128MB'
work_mem = '4MB'
maintenance_work_mem = '64MB'
max_wal_size = '256MB'
min_wal_size = '80MB'
password_encryption = 'scram-sha-256'
log_statement = 'none'
log_min_error_statement = 'panic'
"@ | Add-Content -LiteralPath (Join-Path $data 'postgresql.conf')
    [IO.File]::WriteAllText((Join-Path $data 'pg_hba.conf'), "host all all 127.0.0.1/32 scram-sha-256`nhost all all 0.0.0.0/0 reject`nhost all all ::0/0 reject`n")
    Write-Output 'Cluster criado. Use start para iniciar; nenhum servico Windows foi registrado.'
    exit 0
}
if (!(Test-Path (Join-Path $data 'PG_VERSION'))) { throw 'Cluster ausente; execute init primeiro.' }
switch ($Action) {
    'start' {
        & "$bin/pg_ctl.exe" -D $data status *> $null
        if ($LASTEXITCODE -eq 0) { Write-Output 'PostgreSQL ja esta iniciado.'; exit 0 }
        & "$bin/pg_ctl.exe" -D $data -l (Join-Path $local 'server.log') -w -t 30 start
        Assert-Exit
    }
    'stop' {
        & "$bin/pg_ctl.exe" -D $data status *> $null
        if ($LASTEXITCODE -eq 3) { Write-Output 'PostgreSQL ja esta parado.'; exit 0 }
        Assert-Exit
        & "$bin/pg_ctl.exe" -D $data -m fast -w -t 30 stop
        Assert-Exit
    }
    'status' { & "$bin/pg_ctl.exe" -D $data status; exit $LASTEXITCODE }
    'sql' {
        if ($Command -and $File) { throw 'Use Command ou File, nao ambos.' }
        $previousPassfile = $env:PGPASSFILE
        $previousPassword = $env:PGPASSWORD
        $previousOptions = $env:PGOPTIONS
        $previousService = $env:PGSERVICE
        try {
            $env:PGPASSWORD = $null
            $env:PGOPTIONS = $null
            $env:PGSERVICE = $null
            $env:PGPASSFILE = $passfile
            $sqlArgs = @('-X','-w','-h','127.0.0.1','-p',"$port",'-U','sgtca_local','-d','postgres','-v','ON_ERROR_STOP=1')
            if ($Command) { $sqlArgs += @('-c',$Command) }
            if ($File) { $sqlArgs += @('-f',[IO.Path]::GetFullPath($File)) }
            & "$bin/psql.exe" @sqlArgs
            Assert-Exit
        } finally {
            $env:PGPASSFILE = $previousPassfile
            $env:PGPASSWORD = $previousPassword
            $env:PGOPTIONS = $previousOptions
            $env:PGSERVICE = $previousService
        }
    }
}
