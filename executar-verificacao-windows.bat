@echo off
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verificar-windows.ps1 -ConstruirImagens -Completo > .local-test-output\ultima-execucao-windows.log 2>&1
echo Concluido. Resultados em .local-test-output\windows-* ^(resumo.txt e resumo.json^).
