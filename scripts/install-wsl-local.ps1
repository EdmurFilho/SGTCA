#Requires -RunAsAdministrator
# Preparação autorizada pelo usuário; não reinicia o computador nem instala distro.
$ErrorActionPreference = 'Stop'
$setupLog = 'C:\Projects\SGTCA\.local-test-output\wsl-install.log'
try {
    & "$env:SystemRoot\System32\wsl.exe" --install --no-distribution 2>&1 |
        Out-File -LiteralPath $setupLog -Encoding utf8
    $setupExitCode = $LASTEXITCODE
    Add-Content -LiteralPath $setupLog -Value "`nWSL_INSTALL_EXIT_CODE=$setupExitCode"
    exit $setupExitCode
} catch {
    $_.Exception.Message | Out-File -LiteralPath $setupLog -Encoding utf8 -Append
    exit 1
}
